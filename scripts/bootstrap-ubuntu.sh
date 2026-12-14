#!/usr/bin/env bash
# Optional local headers and WebDriver for Ubuntu amd64 workstations with WebKitGTK.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "$(dpkg --print-architecture)" != amd64 ]]; then
  echo 'Use as dependências da sua distribuição para outra arquitetura.' >&2
  exit 1
fi
mkdir -p .local/sysroot .local/debs
dest="$PWD/.local/sysroot"
packages=(libwebkit2gtk-4.1-dev librsvg2-dev xvfb xdotool webkit2gtk-driver libsecret-1-dev xauth)
LC_ALL=C apt-get --simulate --no-install-recommends install "${packages[@]}" > .local/apt-plan.txt
mapfile -t missing < <(awk '/^Inst / {print $2}' .local/apt-plan.txt)
if ((${#missing[@]})); then
  (cd .local/debs && apt-get download "${missing[@]}")
  for archive in .local/debs/*.deb; do dpkg-deb -x "$archive" "$dest"; done
fi
python3 - "$dest" <<'PY'
import os
from pathlib import Path
import sys

prefix = Path(sys.argv[1]) / 'usr'
lib = prefix / 'lib/x86_64-linux-gnu'
for pc in prefix.rglob('*.pc'):
    if pc.is_symlink():
        continue
    text = pc.read_text()
    if 'prefix=/usr\n' in text:
        pc.write_text(text.replace('prefix=/usr\n', 'prefix='+str(prefix)+'\n'))
for file in lib.glob('*.so'):
    if not file.is_symlink() or file.exists():
        continue
    target = Path('/usr/lib/x86_64-linux-gnu') / Path(os.readlink(file)).name
    if target.is_file():
        file.unlink()
        file.symlink_to(target)
PY
source scripts/env.sh
pkg-config --modversion gtk+-3.0 webkit2gtk-4.1 dbus-1
echo 'Dependências locais verificadas em .local/sysroot.'
