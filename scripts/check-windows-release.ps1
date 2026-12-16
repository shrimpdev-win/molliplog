param(
  [string]$BundleDirectory = 'src-tauri/target/release/bundle/nsis',
  [string]$ReportPath = '.design-review/windows-release-check.json',
  [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'
$releaseRoot = Split-Path -Parent $PSScriptRoot
$releaseBundlePath = [IO.Path]::GetFullPath((Join-Path $releaseRoot $BundleDirectory))
$releaseReportPath = [IO.Path]::GetFullPath((Join-Path $releaseRoot $ReportPath))
$releasePackage = Get-Content -LiteralPath (Join-Path $releaseRoot 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
# Windows PowerShell 5 cannot deserialize package-lock's empty root-package key.
$releaseLockJson = & node -e "const fs=require('node:fs'); const lock=JSON.parse(fs.readFileSync(process.argv[1], 'utf8')); process.stdout.write(JSON.stringify({version:lock.version,rootVersion:lock.packages[''].version}));" (Join-Path $releaseRoot 'package-lock.json')
if ($LASTEXITCODE -ne 0) { throw 'Could not read package-lock versions.' }
$releasePackageLock = $releaseLockJson | ConvertFrom-Json
$releaseConfig = Get-Content -LiteralPath (Join-Path $releaseRoot 'src-tauri/tauri.conf.json') -Raw -Encoding utf8 | ConvertFrom-Json
$releaseCargo = Get-Content -LiteralPath (Join-Path $releaseRoot 'src-tauri/Cargo.toml') -Raw -Encoding utf8
$releaseCargoLock = Get-Content -LiteralPath (Join-Path $releaseRoot 'src-tauri/Cargo.lock') -Raw -Encoding utf8
$releaseInstallerCargoPath = Join-Path $releaseRoot 'installer/Cargo.toml'
$releaseCargoVersion = [regex]::Match($releaseCargo, '(?ms)^\[package\]\s*.*?^version\s*=\s*"([^"]+)"').Groups[1].Value
$releaseLockedCargoVersion = [regex]::Match($releaseCargoLock, '(?m)^name = "molliplog"\r?\nversion = "([^"]+)"').Groups[1].Value
$releaseVersions = @($releasePackage.version, $releasePackageLock.version, $releasePackageLock.rootVersion, $releaseConfig.version, $releaseCargoVersion, $releaseLockedCargoVersion)
if (Test-Path -LiteralPath $releaseInstallerCargoPath -PathType Leaf) {
  $releaseInstallerCargo = Get-Content -LiteralPath $releaseInstallerCargoPath -Raw -Encoding utf8
  $releaseInstallerVersion = [regex]::Match($releaseInstallerCargo, '(?ms)^\[package\]\s*.*?^version\s*=\s*"([^"]+)"').Groups[1].Value
  $releaseVersions += $releaseInstallerVersion
}
if (@($releaseVersions | Where-Object { $_ -ne $releasePackage.version }).Count -gt 0) { throw 'Package, lockfile, Rust and installer versions must all match.' }
if (-not (Test-Path -LiteralPath $releaseBundlePath -PathType Container)) { throw 'Build the Windows installer first.' }
$releaseArtifactVersion = '_' + $releasePackage.version + '_'
$releaseFiles = @(Get-ChildItem -LiteralPath $releaseBundlePath -File | Where-Object { $_.Extension -in @('.exe', '.msi') -and $_.Name.Contains($releaseArtifactVersion) })
if ($releaseFiles.Count -eq 0) { throw 'No Windows installer for the current version was found.' }

$expectedProductName = [string]$releaseConfig.productName
$expectedVersion = [string]$releasePackage.version
$metadataErrors = New-Object System.Collections.Generic.List[string]

$releaseResults = @($releaseFiles | ForEach-Object {
  $releaseSignature = Get-AuthenticodeSignature -LiteralPath $_.FullName
  $vi = $_.VersionInfo
  $productName = if ($vi) { [string]$vi.ProductName } else { '' }
  $productVersion = if ($vi) { [string]$vi.ProductVersion } else { '' }
  $fileVersion = if ($vi) { [string]$vi.FileVersion } else { '' }
  $metadataValid = ($productName -eq $expectedProductName) -and ($productVersion -eq $expectedVersion) -and ($fileVersion -eq $expectedVersion)
  if (-not $metadataValid) {
    $metadataErrors.Add("$($_.Name): expected ProductName='$expectedProductName', ProductVersion/FileVersion='$expectedVersion' (got ProductName='$productName', ProductVersion='$productVersion', FileVersion='$fileVersion')")
  }
  [pscustomobject]@{
    file = $_.Name
    bytes = $_.Length
    sha256 = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    productName = $productName
    productVersion = $productVersion
    fileVersion = $fileVersion
    metadataValid = $metadataValid
    signatureStatus = [string]$releaseSignature.Status
    signatureSubject = if ($releaseSignature.SignerCertificate) { [string]$releaseSignature.SignerCertificate.Subject } else { '' }
    timestampValid = [bool]($releaseSignature.TimeStamperCertificate)
    signatureValid = $releaseSignature.Status -eq 'Valid'
  }
})
if ($metadataErrors.Count -gt 0) {
  throw ("PE version metadata mismatch (required for SignPath artifact restrictions): " + ($metadataErrors -join '; '))
}
$releaseUnsigned = @($releaseResults | Where-Object { -not $_.signatureValid })
$releaseReport = [pscustomobject]@{
  checkedAt = (Get-Date).ToUniversalTime().ToString('o')
  product = $releaseConfig.productName
  version = $releaseConfig.version
  bundleDirectory = $releaseBundlePath
  artifacts = $releaseResults
  allMetadataValid = $metadataErrors.Count -eq 0
  allSignaturesValid = $releaseUnsigned.Count -eq 0
  installedOrLaunched = $false
  externalChecksStillRequired = @('fresh install and upgrade in a clean Windows profile', 'real Google account authorization and multi-device sync')
}
[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($releaseReportPath)) | Out-Null
[IO.File]::WriteAllText($releaseReportPath, ($releaseReport | ConvertTo-Json -Depth 6), [Text.UTF8Encoding]::new($false))
$releaseReport | ConvertTo-Json -Depth 6
if ($RequireSigned -and $releaseUnsigned.Count -gt 0) { throw 'Release blocked: one or more installer signatures are not valid.' }
