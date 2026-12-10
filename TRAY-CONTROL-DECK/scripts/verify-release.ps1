# Verifies the two deliverables exist and match SHA256SUMS.txt; prints APK signer if apksigner is available.
$ErrorActionPreference = "Stop"
$dist = Join-Path (Split-Path -Parent $PSScriptRoot) "dist"
foreach ($line in Get-Content "$dist\SHA256SUMS.txt") {
  $hash, $name = $line -split "\s+", 2
  $actual = (Get-FileHash "$dist\$name" -Algorithm SHA256).Hash.ToLower()
  if ($actual -ne $hash) { throw "MISMATCH: $name" } else { "OK  $name  $((Get-Item "$dist\$name").Length) bytes" }
}
if (Get-Command apksigner -ErrorAction SilentlyContinue) { apksigner verify --print-certs "$dist\TRAY_Control_Deck.apk" }
