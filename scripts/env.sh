#!/usr/bin/env bash
# Carregue via "source scripts/env.sh" na raiz do projeto, se usar dependências locais.
if [[ -d "$PWD/.local/sysroot/usr" ]]; then
  _ade_usr="$PWD/.local/sysroot/usr"
  _ade_lib="$_ade_usr/lib/x86_64-linux-gnu"
  export PKG_CONFIG_PATH="$_ade_lib/pkgconfig:$_ade_usr/share/pkgconfig${PKG_CONFIG_PATH:+:$PKG_CONFIG_PATH}"
  export LIBRARY_PATH="$_ade_lib${LIBRARY_PATH:+:$LIBRARY_PATH}"
  export LD_LIBRARY_PATH="$_ade_lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  export PATH="$_ade_usr/bin:$PATH"
  unset _ade_usr _ade_lib
fi
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"
