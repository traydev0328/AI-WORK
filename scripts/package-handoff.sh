#!/usr/bin/env bash
# Builds dist/AI_WORKSTATION_SOURCE_AND_EVIDENCE.zip (+ .sha256) from the committed HEAD,
# evidence/ and the unsigned test builds, then re-verifies it. See scripts/package-handoff.mjs.
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -I scripts/acceptance.py
exec node scripts/package-handoff.mjs "$@"
