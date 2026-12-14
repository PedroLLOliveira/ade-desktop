#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u "tests/${1:-edits}.py"
