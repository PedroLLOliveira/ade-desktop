#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local/tools
cp tests/toolchain/package*.json .local/tools/
npm ci --prefix .local/tools --ignore-scripts --no-audit --no-fund
if [[ "$(uname -s)-$(uname -m)" == Linux-x86_64 ]]; then
  mkdir -p .local/bin
  ln -sfn ../tools/node_modules/opencode-linux-x64/bin/opencode .local/bin/opencode
  ln -sfn ../tools/node_modules/@anthropic-ai/claude-code-linux-x64/claude .local/bin/claude
fi
