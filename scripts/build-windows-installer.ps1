param(
  [ValidateSet('All', 'App', 'Nsis', 'Wrapper')]
  [string]$Stage = 'All',
  [switch]$SkipTauriBuild,
  [switch]$NoBinaryPatching,
  [string]$SignedAppPath = '',
  [string]$SignedPayloadPath = '',
  [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
$tauriCfg = Get-Content -LiteralPath (Join-Path $root 'src-tauri/tauri.conf.json') -Raw -Encoding utf8 | ConvertFrom-Json
$version = [string]$pkg.version
$productName = [string]$tauriCfg.productName
$appExePath = Join-Path $root 'src-tauri/target/release/molliplog.exe'
$nsisDir = Join-Path $root 'src-tauri/target/release/bundle/nsis'
$setupName = "Molliplog_${version}_x64-setup.exe"
$setupPath = Join-Path $nsisDir $setupName
$payloadDir = Join-Path $root 'installer/target/release/payload'
$payloadPath = Join-Path $payloadDir "Molliplog_${version}_x64-nsis-payload.exe"
$wrapperBin = Join-Path $root 'installer/target/release/molliplog-setup.exe'

function Assert-PeMetadata([string]$FilePath, [switch]$MustBeSigned) {
  if (-not (Test-Path -LiteralPath $FilePath -PathType Leaf)) {
    throw "Expected PE binary not found: $FilePath"
  }
  $vi = (Get-Item -LiteralPath $FilePath).VersionInfo
  $pn = [string]$vi.ProductName
  $pv = [string]$vi.ProductVersion
  $fv = [string]$vi.FileVersion
  if ($pn -ne $productName -or $pv -ne $version -or $fv -ne $version) {
    throw "PE metadata mismatch for $(Split-Path -Leaf $FilePath): expected ProductName='$productName', ProductVersion/FileVersion='$version', got ProductName='$pn', ProductVersion='$pv', FileVersion='$fv'."
  }
  $sha = (Get-FileHash -LiteralPath $FilePath -Algorithm SHA256).Hash.ToLowerInvariant()
  $sig = Get-AuthenticodeSignature -LiteralPath $FilePath
  Write-Host ("  Verified PE: {0} | ProductName={1} | Version={2} | Sig={3} | SHA256={4}" -f (Split-Path -Leaf $FilePath), $pn, $pv, $sig.Status, $sha)
  if ($MustBeSigned -and $sig.Status -ne 'Valid') {
    throw "Expected valid Authenticode signature on $(Split-Path -Leaf $FilePath), got '$($sig.Status)'."
  }
}

function Test-AlreadyWrapped([string]$FilePath) {
  $bytes = [System.IO.File]::ReadAllBytes($FilePath)
  $marker = [System.Text.Encoding]::ASCII.GetBytes('molliplog-nsis-payload.exe')
  for ($i = 0; $i -le $bytes.Length - $marker.Length; $i++) {
    $match = $true
    for ($j = 0; $j -lt $marker.Length; $j++) {
      if ($bytes[$i + $j] -ne $marker[$j]) { $match = $false; break }
    }
    if ($match) { return $true }
  }
  return $false
}

Push-Location $root
try {
  if ($Stage -eq 'App') {
    Write-Host "[App] Building Molliplog Tauri release executable (v$version, --no-bundle)..."
    & npm run tauri -- build --no-bundle --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri app build failed with exit code $LASTEXITCODE" }
    Assert-PeMetadata -FilePath $appExePath -MustBeSigned:$RequireSigned
    return
  }

  if ($Stage -eq 'Nsis') {
    if ($SignedAppPath) {
      Write-Host "[Nsis] Staging pre-signed molliplog.exe from $SignedAppPath..."
      Assert-PeMetadata -FilePath $SignedAppPath -MustBeSigned:$RequireSigned
      New-Item -ItemType Directory -Path (Split-Path -Parent $appExePath) -Force | Out-Null
      Copy-Item -LiteralPath $SignedAppPath -Destination $appExePath -Force
    }
    Assert-PeMetadata -FilePath $appExePath -MustBeSigned:$RequireSigned
    Write-Host "[Nsis] Packaging NSIS installer payload (v$version, --no-binary-patching)..."
    & npm run tauri -- bundle --bundles nsis --no-binary-patching --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri NSIS bundle failed with exit code $LASTEXITCODE" }
    if (-not (Test-Path -LiteralPath $setupPath -PathType Leaf)) {
      throw "Expected Tauri NSIS output not found: $setupPath"
    }
    New-Item -ItemType Directory -Path $payloadDir -Force | Out-Null
    Copy-Item -LiteralPath $setupPath -Destination $payloadPath -Force
    Assert-PeMetadata -FilePath $payloadPath
    return
  }

  if ($Stage -eq 'Wrapper') {
    $effectivePayload = if ($SignedPayloadPath) { $SignedPayloadPath } else { $payloadPath }
    if (-not (Test-Path -LiteralPath $effectivePayload -PathType Leaf)) {
      throw "NSIS payload not found at $effectivePayload"
    }
    Assert-PeMetadata -FilePath $effectivePayload -MustBeSigned:$RequireSigned
    Write-Host "[Wrapper] Building Molly Pocket Card WebView2 installer wrapper (v$version)..."
    $env:MOLLIPLOG_NSIS_PAYLOAD = [IO.Path]::GetFullPath($effectivePayload)
    try {
      & cargo build --release --locked --manifest-path (Join-Path $root 'installer/Cargo.toml')
      if ($LASTEXITCODE -ne 0) { throw "Custom installer build failed with exit code $LASTEXITCODE" }
    } finally {
      Remove-Item Env:\MOLLIPLOG_NSIS_PAYLOAD -ErrorAction SilentlyContinue
    }
    if (-not (Test-Path -LiteralPath $wrapperBin -PathType Leaf)) {
      throw "Custom installer binary not found: $wrapperBin"
    }
    New-Item -ItemType Directory -Path $nsisDir -Force | Out-Null
    Copy-Item -LiteralPath $wrapperBin -Destination $setupPath -Force
    Assert-PeMetadata -FilePath $setupPath
    & (Join-Path $PSScriptRoot 'check-windows-release.ps1')
    if ($LASTEXITCODE -ne 0) { throw "check-windows-release.ps1 failed with exit code $LASTEXITCODE" }
    return
  }

  # Default Stage = All (backward-compatible single-command build)
  if (-not $SkipTauriBuild) {
    Write-Host "[1/4] Building Molliplog Tauri release + NSIS payload (v$version)..."
    $tauriArgs = @('run', 'tauri', '--', 'build', '--bundles', 'nsis', '--ci')
    if ($NoBinaryPatching) { $tauriArgs += '--no-binary-patching' }
    & npm @tauriArgs
    if ($LASTEXITCODE -ne 0) { throw "Tauri NSIS build failed with exit code $LASTEXITCODE" }
  }

  if (-not (Test-Path -LiteralPath $setupPath -PathType Leaf)) {
    throw "Expected Tauri NSIS output not found: $setupPath"
  }

  New-Item -ItemType Directory -Path $payloadDir -Force | Out-Null
  if (-not (Test-AlreadyWrapped $setupPath)) {
    Copy-Item -LiteralPath $setupPath -Destination $payloadPath -Force
  } elseif (-not (Test-Path -LiteralPath $payloadPath -PathType Leaf)) {
    throw "Raw NSIS payload missing at $payloadPath; rerun without -SkipTauriBuild."
  }

  Write-Host "[2/4] Building Molly Pocket Card WebView2 installer wrapper (embedding NSIS payload)..."
  $env:MOLLIPLOG_NSIS_PAYLOAD = $payloadPath
  try {
    & cargo build --release --locked --manifest-path (Join-Path $root 'installer/Cargo.toml')
    if ($LASTEXITCODE -ne 0) { throw "Custom installer build failed with exit code $LASTEXITCODE" }
  } finally {
    Remove-Item Env:\MOLLIPLOG_NSIS_PAYLOAD -ErrorAction SilentlyContinue
  }

  if (-not (Test-Path -LiteralPath $wrapperBin -PathType Leaf)) {
    throw "Custom installer binary not found: $wrapperBin"
  }

  Write-Host "[3/4] Staging $setupName into bundle/nsis..."
  Copy-Item -LiteralPath $wrapperBin -Destination $setupPath -Force

  Write-Host "[4/4] Running release verification..."
  $checkArgs = @()
  if ($RequireSigned) { $checkArgs += '-RequireSigned' }
  & (Join-Path $PSScriptRoot 'check-windows-release.ps1') @checkArgs
  if ($LASTEXITCODE -ne 0) { throw "check-windows-release.ps1 failed with exit code $LASTEXITCODE" }
} finally {
  Pop-Location
}
