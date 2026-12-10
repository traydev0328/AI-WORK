#!/usr/bin/env bash
# Reproducible build used for v1.3.0 (Linux host). Produces dist/TRAY_Control_Deck_Setup.exe, dist/TRAY_Control_Deck_Tablet.apk (tablet), dist/TRAY_Control_Deck_Phone.apk (phone), dist/SHA256SUMS.txt
# Needs: .NET SDK 10, JDK 17+, Android SDK (platform 36, build-tools 36.0.0), NSIS 3 (makensis). Release signing: signing/keystore.properties (not in git).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/windows"
dotnet test tests/TrayDeck.Tests -c Release
rm -rf out/app
for p in TrayDeck.Engine TrayDeck.Studio TrayDeck.SensorHelper; do
  dotnet publish "src/$p" -c Release -r win-x64 --self-contained true -p:DebugType=none -o out/app
done
mkdir -p out/app/tools && cp "$ROOT/third_party/presentmon/PresentMon.exe" out/app/tools/ && cp "$ROOT/third_party/presentmon/LICENSE.txt" out/app/tools/PresentMon-LICENSE.txt
mkdir -p "$ROOT/dist"
makensis -V2 -DAPPDIR="$ROOT/windows/out/app" -DOUTFILE="$ROOT/dist/TRAY_Control_Deck_Setup.exe" "$ROOT/installer/setup.nsi"
cd "$ROOT/android"
./gradlew --no-daemon :app:testTabletDebugUnitTest :app:lintTabletRelease :app:lintPhoneRelease :app:assembleTabletRelease :app:assemblePhoneRelease
cp app/build/outputs/apk/tablet/release/app-tablet-release.apk "$ROOT/dist/TRAY_Control_Deck_Tablet.apk"
cp app/build/outputs/apk/phone/release/app-phone-release.apk "$ROOT/dist/TRAY_Control_Deck_Phone.apk"
"$ROOT/scripts/interop-test.sh"
cd "$ROOT/dist" && sha256sum TRAY_Control_Deck_Setup.exe TRAY_Control_Deck_Tablet.apk TRAY_Control_Deck_Phone.apk > SHA256SUMS.txt && cat SHA256SUMS.txt
