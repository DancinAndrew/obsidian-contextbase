#!/usr/bin/env bash
# User-operated shell for a prepared M3 demo. Does not start or approve either client.
set -euo pipefail
D="${1:?usage: bash scripts/demo-shell.sh <directory from --prepare-demo>}"
case "$D" in
  /private/tmp/contextbase-package.*) ;;
  *) echo "Expected an isolated package demo directory." >&2; exit 1 ;;
esac
[[ "${D##*/}" == contextbase-package.?????? && "$D" == "/private/tmp/${D##*/}" ]]
[[ -O "$D" && ! -L "$D" && -x "$D/app/node_modules/.bin/contextbase" ]]
[[ -d "$D/home" && ! -L "$D/home" && -f "$D/vault/.contextbase/access" && ! -L "$D/vault" ]]
cd "$D/vault"
exec env -i HOME="$D/home" CODEX_HOME="$D/home/.codex" CLAUDE_CONFIG_DIR="$D/home/.claude" \
  PATH="$D/app/node_modules/.bin:$PATH" TERM="${TERM:-xterm-256color}" LANG=en_US.UTF-8 \
  CONTEXTBASE_VAULT="$D/vault" /bin/zsh -f
