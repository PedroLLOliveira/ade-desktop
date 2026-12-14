#!/usr/bin/env bash
# The project's optional tools only fill missing commands in the user's PATH.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -d "$PWD/.local/bin" ]]; then export PATH="$PATH:$PWD/.local/bin"; fi
if [[ -x artifacts/ade-desktop && ! target/release/ade-desktop -nt artifacts/ade-desktop ]]; then
  exec "$PWD/artifacts/ade-desktop"
fi
if [[ -x target/release/ade-desktop ]]; then exec "$PWD/target/release/ade-desktop"; fi
exec npm run desktop
