param([string]$Configuration = "Release")
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Push-Location "$root\android"
.\gradlew.bat testTabletDebugUnitTest lintTabletRelease lintPhoneRelease assembleTabletRelease assemblePhoneRelease
New-Item -ItemType Directory -Force "$root\dist" | Out-Null
Copy-Item app\build\outputs\apk\tablet\release\app-tablet-release.apk "$root\dist\TRAY_Control_Deck_Tablet.apk"
Copy-Item app\build\outputs\apk\phone\release\app-phone-release.apk "$root\dist\TRAY_Control_Deck_Phone.apk"
Pop-Location
