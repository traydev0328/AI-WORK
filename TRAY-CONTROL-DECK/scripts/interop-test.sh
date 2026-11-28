#!/usr/bin/env bash
# Cross-implementation interop test: Android client code (JVM) ↔ .NET engine core (DevHost) over real TLS/WSS.
# Usage: scripts/interop-test.sh   (needs dotnet 10 SDK, JDK 17+, Android SDK, ffmpeg optional)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="$(mktemp -d)"
PORT=$((43800 + RANDOM % 100))
VIDEO="$WORK/test.mp4"
if command -v ffmpeg >/dev/null; then
  ffmpeg -loglevel error -f lavfi -i testsrc=size=640x360:rate=30 -f lavfi -i sine=frequency=440 -t 3 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest "$VIDEO"
fi
dotnet build "$ROOT/windows/src/TrayDeck.DevHost" -c Release -v q -nologo >/dev/null
dotnet "$ROOT/windows/src/TrayDeck.DevHost/bin/Release/net10.0/TrayDeck.DevHost.dll" --data="$WORK/host" --port=$PORT --auto-approve --no-mdns --qr-out="$WORK/qr.json" ${VIDEO:+--add-video="$VIDEO"} > "$WORK/devhost.log" 2>&1 &
PID=$!
trap 'kill $PID 2>/dev/null || true' EXIT
for i in $(seq 1 60); do [ -s "$WORK/qr.json" ] && break; sleep 0.5; done
cd "$ROOT/android"
DEVHOST_QR="$WORK/qr.json" ./gradlew --no-daemon -q :app:testTabletDebugUnitTest --tests 'com.tray.controldeck.InteropTest' -i 2>&1 | grep -E "INTEROP OK|FAILED|AssertionError|Exception" | head -20 || true
echo "--- devhost events ---"; grep -E "EVENT|video asset|listening" "$WORK/devhost.log" | head -30
python3 - "$ROOT/android/app/build/test-results/testDebugUnitTest/TEST-com.tray.controldeck.InteropTest.xml" <<'PY'
import sys,re; s=open(sys.argv[1]).read(); m=re.search(r'tests="(\d+)" skipped="(\d+)" failures="(\d+)" errors="(\d+)"',s); print("interop:",m.groups()); sys.exit(0 if m.group(2)=="0" and m.group(3)=="0" and m.group(4)=="0" else 1)
PY
