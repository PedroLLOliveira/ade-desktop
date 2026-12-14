#!/usr/bin/env bash
# Cross-compile from Linux with the GNU target, MinGW-w64 and NSIS.
set -euo pipefail
cd "$(dirname "$0")/.."
target=x86_64-pc-windows-gnu
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
npm run build
cargo build --locked --target "$target" --workspace --release --features ade-desktop/custom-protocol
config='{"bundle":{"resources":{"../target/x86_64-pc-windows-gnu/release/ade.exe":"bin/ade.exe"}}}'
npm run tauri -- bundle --bundles nsis --target "$target" --config "$config" --no-sign
