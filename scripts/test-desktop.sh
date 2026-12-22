#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
for test in desktop updates_window tutorial_window accessibility_window daily edits watch_window sessions agents flow_conversation lab trace_window privacy_window flow_windows remote_window adapters_window mcp_inspector_window transfer_window web_preview stress; do
  xvfb-run -a -s "-screen 0 1600x1000x24" python3 "tests/$test.py"
done
xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/trust_window.py
xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/canteiro_window.py
xvfb-run -a -s "-screen 0 1600x1000x24" python3 tests/flow_triggers_window.py
