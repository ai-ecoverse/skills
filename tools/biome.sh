#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"

if [ -z "${BIOME_BINARY:-}" ] && [ "$(uname -m)" = wasm32 ]; then
  IFS=: read -r -a dirs <<<"${PATH:-}"
  for dir in "${dirs[@]}"; do
    case "$dir" in */node_modules/.bin | */node_modules/.bin/) continue ;; esac
    if [ -n "$dir" ] && [ -e "$dir/biome" ]; then
      export BIOME_BINARY="$dir/biome"
      break
    fi
  done
  if [ -z "${BIOME_BINARY:-}" ]; then
    echo "biome: npm's @biomejs/biome needs a native binary, which seven can't run; install the biome command: pnpm add -g @ai-ecoverse/wasi-biome" >&2
    exit 127
  fi
fi

exec "$root/node_modules/.bin/biome" "$@"
