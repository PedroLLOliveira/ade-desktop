#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python_bin=${1:-python3}
state=$(mktemp -d "${TMPDIR:-/tmp}/ade-keyring.XXXXXXXX")
trap 'rm -rf -- "$state"' EXIT
XDG_DATA_HOME="$state/data" XDG_RUNTIME_DIR="$state" dbus-run-session -- bash -eu -c '
  gnome-keyring-daemon --foreground --components=secrets --unlock <<< "ade-ci-fixture" &
  keyring=$!
  trap "kill $keyring 2>/dev/null || true; wait $keyring 2>/dev/null || true" EXIT
  gdbus wait --timeout 10 --session org.freedesktop.secrets
  "$1" -u tests/credentials.py
  if [[ -n "${ADE_RECOVERY_REPORT:-}" ]]; then
    ADE_TEST_ISOLATED_KEYRING=1 "$1" -u tests/flow_recovery_native.py --report "$ADE_RECOVERY_REPORT"
  fi
  ADE_TEST_ISOLATED_KEYRING=1 xvfb-run -a -s "-screen 0 1600x1000x24" "$1" -u tests/settings_window.py
' ade-keyring "$python_bin"
DBUS_SESSION_BUS_ADDRESS="unix:path=$state/absent" "$python_bin" -u tests/credentials.py --unavailable
