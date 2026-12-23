#!/usr/bin/env bash
# Updates a real installation: packs an older commit and this folder, installs both, and goes from
# one to the other and back on a temporary vault. Usage: scripts/m8/update.sh [older commit]
#
# Uses the real `claude mcp` and `codex mcp` commands when they are installed, with a home folder of
# their own. They only read and write settings here. No model runs, and nothing needs a login.
set -euo pipefail
cd "$(dirname "$0")/../.."
REF="${1:-1494f80}"
D="$(mktemp -d "${TMPDIR:-/tmp}/contextbase-update.XXXXXX")"
D="$(cd "$D" && pwd -P)"
trap 'exec 3>&-; rm -rf "$D"' EXIT
NPM="$(command -v npm)" CLAUDE="$(command -v claude || true)" CODEX="$(command -v codex || true)"
V="$D/my vault" H="$D/home"
mkdir -p "$D/bin" "$H/.claude" "$H/.codex" "$D/cache" "$D/source" "$V/Study"
ln -s "$(command -v node)" "$D/bin/node"

git archive "$REF" | tar -x -C "$D/source"
ln -s "$PWD/node_modules" "$D/source/node_modules"
pack() { (cd "$1" && "$NPM" pack --silent --cache "$D/cache" --pack-destination "$2" >/dev/null); }
install() { # <folder> <tarball folder>
  mkdir -p "$D/$1/node_modules"
  if [[ ! -e "$D/$1/node_modules/.package-lock.json" ]]; then cp -Rp node_modules/. "$D/$1/node_modules/"; touch "$D/$1/node_modules/.package-lock.json"; fi
  "$NPM" install --silent --cache "$D/cache" --offline --ignore-scripts --no-audit --no-fund --prefix "$D/$1" "$D/$2"/*.tgz >/dev/null
}
mkdir "$D/older" "$D/current"
pack "$D/source" "$D/older" & pack . "$D/current" & wait
install a older & install b current & wait

clean() { env -i PATH="$D/bin:/usr/bin:/bin" HOME="$H" CLAUDE_CONFIG_DIR="$H/.claude" CODEX_HOME="$H/.codex" CONTEXTBASE_CLAUDE="$CLAUDE" "$@"; }
run() { local app="$1"; shift; clean node "$D/$app/node_modules/obsidian-contextbase/dist/cli.js" "$@" --vault "$V"; }
# Calls the functions behind the user's own buttons in one of the two packages.
own() { clean node --input-type=module -e "$(cat <<'JS'
const [folder, vault, step, summary] = process.argv.slice(1);
const load = name => import(`${folder}/node_modules/obsidian-contextbase/dist/${name}.js`);
const { saveConfig, confirmAccess } = await load("config");
if (step === "rules") {
  saveConfig(vault, { tokenizer: "bigram", exclude: [], saveDeny: [], tools: ["search", "fetch", "recent", "propose"], reading: {
    topics: [{ id: "study", folders: ["Study"] }], profiles: [{ id: "default", topics: ["study"], allow: ["."] }, { id: "limited", topics: ["study"], allow: ["Study"], tools: ["search"] }] } });
  confirmAccess(vault);
} else {
  const { readFileSync } = await import("node:fs");
  const [{ propose }, { approve }, { TopicScope }, { digest }] = await Promise.all(["proposals", "approvals", "scope", "source"].map(load));
  const scope = new TopicScope(vault, "default");
  const sent = propose(vault, scope, { topic: "study", type: "decision", summary, body: `${summary}, because the user said so.`, distinct: true,
    sources: [{ path: "Study/Plan.md", revision: digest(readFileSync(`${vault}/Study/Plan.md`, "utf8")), startLine: 1, endLine: 2 }] }, "fixture");
  scope.close();
  console.log(approve(vault, sent.operation, { channel: "terminal" }).status);
}
JS
)" "$D/$1" "$V" "${@:2}"; }
finds() { run "$1" search "$2" --topic study | has "$2" && echo "  $1 finds: $2"; }
has() { grep -- "$1" >/dev/null; } # grep -q would stop reading and break the pipe
entries() { cat "$V/.claude/settings.local.json" "$V/.codex/config.toml" "$V/.codex/hooks.json"; }

printf '# Plan\nThe exam is in March.\n' > "$V/Study/Plan.md"
printf '{ "theme": "dark" }' > "$D/theirs.json"
mkdir "$V/.claude"; cp "$D/theirs.json" "$V/.claude/settings.local.json"

echo "1. $REF is installed and used"
own a rules
run a init --yes > "$D/init-a"
own a decide "Speaking lessons on Monday" | has approved
entries | has "$D/a/"
# A session that is open during the update keeps its own process.
exec 3> >(run a serve > "$D/out"; echo "$?" > "$D/ended")
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"open","version":"0"}}}' '{"jsonrpc":"2.0","method":"notifications/initialized"}' >&3

echo "2. this version replaces it"
run b init > "$D/plan"
grep -c "it ran .*$D/a/" "$D/plan"
entries | has "$D/a/"
run b init --yes > /dev/null
if entries | grep "$D/a/"; then echo "an entry still runs the older version"; exit 1; fi
finds b "Speaking lessons on Monday"
printf '%s\n' '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"search","arguments":{"topic":"study","query":"Speaking lessons"}}}' >&3
until_true() { for _ in $(seq 100); do "$@" && return; sleep 0.1; done; echo "waited in vain: $*"; exit 1; }
until_true grep -q '"id":2' "$D/out"
grep '"id":2' "$D/out" | has "Speaking lessons on Monday" && echo "  the open session still gets an answer"
exec 3>&-
until_true test -s "$D/ended"
[[ "$(cat "$D/ended")" == 0 ]] && echo "  and ends with its client"

echo "3. the clients read what was written"
run b doctor | tee "$D/doctor" | sed 's/^/  /'
if [[ -n "$CLAUDE" ]]; then (cd "$V" && clean "$CLAUDE" mcp get contextbase | has "Args: $D/b/") && echo "  Claude Code: registered"; fi
if [[ -n "$CODEX" ]]; then
  run b init --scope user --client codex --profile limited --yes > /dev/null
  (cd "$H" && clean "$CODEX" mcp get contextbase --json) | node -e '
    const { transport: { command, args } } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    require("assert").deepStrictEqual([command, ...args].slice(2), ["serve", "--vault", process.argv[1], "--profile", "limited"]);' "$V"
  echo "  Codex: registered for the role limited"
  run b uninstall --scope user --client codex --yes > /dev/null
  test ! -s "$H/.codex/config.toml" && test ! -e "$H/.codex/hooks.json"
fi

echo "4. and back to the older one"
own b decide "Listening lessons on Friday" | has approved
run b uninstall --yes > "$D/uninstall"
cmp "$D/theirs.json" "$V/.claude/settings.local.json"
test ! -e "$V/.codex"
if [[ -n "$CLAUDE" ]] && (cd "$V" && clean "$CLAUDE" mcp get contextbase >/dev/null 2>&1); then echo "still registered"; exit 1; fi
run a init --yes > /dev/null
finds a "Speaking lessons on Monday"
finds a "Listening lessons on Friday"

echo "5. a new version in the same place needs no new settings"
install a current
run a init > "$D/same"; sed "s/^/  /" "$D/same"
[[ "$(grep -c "^  [0-9]" "$D/same")" == 1 ]]
echo "Update OK"
