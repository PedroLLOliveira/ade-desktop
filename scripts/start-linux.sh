#!/usr/bin/env bash
# The project's optional tools only fill missing commands in the user's PATH.
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat <<'EOF'
Uso: ./scripts/start-linux.sh [--dev] [--dry-run] [-h|--help]

Opções:
  --dev       Inicia o código local em desenvolvimento via "npm run desktop"
              (equivalente a ADE_START_MODE=dev).
  --dry-run   Exibe origem, caminho e versões detectadas sem abrir o aplicativo.
  -h, --help  Mostra esta ajuda e encerra.

Origens locais x versão publicada:
  - Versão publicada: instalada pelo pacote .deb de Releases (/usr/bin/ade-desktop).
  - Binário local: artifacts/ade-desktop ou target/release/ade-desktop, usados por padrão.
  - Código em desenvolvimento: código-fonte atual executado por "npm run desktop" (--dev).
EOF
}

mode="${ADE_START_MODE:-auto}"
dry_run=0

while (($# > 0)); do
  case "$1" in
    --dev)
      mode="dev"
      ;;
    --dry-run)
      dry_run=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Erro: opção desconhecida '$1'." >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done

case "$mode" in
  auto|dev)
    ;;
  *)
    echo "Erro: ADE_START_MODE inválido '$mode' (use 'auto' ou 'dev')." >&2
    usage >&2
    exit 2
    ;;
esac

if [[ -d "$PWD/.local/bin" ]]; then
  export PATH="$PATH:$PWD/.local/bin"
fi

read_manifest_version() {
  if [[ ! -f package.json ]]; then
    printf 'desconhecida'
    return
  fi
  if command -v node >/dev/null 2>&1; then
    local v
    v="$(node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("package.json","utf8"));if(p.version)process.stdout.write(String(p.version))' 2>/dev/null || true)"
    if [[ -n "$v" ]]; then
      printf '%s' "$v"
      return
    fi
  fi
  local v
  v="$(sed -n 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' package.json | head -n 1)"
  printf '%s' "${v:-desconhecida}"
}

detect_binary_version() {
  local bin="$1"
  local tag=""
  tag="$(LC_ALL=C grep -aoEm1 'ADE_DESKTOP_VERSION=[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' "$bin" 2>/dev/null || true)"
  if [[ -n "$tag" ]]; then
    printf '%s' "${tag#ADE_DESKTOP_VERSION=}"
    return
  fi
  local cli
  cli="$(dirname "$bin")/ade"
  if [[ -x "$cli" ]]; then
    local cli_line=""
    cli_line="$("$cli" --help 2>/dev/null | head -n 1 || true)"
    if [[ -n "$cli_line" ]]; then
      printf 'desconhecida (binário sem marcador; CLI ao lado: %s)' "$cli_line"
      return
    fi
  fi
  printf 'desconhecida (binário sem marcador de versão)'
}

manifest_version="$(read_manifest_version)"

git_summary=""
if command -v git >/dev/null 2>&1 && git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  branch="$(git branch --show-current 2>/dev/null || true)"
  if [[ -z "$branch" ]]; then
    branch="HEAD destacado"
  fi
  short_sha="$(git rev-parse --short HEAD 2>/dev/null || true)"
  if [[ -n "$short_sha" ]]; then
    dirty=""
    if [[ -n "$(git status --porcelain 2>/dev/null || true)" ]]; then
      dirty=" (com alterações locais)"
    fi
    git_summary="${branch} @ ${short_sha}${dirty}"
  fi
fi

origin=""
target_path=""
target_kind="dev"

if [[ "$mode" != "dev" ]]; then
  if [[ -x artifacts/ade-desktop && ! target/release/ade-desktop -nt artifacts/ade-desktop ]]; then
    origin="binário empacotado local (artifacts)"
    target_path="$PWD/artifacts/ade-desktop"
    target_kind="bin"
  elif [[ -x target/release/ade-desktop ]]; then
    origin="binário de release local (target/release)"
    target_path="$PWD/target/release/ade-desktop"
    target_kind="bin"
  fi
fi

if [[ "$target_kind" == "dev" ]]; then
  origin="código local em desenvolvimento (npm run desktop)"
  target_path="npm run desktop"
  if ! command -v cargo >/dev/null 2>&1 && [[ -d "${HOME:-}/.cargo/bin" ]]; then
    export PATH="$PATH:$HOME/.cargo/bin"
  fi
fi

bin_version=""
if [[ "$target_kind" == "bin" ]]; then
  bin_version="$(detect_binary_version "$target_path")"
fi

echo "ADE Linux · origem: $origin"
echo "  caminho: $target_path"
if [[ "$target_kind" == "bin" ]]; then
  echo "  versão do binário: $bin_version"
fi
echo "  versão nos manifestos: $manifest_version"
if [[ -n "$git_summary" ]]; then
  echo "  código local: $git_summary"
fi

if [[ "$target_kind" == "bin" && "$bin_version" != "$manifest_version" ]]; then
  echo "Aviso: o binário local ($bin_version) difere dos manifestos do código local ($manifest_version). Recompile ou use ./scripts/start-linux.sh --dev para abrir o código em desenvolvimento." >&2
fi

if [[ "$dry_run" == "1" ]]; then
  exit 0
fi

if [[ "$target_kind" == "bin" ]]; then
  exec "$target_path"
fi
exec npm run desktop
