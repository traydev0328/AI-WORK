#!/usr/bin/env bash
# Build + test the Android admin app (apps/android).
# Usage: scripts/build-android.sh [debug|release|all]
#   release signing: export AIW_KEYSTORE_PATH AIW_KEYSTORE_PASSWORD AIW_KEY_ALIAS AIW_KEY_PASSWORD
#   (without them the release APK is produced UNSIGNED — never debug-signed).
set -euo pipefail
MODE="${1:-all}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/apps/android"
: "${ANDROID_HOME:=${ANDROID_SDK_ROOT:-$HOME/android-sdk}}"
if [ ! -f local.properties ]; then echo "sdk.dir=$ANDROID_HOME" > local.properties; fi
./gradlew --version
TASKS=(":app:testDebugUnitTest" ":app:lintDebug")
case "$MODE" in
  debug) TASKS+=(":app:assembleDebug") ;;
  release) TASKS+=(":app:assembleRelease") ;;
  all) TASKS+=(":app:assembleDebug" ":app:assembleRelease") ;;
  *) echo "unknown mode $MODE"; exit 2 ;;
esac
./gradlew --no-daemon "${TASKS[@]}"
BT=$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)
for apk in $(find app/build/outputs/apk -name '*.apk'); do
  echo "== $apk"
  sha256sum "$apk"
  "$BT/apksigner" verify --print-certs "$apk" || echo "(not signed)"
  "$BT/aapt" dump badging "$apk" | grep -E "^package|sdkVersion|targetSdkVersion|uses-permission"
done
