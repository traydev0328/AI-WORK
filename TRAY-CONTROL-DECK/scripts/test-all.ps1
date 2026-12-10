$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
dotnet test "$root\windows\tests\TrayDeck.Tests"
Push-Location "$root\android"; .\gradlew.bat testTabletDebugUnitTest; Pop-Location
