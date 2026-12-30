#!/usr/bin/env bash
# plan-maps: what Plan hands the Approve Plan gate, and how the change lands on a map that moved.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLAN_MAPS="$HERE/../plan-maps"

PASS=0
FAIL=0
SKIPPED=0
ok() { PASS=$((PASS + 1)); echo "  PASS: $1"; }
fail() { FAIL=$((FAIL + 1)); echo "  FAIL: $1"; }
skip() { SKIPPED=$((SKIPPED + 1)); echo "  SKIP: $1"; }

TMP=$(mktemp -d)
trap 'chmod -R u+rwx "$TMP" 2> /dev/null; rm -rf "$TMP"' EXIT
export PLAN_MAPS_OUT="$TMP/out/maps.json"
# The runner's own git config (autocrlf, hooks) must not reach the fake clones below.
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
# No node configuration unless a case writes one: outside a pod, apply checks no clone path.
export CHORUSKUBE_CONFIG="$TMP/no-config.json"
# The agent image has flock; a stock Mac does not. Only the concurrent-adds case needs a real one.
REAL_FLOCK=1
if ! command -v flock > /dev/null; then
  REAL_FLOCK=""
  mkdir -p "$TMP/bin"
  printf '#!/bin/sh\nexit 0\n' > "$TMP/bin/flock"
  chmod +x "$TMP/bin/flock"
  export PATH="$TMP/bin:$PATH"
fi
G=(git -c user.name=t -c user.email=t@t)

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

# Every refusal exits 1, as the help says, with a message that names the problem.
# refuses [-C DIR] WHY ARGS...: runs plan-maps in DIR (default: here).
refuses() {
  local dir="." why out status=0
  if [ "$1" = "-C" ]; then dir="$2"; shift 2; fi
  why="$1"
  shift
  out=$(cd "$dir" && "$PLAN_MAPS" "$@" 2>&1) || status=$?
  # git's or find's own message may come first; plan-maps's says what to do.
  local last="${out##*$'\n'}"
  if [ "$status" -eq 1 ] && [ "${last#plan-maps: }" != "$last" ]; then
    ok "refuses $why: ${last#plan-maps: }"
  else
    fail "refuses $why (exit $status: $out)"
  fi
}

echo "== add"
"$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after" --notes "$TMP/notes.json" > /dev/null \
  && ok "add records a repo" || fail "add records a repo"
[ "$(jq -c '[.repos.core.after[].path]' "$PLAN_MAPS_OUT")" \
  = '["archcanvas/.gitignore","archcanvas/api.yaml","archcanvas/main.yaml","archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml"]' ] \
  && ok "every file under archcanvas/ goes in, vendor/ included, sorted by path" \
  || fail "file list ($(jq -c '[.repos.core.after[].path]' "$PLAN_MAPS_OUT"))"
# same_bytes REPO SIDE PATH FILE, with PATH passed as $p.
same_bytes() { cmp -s <(jq -j --arg p "$3" ".repos.$1.$2[] | select(.path == \$p) | .content" "$PLAN_MAPS_OUT") "$4"; }
same_bytes core before archcanvas/api.yaml "$TMP/before/archcanvas/api.yaml" \
  && same_bytes core after archcanvas/main.yaml "$TMP/after/archcanvas/main.yaml" \
  && same_bytes core before archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml \
    "$TMP/before/archcanvas/vendor/github.com/o/base/abc/archcanvas/main.yaml" \
  && ok "each file keeps its bytes: CRLF, a missing final newline, Unicode" \
  || fail "a file's bytes changed on the way in"
[ "$(jq -c .repos.core.notes "$PLAN_MAPS_OUT")" = '[{"address":"main:cache","why":"① reads repeat"}]' ] \
  && ok "the notes go in as given" || fail "notes ($(jq -c .repos.core.notes "$PLAN_MAPS_OUT"))"

"$PLAN_MAPS" add --repo web --before "$TMP/before" --after "$TMP/after" > /dev/null
"$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after" > /dev/null
[ "$(jq -c '[.repos | keys_unsorted[]], .repos.core.notes, .repos.web.notes' "$PLAN_MAPS_OUT" | tr '\n' ' ')" \
  = '["core","web"] [] [] ' ] \
  && ok "a second repo joins; re-adding one replaces its entry in place; no notes is an empty list" \
  || fail "repos ($(jq -c '.repos | keys_unsorted' "$PLAN_MAPS_OUT"))"

# Past one command-line argument's limit (128 KiB on Linux), where a copy passed as an argument breaks.
cp -R "$TMP/before" "$TMP/big-before"
cp -R "$TMP/after" "$TMP/big-after"
for i in 1 2 3; do
  head -c 60000 /dev/zero | tr '\0' 'x' > "$TMP/big-before/archcanvas/big$i.yaml"
  cp "$TMP/big-before/archcanvas/big$i.yaml" "$TMP/big-after/archcanvas/big$i.yaml"
done
PLAN_MAPS_OUT="$TMP/big/maps.json" "$PLAN_MAPS" add --repo big --before "$TMP/big-before" --after "$TMP/big-after" > /dev/null \
  && cmp -s <(jq -j '.repos.big.after[] | select(.path == "archcanvas/big3.yaml") | .content' "$TMP/big/maps.json") \
    "$TMP/big-after/archcanvas/big3.yaml" \
  && ok "a map of 180 kB goes in whole" || fail "a map of 180 kB goes in whole"

# Repo sessions may record their repos at the same moment.
if [ -n "$REAL_FLOCK" ]; then
  for i in 1 2 3 4 5 6; do
    PLAN_MAPS_OUT="$TMP/race/maps.json" "$PLAN_MAPS" add --repo "r$i" --before "$TMP/before" --after "$TMP/after" > /dev/null &
  done
  wait
  [ "$(jq -c '.repos | keys' "$TMP/race/maps.json")" = '["r1","r2","r3","r4","r5","r6"]' ] \
    && ok "six adds at once keep all six repos" || fail "six adds at once ($(jq -c '.repos | keys' "$TMP/race/maps.json"))"
else
  skip "six adds at once: no flock here (the agent image has it)"
fi

refuses "a map unchanged outside vendor/" add --repo x --before "$TMP/before" --after "$TMP/before"
mkdir -p "$TMP/latin1/archcanvas"
printf 'name: caf\xe9\n' > "$TMP/latin1/archcanvas/main.yaml"
refuses "a file that is not UTF-8" add --repo x --before "$TMP/before" --after "$TMP/latin1"
# Past U+10FFFF: iconv lets it through, jq would rewrite it.
mkdir -p "$TMP/high/archcanvas"
printf 'name: \xf4\x90\x80\x80\n' > "$TMP/high/archcanvas/main.yaml"
refuses "bytes past U+10FFFF" add --repo x --before "$TMP/before" --after "$TMP/high"
mkdir -p "$TMP/badname/archcanvas"
if printf 'x\n' 2> /dev/null > "$TMP/badname/archcanvas/caf"$'\xe9'".yaml"; then
  refuses "a file name that is not UTF-8" add --repo x --before "$TMP/before" --after "$TMP/badname"
else
  skip "a file name that is not UTF-8: this filesystem refuses such names itself"
fi
mkdir -p "$TMP/many/archcanvas"
for i in $(seq 1 501); do : > "$TMP/many/archcanvas/f$i.yaml"; done
refuses "a copy over 500 files" add --repo x --before "$TMP/before" --after "$TMP/many"
cp -R "$TMP/after" "$TMP/linked"
ln -s main.yaml "$TMP/linked/archcanvas/alias.yaml"
refuses "a symlink inside the map" add --repo x --before "$TMP/before" --after "$TMP/linked"
mkdir -p "$TMP/linkroot"
ln -s "$TMP/after/archcanvas" "$TMP/linkroot/archcanvas"
refuses "a symlinked archcanvas/" add --repo x --before "$TMP/before" --after "$TMP/linkroot"
if [ "$(id -u)" -ne 0 ]; then
  cp -R "$TMP/after" "$TMP/locked"
  mkdir -p "$TMP/locked/archcanvas/sub"
  printf 'nodes: []\n' > "$TMP/locked/archcanvas/sub/c.yaml"
  chmod 000 "$TMP/locked/archcanvas/sub"
  refuses "a folder it cannot read, rather than leaving it out" add --repo x --before "$TMP/before" --after "$TMP/locked"
else
  skip "a folder it cannot read: root reads every folder"
fi
printf '{"address": "main:a"}' > "$TMP/bad-notes.json"
refuses "notes that are not a list of {address, why}" \
  add --repo x --before "$TMP/before" --after "$TMP/after" --notes "$TMP/bad-notes.json"
refuses "a folder with no archcanvas/" add --repo x --before "$TMP" --after "$TMP/after"
refuses "add without --after" add --repo x --before "$TMP/before"
refuses "--repo without a value" add --repo
refuses "an unknown command" remove --repo x
[ "$(ls -A "$TMP/out")" = "maps.json" ] && ok "a refused add leaves nothing beside maps.json" \
  || fail "files beside maps.json: $(ls -A "$TMP/out" | tr '\n' ' ')"
[ "$(jq -c '.repos | keys' "$PLAN_MAPS_OUT")" = '["core","web"]' ] \
  && ok "a refused add leaves the recorded repos as they were" || fail "recorded repos changed"

echo "== patch"
"$PLAN_MAPS" patch --repo core --maps "$PLAN_MAPS_OUT" > "$TMP/core.patch"
grep -q 'vendor/' "$TMP/core.patch" && fail "the patch leaves vendor/ out" || ok "the patch leaves vendor/ out"
grep -q '^diff --git a/archcanvas/main.yaml b/archcanvas/main.yaml$' "$TMP/core.patch" \
  && ok "the patch names the map's own paths" || fail "patch paths ($(grep '^diff' "$TMP/core.patch"))"
jq '.repos.same = {before: .repos.core.before, after: .repos.core.before, notes: []}' "$PLAN_MAPS_OUT" > "$TMP/same.json"
[ -z "$("$PLAN_MAPS" patch --repo same --maps "$TMP/same.json")" ] \
  && ok "an unchanged map prints no patch" || fail "an unchanged map prints no patch"
refuses "a repo the maps do not name" patch --repo nope --maps "$PLAN_MAPS_OUT"
printf '{"repos": ' > "$TMP/cut.json"
out=$("$PLAN_MAPS" patch --repo core --maps "$TMP/cut.json" 2>&1 || true)
[ "$out" = "plan-maps: $TMP/cut.json is not JSON" ] && ok "maps that are not JSON say so" || fail "not JSON: $out"
jq '.repos.evil = {before: [], after: [{path: "archcanvas/../../escape", content: "x"}], notes: []}' \
  "$PLAN_MAPS_OUT" > "$TMP/evil.json"
refuses "a path that climbs out of archcanvas/" patch --repo evil --maps "$TMP/evil.json"
[ ! -e "$TMP/escape" ] && ok "nothing is written outside the patch's work folder" || fail "a path escaped"
jq '.repos.odd = {before: "x", after: [], notes: []}' "$PLAN_MAPS_OUT" > "$TMP/odd.json"
refuses "a side that is not a list of files" patch --repo odd --maps "$TMP/odd.json"

echo "== apply"
# The default branch moved after the plan: another canvas changed, and the root canvas's first line.
ORIGIN="$TMP/origin"
mkdir -p "$ORIGIN"
cp -R "$TMP/before/archcanvas" "$ORIGIN/"
git -C "$ORIGIN" init -q
"${G[@]}" -C "$ORIGIN" add -A
"${G[@]}" -C "$ORIGIN" commit -qm before
printf 'nodes:\n  - id: svc\r\n  - id: worker\n' > "$ORIGIN/archcanvas/api.yaml"
printf 'apiVersion: archcanvas/v1  # moved\nnodes:\n  - id: api\n' > "$ORIGIN/archcanvas/main.yaml"
"${G[@]}" -C "$ORIGIN" commit -qam "merged since the plan"
# Plan's and Build's clones may be shallow: the plan's before blobs are not in them.
CLONE="$TMP/clone"
git clone -q --depth 1 "file://$ORIGIN" "$CLONE"

out=$(cd "$CLONE/archcanvas" && "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT") \
  && grep -q 'id: cache' "$CLONE/archcanvas/main.yaml" \
  && grep -q '# moved' "$CLONE/archcanvas/main.yaml" \
  && grep -q 'id: worker' "$CLONE/archcanvas/api.yaml" \
  && ok "apply merges the change over a moved map in a shallow clone, from a subfolder" \
  || fail "apply over a moved map (${out:-}; $(git -C "$CLONE" status --short | tr '\n' ' '))"
trailer=$(sed -n 's/.*trailer \(Plan-Maps: [0-9a-f]*\)$/\1/p' <<< "${out:-}")
[ -n "$trailer" ] && ok "apply prints the trailer for the change's commit: $trailer" || fail "no trailer in: ${out:-}"
"${G[@]}" -C "$CLONE" commit -qam "The map shows the cache" --trailer "$trailer"
# A later Build pass: the map has since followed what was built.
printf 'built: differently\n' >> "$CLONE/archcanvas/main.yaml"
"${G[@]}" -C "$CLONE" commit -qam "The map follows the build"
out=$(cd "$CLONE" && "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT") \
  && grep -q 'already on this branch' <<< "$out" \
  && [ -z "$(git -C "$CLONE" status --porcelain)" ] \
  && ok "a second apply finds its commit and leaves the map as built" || fail "second apply (${out:-})"
(cd "$CLONE" && "$PLAN_MAPS" apply --repo same --maps "$TMP/same.json" | grep -q 'nothing to apply') \
  && ok "apply of an unchanged map does nothing" || fail "apply of an unchanged map"
# Where the default branch rewrote the very lines the plan changed, the conflict is left to resolve.
CONFLICT="$TMP/conflict"
git clone -q --depth 1 "file://$ORIGIN" "$CONFLICT"
printf 'apiVersion: archcanvas/v1  # moved\nnodes:\n  - id: api\n    description: "other"\n' > "$CONFLICT/archcanvas/main.yaml"
"${G[@]}" -C "$CONFLICT" commit -qam "rewrote the api node"
refuses -C "$CONFLICT" "to hide a conflict" apply --repo core --maps "$PLAN_MAPS_OUT"
grep -q '^<<<<<<<' "$CONFLICT/archcanvas/main.yaml" && ok "the conflict is marked in the file" || fail "no conflict markers"
# git refusing the change outright is not a conflict, and the message does not send you to git status.
CLASH="$TMP/clash"
git clone -q --depth 1 "file://$ORIGIN" "$CLASH"
git -C "$CLASH" rm -q archcanvas/main.yaml
mkdir -p "$CLASH/archcanvas/main.yaml"
printf 'x\n' > "$CLASH/archcanvas/main.yaml/inner"
"${G[@]}" -C "$CLASH" add -A
"${G[@]}" -C "$CLASH" commit -qm "main.yaml became a folder"
out=$(cd "$CLASH" && "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT" 2>&1) && fail "a refused change exits 1" \
  || { grep -q 'git could not apply core' <<< "$out" && ok "a change git refuses says so, not conflicts" || fail "refused: $out"; }

# In a pod, the node's configuration says where each repo's clone is. The web clone would take
# core's change cleanly, so only the check stops it.
WEB="$TMP/web"
git clone -q --depth 1 "file://$ORIGIN" "$WEB"
jq -n --arg core "$CLONE" --arg web "$WEB" \
  '{repos: [{name: "core", local_path: $core}, {name: "web", local_path: $web}]}' > "$TMP/config.json"
out=$(cd "$WEB" && CHORUSKUBE_CONFIG="$TMP/config.json" "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT" 2>&1) \
  && fail "refuses another repo's clone ($out)" \
  || { [ "$out" = "plan-maps: this is not core's clone, which is $CLONE" ] && [ -z "$(git -C "$WEB" status --porcelain)" ] \
    && ok "refuses another repo's clone, and leaves it untouched" || fail "another repo's clone: $out"; }
jq -n --arg web "$WEB" '{repos: [{name: "web", local_path: $web}]}' > "$TMP/config-web.json"
out=$(cd "$CLONE" && CHORUSKUBE_CONFIG="$TMP/config-web.json" "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT" 2>&1) \
  && fail "refuses a repo the configuration does not name ($out)" \
  || { [ "$out" = "plan-maps: $TMP/config-web.json names no repo core" ] \
    && ok "refuses a repo the configuration does not name" || fail "unnamed repo: $out"; }
out=$(cd "$CLONE" && CHORUSKUBE_CONFIG="$TMP/config.json" "$PLAN_MAPS" apply --repo core --maps "$PLAN_MAPS_OUT" 2>&1) \
  && grep -q 'already on this branch' <<< "$out" && ok "apply in the repo's own clone passes the check" \
  || fail "own clone: $out"

echo "== replan"
# Build applied the first plan (above); Review sent the Story back; the second plan restored the
# first plan's edit and changed the api node's description. The branch also holds Build's own line.
cp -R "$TMP/after" "$TMP/after2"
printf 'apiVersion: archcanvas/v1\nnodes:\n  - id: api\n    description: "café → cache, warmed"\n  - id: cache\n' \
  > "$TMP/after2/archcanvas/main.yaml"
cp "$PLAN_MAPS_OUT" "$TMP/plan1.json"
PLAN_MAPS_OUT="$TMP/plan2/maps.json" "$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after2" \
  --maps "$TMP/plan1.json" > /dev/null
[ "$(jq '.repos.core.previous | length' "$TMP/plan2/maps.json")" = 1 ] \
  && ok "the second plan's entry keeps the plan it follows" || fail "no previous plan in the second entry"
out=$(cd "$CLONE" && "$PLAN_MAPS" apply --repo core --maps "$TMP/plan2/maps.json" 2>&1) \
  && grep -q 'cache, warmed' "$CLONE/archcanvas/main.yaml" \
  && grep -q 'built: differently' "$CLONE/archcanvas/main.yaml" \
  && [ "$(grep -c 'id: cache' "$CLONE/archcanvas/main.yaml")" = 1 ] \
  && grep -q 'since the plan this branch holds' <<< "$out" \
  && ok "after a replan, apply lays only what changed since the plan the branch holds" \
  || fail "replan apply ($out; $(git -C "$CLONE" status --short | tr '\n' ' '))"
id1=${trailer#Plan-Maps: }
id2=$(sed -n 's/.*trailer Plan-Maps: \([0-9a-f]*\)$/\1/p' <<< "$out")
"${G[@]}" -C "$CLONE" commit -qam "The map shows the warmed cache" --trailer "Plan-Maps: $id2"
# A third plan follows the second: the chain keeps both, newest first.
cp -R "$TMP/after2" "$TMP/after3"
printf 'nodes:\n  - id: svc\r\n' > "$TMP/after3/archcanvas/api.yaml"
printf 'kind: note\n' > "$TMP/after3/archcanvas/notes.yaml"
PLAN_MAPS_OUT="$TMP/plan3/maps.json" "$PLAN_MAPS" add --repo core --before "$TMP/before" --after "$TMP/after3" \
  --maps "$TMP/plan2/maps.json" > /dev/null
[ "$(jq -c '[.repos.core.previous[].id]' "$TMP/plan3/maps.json")" = "[\"$id2\",\"$id1\"]" ] \
  && ok "a third plan keeps both plans it follows, newest first" \
  || fail "chain $(jq -c '[.repos.core.previous[].id]' "$TMP/plan3/maps.json"), want [$id2,$id1]"
out=$(cd "$CLONE" && "$PLAN_MAPS" apply --repo core --maps "$TMP/plan3/maps.json" 2>&1) \
  && grep -q "since the plan this branch holds (Plan-Maps: $id2)" <<< "$out" \
  && [ -f "$CLONE/archcanvas/notes.yaml" ] && grep -q 'cache, warmed' "$CLONE/archcanvas/main.yaml" \
  && ok "the third plan merges over the newest plan the branch holds" || fail "third apply ($out)"

echo "== eol"
# A repo that checks its maps out with CRLF: the clone's blobs hold LF, its files CRLF.
EOL="$TMP/eol-origin"
mkdir -p "$EOL/archcanvas"
printf '*.yaml text eol=crlf\n' > "$EOL/.gitattributes"
printf 'apiVersion: archcanvas/v1\nnodes:\n  - id: api\n' > "$EOL/archcanvas/main.yaml"
git -C "$EOL" init -q
"${G[@]}" -C "$EOL" add -A
"${G[@]}" -C "$EOL" commit -qm map
git clone -q --depth 1 "file://$EOL" "$TMP/eol-plan"
mkdir -p "$TMP/eol-before"
cp -R "$TMP/eol-plan/archcanvas" "$TMP/eol-before/"
printf 'apiVersion: archcanvas/v1\r\nnodes:\r\n  - id: api\r\n  - id: cache\r\n' > "$TMP/eol-plan/archcanvas/main.yaml"
PLAN_MAPS_OUT="$TMP/eol/maps.json" "$PLAN_MAPS" add --repo eol --before "$TMP/eol-before" --after "$TMP/eol-plan" > /dev/null
git clone -q --depth 1 "file://$EOL" "$TMP/eol-build"
(cd "$TMP/eol-build" && "$PLAN_MAPS" apply --repo eol --maps "$TMP/eol/maps.json" > /dev/null 2>&1) \
  && cmp -s "$TMP/eol-build/archcanvas/main.yaml" "$TMP/eol-plan/archcanvas/main.yaml" \
  && ok "apply lays the change cleanly where .gitattributes checks maps out with CRLF" \
  || fail "eol apply ($(git -C "$TMP/eol-build" status --short | tr '\n' ' '))"
# The suite runs inside this repo's checkout: the ceiling keeps git from finding it above $TMP.
mkdir -p "$TMP/no-clone"
GIT_CEILING_DIRECTORIES="$TMP" refuses -C "$TMP/no-clone" "apply outside a clone" apply --repo core --maps "$PLAN_MAPS_OUT"

echo "Results: $PASS passed, $FAIL failed, $SKIPPED skipped"
[ "$FAIL" -eq 0 ]
