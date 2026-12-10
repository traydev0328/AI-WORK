# Windows developer build (spec §21.3 contract). Run in PowerShell from the repo root.
param([string]$Configuration = "Release", [string]$Runtime = "win-x64")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location "$root\windows"
dotnet restore
dotnet build -c $Configuration
Remove-Item -Recurse -Force out\app -ErrorAction SilentlyContinue
foreach ($p in "TrayDeck.Engine","TrayDeck.Studio","TrayDeck.SensorHelper") {
  dotnet publish "src\$p" -c $Configuration -r $Runtime --self-contained true -p:DebugType=none -o out\app
}
New-Item -ItemType Directory -Force out\app\tools | Out-Null
Copy-Item "$root\third_party\presentmon\PresentMon.exe" out\app\tools\
Pop-Location
