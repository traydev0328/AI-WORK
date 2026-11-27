# Build AIWorkstationBridge.exe (and aiw.exe) on Windows 11 x64 with the MSVC Rust toolchain.
# Usage (repo root):  powershell -ExecutionPolicy Bypass -File scripts\build-bridge.ps1
# Produces release\bridge\AIWorkstationBridge.exe and release\cli\aiw.exe with SHA-256 values.
# Does NOT sign binaries (no certificate) and does NOT create an installer.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location (Join-Path $root 'clients')
rustc --version
cargo --version
cargo test --workspace
if ($LASTEXITCODE -ne 0) { throw "cargo test failed ($LASTEXITCODE)" }
cargo build --release --locked -p aiw-bridge -p aiw-cli
if ($LASTEXITCODE -ne 0) { throw "cargo build failed ($LASTEXITCODE)" }
$outB = Join-Path $root 'release\bridge'; $outC = Join-Path $root 'release\cli'
New-Item -ItemType Directory -Force -Path $outB, $outC | Out-Null
Copy-Item 'target\release\aiw-bridge.exe' (Join-Path $outB 'AIWorkstationBridge.exe') -Force
Copy-Item 'target\release\aiw.exe' (Join-Path $outC 'aiw.exe') -Force
Get-FileHash (Join-Path $outB 'AIWorkstationBridge.exe'), (Join-Path $outC 'aiw.exe') -Algorithm SHA256 | Format-Table -AutoSize
Write-Host "Signing state: UNSIGNED. Verify: AIWorkstationBridge.exe --version; then enroll with a pairing code."
