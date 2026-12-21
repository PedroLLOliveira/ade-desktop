#!/usr/bin/env bash
# Run the real AT-SPI tree and Orca in their own X11, D-Bus and Speech Dispatcher session.
set -euo pipefail
cd "$(dirname "$0")/.."
source scripts/env.sh
for cmd in xvfb-run WebKitWebDriver xdotool gsettings dbus-run-session gdbus orca speech-dispatcher; do
  command -v "$cmd" >/dev/null || { echo "Instale $cmd para conferir o leitor de tela." >&2; exit 1; }
done
session=$(mktemp -d)
cleanup_reader() {
  # Portals may be finishing an asynchronous unmount when the session bus exits.
  for _ in {1..20}; do
    if ! mountpoint -q "$session/run/doc" && ! mountpoint -q "$session/run/gvfs"; then
      rm -rf --one-file-system -- "$session" && return
    fi
    sleep 0.2
  done
  echo "A sessão temporária do leitor ainda está montada em $session" >&2
  return 1
}
trap cleanup_reader EXIT
export HOME="$session" XDG_RUNTIME_DIR="$session/run" XDG_CONFIG_HOME="$session/config"
export XDG_DATA_HOME="$session/data" XDG_CACHE_HOME="$session/cache" XDG_SESSION_TYPE=x11
export NO_AT_BRIDGE=0 ADE_ORCA_LOG="$session/orca-debug.log" PULSE_SERVER="unix:$session/silent"
unset WAYLAND_DISPLAY SESSION_MANAGER DBUS_SESSION_BUS_ADDRESS AT_SPI_BUS_ADDRESS SPEECHD_ADDRESS
mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME/speech-dispatcher" "$XDG_DATA_HOME" "$XDG_CACHE_HOME"
# Check requests for speech without playing audio on a developer's speakers.
cat > "$XDG_CONFIG_HOME/speech-dispatcher/speechd.conf" <<'END'
AudioOutputMethod "alsa"
AudioALSADevice "null"
AddModule "dummy" "sd_dummy" ""
DefaultModule "dummy"
END
xvfb-run -a -s "-screen 0 1600x1000x24" dbus-run-session -- bash -eu -c '
  gsettings set org.gnome.desktop.interface toolkit-accessibility true
  gsettings set org.gnome.desktop.a11y.applications screen-reader-enabled true
  speech-dispatcher -s -t 60 >"$HOME/speech.log" 2>&1 &
  speech=$!
  orca --debug-file="$ADE_ORCA_LOG" >"$HOME/reader.log" 2>&1 &
  reader=$!
  trap "kill $reader $speech 2>/dev/null || true" EXIT
  gdbus wait --timeout 10 --session org.a11y.Bus
  for i in {1..100}; do
    if grep -q "SPEECH DISPATCHER: Speaking" "$ADE_ORCA_LOG" 2>/dev/null; then break; fi
    sleep 0.1
  done
  kill -0 "$reader" "$speech"
  python3 -u tests/accessibility_reader.py
'
