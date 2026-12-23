#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
D="$(mktemp -d "/private/tmp/contextbase-package.XXXXXX")"
trap 'rm -rf "$D"' EXIT
V="$D/vault"
mkdir -p "$D/bin" "$D/home" "$D/app" "$D/cache"
ln -s "$(command -v node)" "$D/bin/node"
seed_dependencies() {
  mkdir -p "$D/app/node_modules"
  cp -Rp node_modules/. "$D/app/node_modules/"
  touch "$D/app/node_modules/.package-lock.json"
}
seed_dependencies
npm pack --cache "$D/cache" --pack-destination "$D"
env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" "$(command -v npm)" install --cache "$D/cache" --offline --ignore-scripts --no-audit --no-fund --prefix "$D/app" "$D"/*.tgz
scripts/demo-setup.sh "$V"
CB="$D/app/node_modules/.bin/contextbase"
run() { env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" "$CB" "$@"; }
# The package can't confirm access without a person at a terminal, not even with --yes.
refuse_access() {
  if run access --vault "$1" --yes </dev/null >"$D/refused" 2>&1; then exit 1; fi
  grep 'A person has to confirm this' "$D/refused"
}
# So this script calls the function behind that question, in the installed package.
confirm_access() {
  env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" node --input-type=module \
    -e 'const { confirmAccess } = await import(process.argv[1]); confirmAccess(process.argv[2]);' \
    "$D/app/node_modules/obsidian-contextbase/dist/config.js" "$1"
}
run init --vault "$V" </dev/null
test ! -e "$V/.contextbase"
refuse_access "$V"
test ! -e "$V/.contextbase"
confirm_access "$V"
if [[ "${1:-}" == "--prepare-demo" ]]; then
  run doctor --vault "$V"
  trap - EXIT
  echo "Demo prepared without agent registrations. D=$D"
  exit 0
fi
run init --vault "$V" --yes
run doctor --vault "$V"
run search --vault "$V" 京都 | grep '京都 2026 行程'
run serve --vault "$V" </dev/null
env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" node scripts/packed-handoff.mjs "$CB" "$V"
printf 'package smoke preservation marker\n' > "$V/preservation-marker.md"
run uninstall --vault "$V" --yes
test ! -f "$V/.codex/hooks.json"
if grep -q mcp_servers.contextbase "$V/.codex/config.toml"; then exit 1; fi
env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" "$(command -v npm)" uninstall --cache "$D/cache" --offline --ignore-scripts --no-audit --no-fund --prefix "$D/app" obsidian-contextbase
test ! -e "$CB"
mv "$D/app" "$D/removed"
seed_dependencies
env -i PATH="$D/bin:/usr/bin:/bin" HOME="$D/home" "$(command -v npm)" install --cache "$D/cache" --offline --ignore-scripts --no-audit --no-fund --prefix "$D/app" "$D"/*.tgz
run init --vault "$V" --yes
test "$(cat "$V/preservation-marker.md")" = 'package smoke preservation marker'
run doctor --vault "$V"
run recent --vault "$V" | grep '第三天晚餐訂好祇園京料理'
run recent --vault "$V" | grep '第二天改去宇治'
# Exercise the packaged read-only path in a second, clean vault. No client registration.
S="$D/scoped"
mkdir -p "$S/.contextbase" "$S/Drafts" "$S/Sessions/Current"
cp docs/m5-example.json "$S/.contextbase/config.json"
printf '%s\n' '---' 'uid: track-01' 'tags: [song]' '---' 'clearmarker' > "$S/Intro.md"
printf '%s\n' 'clearmarker #song hiddenmarker' > "$S/Drafts/skip.md"
printf '%s\n' '[[Intro]] [[Drafts/skip]]' > "$S/Set list.md"
printf '%s\n' 'mixmarker' > "$S/Sessions/Current/Take.md"
refuse_access "$S"
confirm_access "$S"
run recent --vault "$S" | grep -q '"status":"select"'
result=$(run search clearmarker --topic songs --vault "$S")
[[ "$result" == *'"path":"Intro.md"'* && "$result" != *hiddenmarker* ]]
result=$(run fetch 'Set list.md' --topic setlist --vault "$S")
[[ "$result" == *'"links":["Intro.md"]'* && "$result" != *Drafts* ]]
run recent --active 'Sessions/Current/Take.md' --topic mix --vault "$S" | grep -q 'mixmarker'
test ! -e "$S/.contextbase/index.sqlite"
run decisions --vault "$S" | grep -q 'No decisions are recorded'
# Approving needs a person: without a terminal, or with --yes, it must refuse.
if run approve 0123456789ab --vault "$S" --yes 2>/dev/null; then exit 1; fi
# One profile less applies directly. Bringing it back needs a person, and nothing is served meanwhile.
cp "$S/.contextbase/config.json" "$D/rules.json"
node -e 'const fs = require("node:fs"), file = process.argv[1], rules = JSON.parse(fs.readFileSync(file, "utf8"));
  rules.reading.profiles.pop(); fs.writeFileSync(file, JSON.stringify(rules));' "$S/.contextbase/config.json"
run access --vault "$S" --yes >/dev/null
run search clearmarker --topic songs --vault "$S" | grep -q '"status":"ok"'
cp "$D/rules.json" "$S/.contextbase/config.json"
refuse_access "$S"
grep 'Profile "review" is new' "$D/refused"
if run search clearmarker --topic songs --vault "$S" >/dev/null; then exit 1; fi
echo 'Scoped read-only package checks passed.'
echo 'Package smoke test passed.'
