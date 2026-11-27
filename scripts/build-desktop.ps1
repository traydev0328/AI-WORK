<#
.SYNOPSIS
  Build the AI Workstation Windows administrator app (Tauri v2) on Windows 11 x64.

.DESCRIPTION
  Produces:
    release\windows\AIWorkstationDesktop.exe          (app binary)
    release\windows\AIWorkstationDesktopSetup.exe     (NSIS per-user installer)
    release\windows\AIWorkstationDesktopPortable.zip  (exe + README; requires WebView2 Runtime)
  and prints SHA-256 for each. Binaries are UNSIGNED unless you configure a code-signing
  certificate (bundle.windows.certificateThumbprint) — never bypass SmartScreen for users.

  Prerequisites (verify, do not auto-install without the owner's approval):
    - Node.js 22.12+ and npm
    - Rust stable (rustup) with target x86_64-pc-windows-msvc
    - Visual Studio 2022 Build Tools: "Desktop development with C++" + Windows 11 SDK
    - Microsoft Edge WebView2 Runtime (preinstalled on Windows 11)

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\build-desktop.ps1
  (ExecutionPolicy Bypass applies only to this process; it does not change system policy.)
#>
[CmdletBinding()]
param(
  [switch]$SkipWeb,
  [switch]$Msi
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$Root = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $Root

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Need($cmd, $hint) { if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "BLOCKED_TOOLCHAIN: '$cmd' not found. $hint" } }

Step 'Toolchain check'
Need node  'Install Node.js 22 LTS.'
Need npm   'Install Node.js 22 LTS.'
Need cargo 'Install Rust via https://rustup.rs (stable, MSVC host).'
Need rustc 'Install Rust via rustup.'
node --version; npm --version; rustc --version; cargo --version
if (-not ((rustup target list --installed) -match 'x86_64-pc-windows-msvc')) { throw 'BLOCKED_TOOLCHAIN: rustup target x86_64-pc-windows-msvc missing (rustup target add x86_64-pc-windows-msvc)' }
$wv = Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue
if ($wv) { Write-Host "WebView2 Runtime: $($wv.pv)" } else { Write-Warning 'WebView2 Runtime not detected on this build machine (installer downloads the bootstrapper on target PCs).' }

Step 'Install dependencies (lockfile)'
npm ci

if (-not $SkipWeb) {
  Step 'Build shared web UI (apps/web/dist = bundled offline fallback)'
  npm run build -w apps/web
}
if (-not (Test-Path 'apps/web/dist/index.html')) { throw 'apps/web/dist is missing; build the web UI first' }

Step 'Tauri build'
Push-Location 'apps/desktop'
$bundles = if ($Msi) { 'nsis,msi' } else { 'nsis' }
npx -y '@tauri-apps/cli@2.12.5' build --target x86_64-pc-windows-msvc --bundles $bundles
Pop-Location

Step 'Collect artifacts'
$rel = 'apps/desktop/src-tauri/target/x86_64-pc-windows-msvc/release'
$out = 'release/windows'
New-Item -ItemType Directory -Force -Path $out | Out-Null
Copy-Item "$rel/AIWorkstationDesktop.exe" "$out/AIWorkstationDesktop.exe" -Force
$setup = Get-ChildItem "$rel/bundle/nsis/*-setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw 'NSIS installer not produced' }
Copy-Item $setup.FullName "$out/AIWorkstationDesktopSetup.exe" -Force
if ($Msi) { $m = Get-ChildItem "$rel/bundle/msi/*.msi" | Select-Object -First 1; if ($m) { Copy-Item $m.FullName "$out/AIWorkstationDesktop.msi" -Force } }

$readme = @"
AI Workstation Desktop (portable)
- Requires Microsoft Edge WebView2 Runtime (included in Windows 11). Without it the app cannot start.
- Settings and window layout are stored in %APPDATA%\dev.tray.aiworkstation.desktop.
- This binary may be UNSIGNED. If Windows SmartScreen warns, verify the SHA-256 below against the
  release manifest before deciding; do not disable SmartScreen.
"@
$tmp = New-Item -ItemType Directory -Force -Path "$env:TEMP\aiw-portable-$(Get-Random)"
Copy-Item "$out/AIWorkstationDesktop.exe" $tmp
Set-Content -Path "$tmp/README.txt" -Value $readme -Encoding UTF8
Compress-Archive -Path "$tmp/*" -DestinationPath "$out/AIWorkstationDesktopPortable.zip" -Force
Remove-Item -Recurse -Force $tmp

Step 'Verify + hashes'
foreach ($f in Get-ChildItem $out -File) {
  $h = (Get-FileHash $f.FullName -Algorithm SHA256).Hash.ToLower()
  $sig = if ($f.Extension -eq '.exe') { (Get-AuthenticodeSignature $f.FullName).Status } else { 'n/a' }
  "{0}  {1}  {2} bytes  signature={3}" -f $h, $f.Name, $f.Length, $sig
}
Write-Host "`nDone. Record the hashes in RELEASE_MANIFEST.json. Unsigned binaries must be labelled UNSIGNED." -ForegroundColor Green
