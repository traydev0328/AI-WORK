#!/usr/bin/env bash
# Build the aiw CLI. Usage: scripts/build-cli.sh [--windows]
#   default   : native release build  → clients/target/release/aiw
#   --windows : cross build (needs rustup target x86_64-pc-windows-gnu + mingw-w64) → clients/target/x86_64-pc-windows-gnu/release/aiw.exe
set -euo pipefail
cd "$(dirname "$0")/../clients"
rustc --version; cargo --version
cargo test -p aiw-client -p aiw-cli
if [ "${1:-}" = "--windows" ]; then
  command -v x86_64-w64-mingw32-gcc >/dev/null || { echo "BLOCKED_TOOLCHAIN: x86_64-w64-mingw32-gcc not found (apt-get install gcc-mingw-w64-x86-64)"; exit 3; }
  rustup target add x86_64-pc-windows-gnu
  cargo build --release --locked -p aiw-cli --target x86_64-pc-windows-gnu
  BIN=target/x86_64-pc-windows-gnu/release/aiw.exe
else
  cargo build --release --locked -p aiw-cli
  BIN=target/release/aiw
fi
file "$BIN" 2>/dev/null || true
sha256sum "$BIN"
