#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
export ADE_BIN="${ADE_BIN:-$PWD/target/release/ade}"
export ADE_APP="${ADE_APP:-$PWD/target/release/ade-desktop}"
python3 tests/portability.py
python3 tests/terminal_native.py
python3 tests/orbita.py
python3 tests/wsl_transport.py
if [[ "${ADE_CODEX:-0}" == 1 ]]; then python3 tests/codex_local.py; fi
python3 tests/models.py
python3 tests/mcp_inspector.py
python3 tests/flow_budget.py
python3 tests/sdk.py
python3 tests/contract.py
python3 tests/protocols.py
if [[ "${SKIP_DAP:-0}" != 1 && "${SKIP_LSP:-0}" != 1 ]]; then
  xvfb-run -a -s "-screen 0 1600x1000x24" python3 -u tests/tools_window.py
fi
if [[ "${SKIP_DAP:-0}" != 1 ]]; then
  SKIP_LSP=1 ADE_DAP_BREAKPOINT_ONLY=1 python3 tests/protocols.py
fi
if PYTHONPATH=".local/testing${PYTHONPATH:+:$PYTHONPATH}" python3 -c 'import asyncssh' 2>/dev/null; then
  PYTHONPATH=".local/testing${PYTHONPATH:+:$PYTHONPATH}" python3 tests/ssh_local.py
else
  echo "SSH omitido. Instale a dependência opcional asyncssh para executar o teste."
fi
if [[ "${ADE_DOCKER:-0}" == 1 ]]; then
  python3 tests/docker.py
  python3 tests/devcontainer.py
  node tests/matrix/run.mjs
fi
bash scripts/test-desktop.sh
