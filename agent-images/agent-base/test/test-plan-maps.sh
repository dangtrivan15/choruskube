#!/usr/bin/env bash
# plan-maps: what Plan hands the Approve Plan gate, and the patch Build lays over a moved map.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLAN_MAPS="$HERE/../plan-maps"

PASS=0
FAIL=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }

TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
export PLAN_MAPS_OUT="$TMP/out/maps.json"
# The runner's own git config (autocrlf, hooks) must not reach the fake clone below.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1

# A map before the plan: a root canvas, a child canvas and a vendored base file.
mkdir -p "$TMP/before/archcanvas/vendor/github.com/o/base/abc/archcanvas"
printf 'apiVersion: archcanvas/v1\nnodes:\n  - id: api\n' > "$TMP/before/archcanvas/main.yaml"
printf 'nodes:\n  - id: svc\r\n' > "$TMP/before/archcanvas/api.yaml"
printf 'no final newline' > "$TMP/before/archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml"
printf 'vendor/\n' > "$TMP/before/archcanvas/.gitignore"
# The plan's end state: a cache added to the root canvas, a description in Unicode.
cp -R "$TMP/before" "$TMP/after"
printf 'apiVersion: archcanvas/v1\nnodes:\n  - id: api\n    description: "café → cache"\n  - id: cache\n' \
  > "$TMP/after/archcanvas/main.yaml"
printf '[{"address": "main:cache", "why": "① reads repeat"}]' > "$TMP/notes.json"

echo "== add"
"$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after" --notes "$TMP/notes.json" > /dev/null \
  && ok "add records a repo" || fail "add records a repo"
[ "$(jq -c '[.repos.core.after[].path]' "$PLAN_MAPS_OUT")" \
  = '["archcanvas/.gitignore","archcanvas/api.yaml","archcanvas/main.yaml","archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml"]' ] \
  && ok "every file under archcanvas/ goes in, vendor/ included, sorted by path" \
  || fail "file list ($(jq -c '[.repos.core.after[].path]' "$PLAN_MAPS_OUT"))"
same_bytes() { cmp -s <(jq -j --arg p "$2" ".repos.core.$1[] | select(.path == \$p) | .content" "$PLAN_MAPS_OUT") "$3"; }
same_bytes before archcanvas/api.yaml "$TMP/before/archcanvas/api.yaml" \
  && same_bytes after archcanvas/main.yaml "$TMP/after/archcanvas/main.yaml" \
  && same_bytes before archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml \
    "$TMP/before/archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml" \
  && ok "each file keeps its bytes: CRLF, a missing final newline, Unicode" \
  || fail "a file's bytes changed on the way in"
[ "$(jq -c .repos.core.notes "$PLAN_MAPS_OUT")" = '[{"address":"main:cache","why":"① reads repeat"}]' ] \
  && ok "the notes go in as given" || fail "notes ($(jq -c .repos.core.notes "$PLAN_MAPS_OUT"))"

"$PLAN_MAPS" add --repo web --before "$TMP/before" --after "$TMP/before" > /dev/null
"$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after" > /dev/null
[ "$(jq -c '[.repos | keys_unsorted[]], .repos.core.notes, .repos.web.notes' "$PLAN_MAPS_OUT" | tr '\n' ' ')" \
  = '["core","web"] [] [] ' ] \
  && ok "a second repo joins; re-adding one replaces its entry in place; no notes is an empty list" \
  || fail "repos ($(jq -c '.repos | keys_unsorted' "$PLAN_MAPS_OUT"))"

refuses() {
  local why="$1"
  shift
  if out=$("$PLAN_MAPS" "$@" 2>&1); then fail "refuses $why"; else ok "refuses $why: ${out#plan-maps: }"; fi
}
mkdir -p "$TMP/latin1/archcanvas"
printf 'name: caf\xe9\n' > "$TMP/latin1/archcanvas/main.yaml"
refuses "a file that is not UTF-8" add --repo x --before "$TMP/before" --after "$TMP/latin1"
mkdir -p "$TMP/many/archcanvas"
for i in $(seq 1 501); do : > "$TMP/many/archcanvas/f$i.yaml"; done
refuses "a copy over 500 files" add --repo x --before "$TMP/before" --after "$TMP/many"
printf '{"address": "main:a"}' > "$TMP/bad-notes.json"
refuses "notes that are not a list of {address, why}" \
  add --repo x --before "$TMP/before" --after "$TMP/after" --notes "$TMP/bad-notes.json"
refuses "a folder with no archcanvas/" add --repo x --before "$TMP" --after "$TMP/after"
refuses "add without --after" add --repo x --before "$TMP/before"

echo "== patch"
# The repo's map moved after the plan: another canvas changed on the default branch.
CLONE="$TMP/clone"
mkdir -p "$CLONE"
cp -R "$TMP/before/archcanvas" "$CLONE/"
git -C "$CLONE" init -q
git -C "$CLONE" -c user.name=t -c user.email=t@t add -A
git -C "$CLONE" -c user.name=t -c user.email=t@t commit -qm before
printf 'nodes:\n  - id: svc\r\n  - id: worker\n' > "$CLONE/archcanvas/api.yaml"
git -C "$CLONE" -c user.name=t -c user.email=t@t commit -qam "merged since the plan"

"$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after" > /dev/null
"$PLAN_MAPS" patch --repo core --maps "$PLAN_MAPS_OUT" > "$TMP/core.patch"
grep -q 'vendor/' "$TMP/core.patch" && fail "the patch leaves vendor/ out" || ok "the patch leaves vendor/ out"
(cd "$CLONE" && git apply --3way "$TMP/core.patch") \
  && cmp -s "$CLONE/archcanvas/main.yaml" "$TMP/after/archcanvas/main.yaml" \
  && grep -q 'id: worker' "$CLONE/archcanvas/api.yaml" \
  && ok "the patch applies over a map that moved, keeping the change merged since the plan" \
  || fail "the patch applies over a moved map ($(cd "$CLONE" && git status --short))"
[ -z "$("$PLAN_MAPS" patch --repo web --maps "$PLAN_MAPS_OUT")" ] \
  && ok "an unchanged map prints no patch" || fail "an unchanged map prints no patch"
refuses "a repo the maps do not name" patch --repo nope --maps "$PLAN_MAPS_OUT"
jq '.repos.evil = {before: [], after: [{path: "archcanvas/../../escape", content: "x"}], notes: []}' \
  "$PLAN_MAPS_OUT" > "$TMP/evil.json"
refuses "a path that climbs out of archcanvas/" patch --repo evil --maps "$TMP/evil.json"
[ ! -e "$TMP/escape" ] && ok "nothing is written outside the patch's work folder" || fail "a path escaped"

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
