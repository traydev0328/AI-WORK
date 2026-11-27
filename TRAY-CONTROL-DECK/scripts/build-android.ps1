param([string]$Configuration = "Release")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location "$root\android"
.\gradlew.bat test lintRelease assembleRelease
New-Item -ItemType Directory -Force "$root\dist" | Out-Null
Copy-Item app\build\outputs\apk\release\app-release.apk "$root\dist\TRAY_Control_Deck.apk"
Pop-Location
