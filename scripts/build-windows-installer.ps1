param(
  [switch]$SkipTauriBuild,
  [switch]$RequireSigned
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}

$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding utf8 | ConvertFrom-Json
$version = [string]$pkg.version
$nsisDir = Join-Path $root 'src-tauri/target/release/bundle/nsis'
$setupName = "Molliplog_${version}_x64-setup.exe"
$setupPath = Join-Path $nsisDir $setupName
$payloadDir = Join-Path $root 'installer/target/release/payload'
$payloadPath = Join-Path $payloadDir "Molliplog_${version}_x64-nsis-payload.exe"
$wrapperBin = Join-Path $root 'installer/target/release/molliplog-setup.exe'

Push-Location $root
try {
  if (-not $SkipTauriBuild) {
    Write-Host "[1/4] Building Molliplog Tauri release + NSIS payload (v$version)..."
    & npm run tauri -- build --bundles nsis --ci
    if ($LASTEXITCODE -ne 0) { throw "Tauri NSIS build failed with exit code $LASTEXITCODE" }
  }

  if (-not (Test-Path -LiteralPath $setupPath -PathType Leaf)) {
    throw "Expected Tauri NSIS output not found: $setupPath"
  }

  New-Item -ItemType Directory -Path $payloadDir -Force | Out-Null
  # Detect whether $setupPath is already a wrapped custom installer or the raw NSIS payload
  $bytes = [System.IO.File]::ReadAllBytes($setupPath)
  $marker = [System.Text.Encoding]::ASCII.GetBytes('molliplog-nsis-payload.exe')
  $alreadyWrapped = $false
  for ($i = 0; $i -le $bytes.Length - $marker.Length; $i++) {
    $match = $true
    for ($j = 0; $j -lt $marker.Length; $j++) {
      if ($bytes[$i + $j] -ne $marker[$j]) { $match = $false; break }
    }
    if ($match) { $alreadyWrapped = $true; break }
  }
  if (-not $alreadyWrapped) {
    Copy-Item -LiteralPath $setupPath -Destination $payloadPath -Force
  } elseif (-not (Test-Path -LiteralPath $payloadPath -PathType Leaf)) {
    throw "Raw NSIS payload missing at $payloadPath; rerun without -SkipTauriBuild."
  }

  Write-Host "[2/4] Building Molly Pocket Card WebView2 installer wrapper (embedding NSIS payload)..."
  $env:MOLLIPLOG_NSIS_PAYLOAD = $payloadPath
  try {
    & cargo build --release --manifest-path (Join-Path $root 'installer/Cargo.toml')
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
