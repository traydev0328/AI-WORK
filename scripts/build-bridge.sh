#!/usr/bin/env bash
# Build the PC Bridge (aiw-bridge). Usage: scripts/build-bridge.sh [--windows]
# On Windows use scripts/build-bridge.ps1 (MSVC toolchain) for the release EXE.
set -euo pipefail
cd "$(dirname "$0")/../clients"
rustc --version; cargo --version
cargo test -p aiw-bridge
if [ "${1:-}" = "--windows" ]; then
  command -v x86_64-w64-mingw32-gcc >/dev/null || { echo "BLOCKED_TOOLCHAIN: x86_64-w64-mingw32-gcc not found (apt-get install gcc-mingw-w64-x86-64)"; exit 3; }
  rustup target add x86_64-pc-windows-gnu
  cargo build --release --locked -p aiw-bridge --target x86_64-pc-windows-gnu
  BIN=target/x86_64-pc-windows-gnu/release/aiw-bridge.exe
else
  cargo build --release --locked -p aiw-bridge
  BIN=target/release/aiw-bridge
fi
file "$BIN" 2>/dev/null || true
sha256sum "$BIN"
echo "NOTE: cross-built Windows binaries are unsigned and untested on Windows until verified on a real Windows 11 host."
