#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
cargo build --locked --release -p ade-cli
npm run tauri -- build --bundles deb -- --locked
