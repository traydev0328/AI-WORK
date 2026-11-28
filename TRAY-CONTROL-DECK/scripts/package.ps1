# Requires NSIS 3 (makensis on PATH)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
makensis "/DAPPDIR=$root\windows\out\app" "/DOUTFILE=$root\dist\TRAY_Control_Deck_Setup.exe" "$root\installer\setup.nsi"
Get-FileHash "$root\dist\TRAY_Control_Deck_Setup.exe","$root\dist\TRAY_Control_Deck_Tablet.apk","$root\dist\TRAY_Control_Deck_Phone.apk" -Algorithm SHA256 |
  ForEach-Object { "{0}  {1}" -f $_.Hash.ToLower(), (Split-Path $_.Path -Leaf) } | Set-Content "$root\dist\SHA256SUMS.txt"
