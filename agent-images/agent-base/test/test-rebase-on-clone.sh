#!/bin/bash
# Unit tests for entrypoint.sh's rebase-on-clone functions (no live container needed).
#
# Runs the real functions, extracted from entrypoint.sh, against real git repos (a bare
# repo standing in for origin), the same extract-the-fragment style as
# test-config-parsing.sh's Test 21, so the outcome recorded is the one that ships.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

ENTRYPOINT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/entrypoint.sh"

# The entrypoint sets the committer identity globally before cloning (rebase needs one).
# A throwaway HOME gives these repos the same, and keeps the developer's own git config
# (signing, hooks, default branch) out of the result.
export HOME="$TESTDIR/home"
export XDG_CONFIG_HOME="$HOME/.config"
export GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME"
git config --global user.email "agent@choruskube.local"
git config --global user.name "ChorusKube Agent"
git config --global commit.gpgsign false
git config --global init.defaultBranch main
git config --global advice.detachedHead false

# record-base is the API boundary; the stub only proves it was called.
FAKE_BIN="$TESTDIR/bin"
mkdir -p "$FAKE_BIN"
cat > "$FAKE_BIN/record-base" <<'STUB'
#!/bin/bash
touch "$CASE_DIR/recorded"
STUB
chmod +x "$FAKE_BIN/record-base"
# Step 3's reset runs the real sanitize-clone, found on PATH as in the image.
cp "$(dirname "$ENTRYPOINT")/sanitize-clone" "$FAKE_BIN/sanitize-clone"

# --- Fixtures ---

rc_origin() {
  # $1 = repo name, $2 = default branch. Creates $TESTDIR/$1.git (bare, HEAD -> $2) with a
  # seed commit carrying f.txt, plus $TESTDIR/$1-seed, a full clone used to push more commits.
  local name="$1" default="$2"
  local remote="$TESTDIR/$name.git" seed="$TESTDIR/$name-seed"
  git init -q --bare "$remote"
  git -C "$remote" symbolic-ref HEAD "refs/heads/$default"
  git init -q "$seed"
  echo base > "$seed/f.txt"
  git -C "$seed" add -A
  git -C "$seed" commit -q -m seed
  git -C "$seed" branch -M "$default"
  git -C "$seed" remote add origin "$remote"
  git -C "$seed" push -q origin "$default"
}

rc_commit() {
  # $1 = repo name, $2 = branch (created from the current one if new), $3 = file, $4 = content.
  local seed="$TESTDIR/$1-seed"
  git -C "$seed" checkout -q "$2" 2>/dev/null || git -C "$seed" checkout -q -b "$2"
  echo "$4" > "$seed/$3"
  git -C "$seed" add -A
  git -C "$seed" commit -q -m "edit $3 on $2"
  git -C "$seed" push -q origin "$2"
}

rc_clone() {
  # $1 = repo name, $2 = clone path, $3 = run branch ("" for none). Mirrors Step 3's clone.
  git clone -q --depth 1 --no-single-branch "file://$TESTDIR/$1.git" "$2"
  if [ -n "$3" ]; then
    git -C "$2" checkout -q "$3" 2>/dev/null || git -C "$2" checkout -q -b "$3"
  fi
  return 0
}

rc_run() {
  # $1 = case dir; stdin = commands to run after the extracted functions are defined.
  # Leaves combined output in RC_OUT and the exit status in RC_RC.
  local case_dir="$1" harness="$1/harness.sh"
  mkdir -p "$case_dir"
  {
    echo 'set -euo pipefail'
    printf 'WORKSPACE_IN=%q\n' "$case_dir/in"
    printf 'REPO_BASE_DIR=%q\n' "$case_dir/bases"
    printf 'export CASE_DIR=%q\n' "$case_dir"
    printf 'PATH=%q:"$PATH"\n' "$FAKE_BIN"
    awk '/^# --- Rebase-on-clone:/{f=1} /^# --- Step 3:/{f=0} f' "$ENTRYPOINT"
    cat
  } > "$harness"
  set +e
  RC_OUT=$(bash "$harness" 2>&1)
  RC_RC=$?
  set -e
}

base_field() {
  # $1 = case dir, $2 = repo name, $3 = jq filter over that repo's recorded base
  jq -r "$3" "$1/bases/$2.json" 2>/dev/null || echo "<no record>"
}

# --- Test 1: no run branch (spec node) — the clone's HEAD is the base ---
rc_origin nobranch main
C1="$TESTDIR/case1"
rc_clone nobranch "$C1/work" ""
rc_run "$C1" <<EOF
rebase_onto_default nobranch "$C1/work" "" id-1
finish_repo_bases
EOF
[ "$RC_RC" -eq 0 ] && ok "no branch: exits 0" || fail "no branch: exits 0 ($RC_OUT)"
[ "$(base_field "$C1" nobranch .outcome)" = "clean" ] \
  && ok "no branch: outcome clean" || fail "no branch: outcome clean ($(base_field "$C1" nobranch .))"
[ "$(base_field "$C1" nobranch .baseSha)" = "$(git -C "$TESTDIR/nobranch.git" rev-parse main)" ] \
  && ok "no branch: baseSha is origin's main" || fail "no branch: baseSha is origin's main"
[ "$(base_field "$C1" nobranch .gitRepoId)" = "id-1" ] \
  && ok "no branch: record carries the git repo id" || fail "no branch: record carries the git repo id"
[ "$(base_field "$C1" nobranch .defaultBranch)" = "main" ] \
  && ok "no branch: record names the default branch" \
  || fail "no branch: record names the default branch ($(base_field "$C1" nobranch .))"
[ ! -e "$C1/in/rebase_status.md" ] \
  && ok "no branch: no rebase status for the agent" || fail "no branch: no rebase status for the agent"

# --- Test 2: clean rebase onto a default branch that moved after the branch was cut ---
rc_origin clean main
rc_commit clean run b.txt branch-work
git -C "$TESTDIR/clean-seed" checkout -q main
rc_commit clean main m.txt main-moved
C2="$TESTDIR/case2"
rc_clone clean "$C2/work" run
rc_run "$C2" <<EOF
rebase_onto_default clean "$C2/work" run id-2
finish_repo_bases
EOF
MAIN_TIP=$(git -C "$TESTDIR/clean.git" rev-parse main)
[ "$RC_RC" -eq 0 ] && ok "clean rebase: exits 0" || fail "clean rebase: exits 0 ($RC_OUT)"
[ "$(base_field "$C2" clean .outcome)" = "clean" ] \
  && ok "clean rebase: outcome clean" || fail "clean rebase: outcome clean ($(base_field "$C2" clean .))"
[ "$(base_field "$C2" clean .baseSha)" = "$MAIN_TIP" ] \
  && ok "clean rebase: baseSha is the new main tip" || fail "clean rebase: baseSha is the new main tip"
[ "$(git -C "$C2/work" rev-parse HEAD^)" = "$MAIN_TIP" ] \
  && ok "clean rebase: the run branch now sits on the new main tip" \
  || fail "clean rebase: the run branch now sits on the new main tip"
[ "$(git -C "$C2/work" rev-parse --abbrev-ref HEAD)" = "run" ] \
  && ok "clean rebase: still on the run branch" || fail "clean rebase: still on the run branch"
[ "$(base_field "$C2" clean '.conflictedFiles | length')" = "0" ] \
  && ok "clean rebase: no conflicted files" || fail "clean rebase: no conflicted files"
[ ! -e "$C2/in/rebase_status.md" ] \
  && ok "clean rebase: no rebase status for the agent" || fail "clean rebase: no rebase status for the agent"
[ -e "$C2/recorded" ] && ok "clean rebase: bases recorded" || fail "clean rebase: bases recorded"

# --- Test 3: run branch not on origin yet (the first push) ---
# Fetching the default branch must not depend on the run branch existing remotely.
rc_origin newbranch main
C3="$TESTDIR/case3"
rc_clone newbranch "$C3/work" run
rc_run "$C3" <<EOF
rebase_onto_default newbranch "$C3/work" run id-3
EOF
[ "$RC_RC" -eq 0 ] && ok "new branch: exits 0" || fail "new branch: exits 0 ($RC_OUT)"
[ "$(base_field "$C3" newbranch .outcome)" = "clean" ] \
  && ok "new branch not on origin: outcome clean" \
  || fail "new branch not on origin: outcome clean ($(base_field "$C3" newbranch .))"
[ "$(base_field "$C3" newbranch .baseSha)" = "$(git -C "$TESTDIR/newbranch.git" rev-parse main)" ] \
  && ok "new branch not on origin: baseSha is origin's main" \
  || fail "new branch not on origin: baseSha is origin's main"
[ ! -e "$C3/bases/newbranch.status.md" ] \
  && ok "new branch not on origin: no status fragment" || fail "new branch not on origin: no status fragment"

# --- Test 4: conflict — recorded, aborted, and surfaced to the agent ---
rc_origin conflict main
rc_commit conflict run f.txt from-branch
git -C "$TESTDIR/conflict-seed" checkout -q main
rc_commit conflict main f.txt from-main
C4="$TESTDIR/case4"
rc_clone conflict "$C4/work" run
RUN_TIP_BEFORE=$(git -C "$C4/work" rev-parse HEAD)
rc_run "$C4" <<EOF
rebase_onto_default conflict "$C4/work" run id-4
finish_repo_bases
EOF
[ "$RC_RC" -eq 0 ] && ok "conflict: exits 0" || fail "conflict: exits 0 ($RC_OUT)"
[ "$(base_field "$C4" conflict .outcome)" = "conflict" ] \
  && ok "conflict: outcome conflict" || fail "conflict: outcome conflict ($(base_field "$C4" conflict .))"
[ "$(base_field "$C4" conflict .baseSha)" = "null" ] \
  && ok "conflict: baseSha null" || fail "conflict: baseSha null"
[ "$(base_field "$C4" conflict '.conflictedFiles | tojson')" = '["f.txt"]' ] \
  && ok "conflict: conflictedFiles names f.txt" \
  || fail "conflict: conflictedFiles names f.txt ($(base_field "$C4" conflict '.conflictedFiles | tojson'))"
GIT_DIR_4=$(git -C "$C4/work" rev-parse --absolute-git-dir)
[ ! -d "$GIT_DIR_4/rebase-merge" ] && [ ! -d "$GIT_DIR_4/rebase-apply" ] \
  && ok "conflict: no rebase left in progress" || fail "conflict: no rebase left in progress"
[ "$(git -C "$C4/work" rev-parse HEAD)" = "$RUN_TIP_BEFORE" ] && [ -z "$(git -C "$C4/work" status --porcelain)" ] \
  && ok "conflict: the branch is back where it was, with no conflict markers" \
  || fail "conflict: the branch is back where it was, with no conflict markers"
grep -q "f.txt" "$C4/in/rebase_status.md" 2>/dev/null \
  && ok "conflict: rebase status names the conflicted file" \
  || fail "conflict: rebase status names the conflicted file"
grep -q "force-with-lease" "$C4/in/rebase_status.md" 2>/dev/null \
  && ok "conflict: rebase status tells the agent how to push" \
  || fail "conflict: rebase status tells the agent how to push"
[ -e "$C4/recorded" ] && ok "conflict: bases still recorded" || fail "conflict: bases still recorded"

# --- Test 5: a default branch that is not main ---
rc_origin trunkrepo trunk
rc_commit trunkrepo run b.txt branch-work
git -C "$TESTDIR/trunkrepo-seed" checkout -q trunk
rc_commit trunkrepo trunk m.txt trunk-moved
C5="$TESTDIR/case5"
rc_clone trunkrepo "$C5/work" run
rc_run "$C5" <<EOF
rebase_onto_default trunkrepo "$C5/work" run id-5
EOF
TRUNK_TIP=$(git -C "$TESTDIR/trunkrepo.git" rev-parse trunk)
[ "$RC_RC" -eq 0 ] && ok "default branch trunk: exits 0" || fail "default branch trunk: exits 0 ($RC_OUT)"
[ "$(base_field "$C5" trunkrepo .outcome)" = "clean" ] \
  && ok "default branch trunk: outcome clean" \
  || fail "default branch trunk: outcome clean ($(base_field "$C5" trunkrepo .))"
[ "$(base_field "$C5" trunkrepo .baseSha)" = "$TRUNK_TIP" ] \
  && ok "default branch trunk: baseSha is the trunk tip" || fail "default branch trunk: baseSha is the trunk tip"
[ "$(base_field "$C5" trunkrepo .defaultBranch)" = "trunk" ] \
  && ok "default branch trunk: record names trunk as the branch compared" \
  || fail "default branch trunk: record names trunk as the branch compared ($(base_field "$C5" trunkrepo .))"
[ "$(git -C "$C5/work" rev-parse HEAD^)" = "$TRUNK_TIP" ] \
  && ok "default branch trunk: rebased onto trunk" || fail "default branch trunk: rebased onto trunk"

# --- Test 6: the default branch cannot be fetched ---
rc_origin unreachable main
rc_commit unreachable run b.txt branch-work
C6="$TESTDIR/case6"
rc_clone unreachable "$C6/work" run
git -C "$C6/work" remote set-url origin "$TESTDIR/missing.git"
rc_run "$C6" <<EOF
rebase_onto_default unreachable "$C6/work" run id-6
finish_repo_bases
EOF
[ "$RC_RC" -eq 0 ] && ok "fetch fails: exits 0" || fail "fetch fails: exits 0 ($RC_OUT)"
[ "$(base_field "$C6" unreachable .outcome)" = "unavailable" ] \
  && ok "fetch fails: outcome unavailable" || fail "fetch fails: outcome unavailable ($(base_field "$C6" unreachable .))"
[ "$(base_field "$C6" unreachable .baseSha)" = "null" ] \
  && ok "fetch fails: baseSha null" || fail "fetch fails: baseSha null"
[ "$(base_field "$C6" unreachable .defaultBranch)" = "main" ] \
  && ok "fetch fails: record names the branch it tried" \
  || fail "fetch fails: record names the branch it tried ($(base_field "$C6" unreachable .))"
grep -q "could not fetch" "$C6/bases/unreachable.status.md" 2>/dev/null \
  && ok "fetch fails: status fragment says could not fetch" \
  || fail "fetch fails: status fragment says could not fetch"
grep -q "could not fetch" "$C6/in/rebase_status.md" 2>/dev/null \
  && ok "fetch fails: surfaced to the agent" || fail "fetch fails: surfaced to the agent"

# --- Test 7: the rebased branch reaches origin only with a lease ---
# Continues Test 2: origin's run branch still holds the pre-rebase commit.
set +e
git -C "$C2/work" push -q origin HEAD:run >/dev/null 2>&1
PLAIN_RC=$?
set -e
[ "$PLAIN_RC" -ne 0 ] && ok "diverged push: a plain push is rejected" \
  || fail "diverged push: a plain push is rejected"
set +e
git -C "$C2/work" push -q --force-with-lease origin HEAD:run >/dev/null 2>&1
LEASE_RC=$?
set -e
[ "$LEASE_RC" -eq 0 ] && ok "diverged push: --force-with-lease succeeds" \
  || fail "diverged push: --force-with-lease succeeds"
[ "$(git -C "$TESTDIR/clean.git" rev-parse run)" = "$(git -C "$C2/work" rev-parse HEAD)" ] \
  && ok "diverged push: origin's run branch is the rebased HEAD" \
  || fail "diverged push: origin's run branch is the rebased HEAD"

# --- Test 8: no git repo id (single-repo mode) — nothing recorded, agent still told ---
rc_origin noid main
rc_commit noid run b.txt branch-work
C8="$TESTDIR/case8"
rc_clone noid "$C8/work" run
git -C "$C8/work" remote set-url origin "$TESTDIR/missing.git"
rc_run "$C8" <<EOF
rebase_onto_default noid "$C8/work" run ""
finish_repo_bases
EOF
[ "$RC_RC" -eq 0 ] && ok "no repo id: exits 0" || fail "no repo id: exits 0 ($RC_OUT)"
[ ! -e "$C8/bases/noid.json" ] && ok "no repo id: no base record" || fail "no repo id: no base record"
grep -q "could not fetch" "$C8/in/rebase_status.md" 2>/dev/null \
  && ok "no repo id: rebase status still written" || fail "no repo id: rebase status still written"

# --- Test 9: Step 3 wiring, multi-repo — every clone recorded under its own repo id ---
# Runs Step 3 itself, so the functions are proven to be called, not just correct.
rc_origin wired-a main
rc_commit wired-a run b.txt branch-work
git -C "$TESTDIR/wired-a-seed" checkout -q main
rc_commit wired-a main m.txt main-moved
rc_origin wired-b main
C9="$TESTDIR/case9"
mkdir -p "$C9"
jq -n --arg ua "file://$TESTDIR/wired-a.git" --arg pa "$C9/repo/wired-a" \
  --arg ub "file://$TESTDIR/wired-b.git" --arg pb "$C9/repo/wired-b" \
  '{repos: [{id: "id-a", name: "wired-a", url: $ua, local_path: $pa, working_branch: "run"},
            {id: "id-b", name: "wired-b", url: $ub, local_path: $pb}]}' > "$C9/config.json"
{
  printf 'CONFIG_FILE=%q\n' "$C9/config.json"
  echo 'SYSTEM_PROMPT=""'
  echo 'REPO_URL=""'
  echo 'WORKING_BRANCH=""'
  echo 'REPO_SESSIONS=false'
  awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT"
} > "$C9/step3.sh"
rc_run "$C9" < "$C9/step3.sh"
[ "$RC_RC" -eq 0 ] && ok "multi-repo Step 3: exits 0" || fail "multi-repo Step 3: exits 0 ($RC_OUT)"
[ "$(base_field "$C9" wired-a .gitRepoId):$(base_field "$C9" wired-a .outcome)" = "id-a:clean" ] \
  && ok "multi-repo Step 3: branch repo recorded clean under its id" \
  || fail "multi-repo Step 3: branch repo recorded clean under its id ($(base_field "$C9" wired-a .))"
[ "$(base_field "$C9" wired-a .baseSha)" = "$(git -C "$TESTDIR/wired-a.git" rev-parse main)" ] \
  && ok "multi-repo Step 3: branch repo's base is the new main tip" \
  || fail "multi-repo Step 3: branch repo's base is the new main tip"
[ "$(git -C "$C9/repo/wired-a" rev-parse HEAD^)" = "$(git -C "$TESTDIR/wired-a.git" rev-parse main)" ] \
  && ok "multi-repo Step 3: branch repo rebased" || fail "multi-repo Step 3: branch repo rebased"
[ "$(base_field "$C9" wired-b .gitRepoId):$(base_field "$C9" wired-b .outcome)" = "id-b:clean" ] \
  && ok "multi-repo Step 3: branchless repo recorded clean under its id" \
  || fail "multi-repo Step 3: branchless repo recorded clean under its id ($(base_field "$C9" wired-b .))"
[ -e "$C9/recorded" ] && ok "multi-repo Step 3: bases recorded after the clones" \
  || fail "multi-repo Step 3: bases recorded after the clones"

# --- Test 10: Step 3 wiring, single repo — a conflict still reaches the agent ---
rc_origin wired-single main
rc_commit wired-single run f.txt from-branch
git -C "$TESTDIR/wired-single-seed" checkout -q main
rc_commit wired-single main f.txt from-main
C10="$TESTDIR/case10"
mkdir -p "$C10"
echo '{}' > "$C10/config.json"
{
  printf 'CONFIG_FILE=%q\n' "$C10/config.json"
  echo 'SYSTEM_PROMPT=""'
  printf 'REPO_URL=%q\n' "file://$TESTDIR/wired-single.git"
  echo 'WORKING_BRANCH=run'
  echo 'REPO_SESSIONS=false'
  awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT" | sed -e "s#/workspace/repo#$C10/repo#g"
} > "$C10/step3.sh"
rc_run "$C10" < "$C10/step3.sh"
[ "$RC_RC" -eq 0 ] && ok "single-repo Step 3: exits 0" || fail "single-repo Step 3: exits 0 ($RC_OUT)"
grep -q "f.txt" "$C10/in/rebase_status.md" 2>/dev/null \
  && ok "single-repo Step 3: conflict surfaced to the agent" \
  || fail "single-repo Step 3: conflict surfaced to the agent ($RC_OUT)"
[ -e "$C10/recorded" ] && ok "single-repo Step 3: record-base still called" \
  || fail "single-repo Step 3: record-base still called"

# --- Tests 11-14: a warm pod's next node resets the clone the previous node left ---
# step3_single <case dir> <url> <run branch>: runs Step 3 in single-repo mode against <case dir>/repo.
step3_single() {
  [ -f "$1/config.json" ] || { mkdir -p "$1" && echo '{}' > "$1/config.json"; }
  {
    printf 'CONFIG_FILE=%q\n' "$1/config.json"
    echo 'SYSTEM_PROMPT=""'
    printf 'REPO_URL=%q\n' "$2"
    printf 'WORKING_BRANCH=%q\n' "$3"
    echo 'REPO_SESSIONS=false'
    awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT" | sed -e "s#/workspace/repo#$1/repo#g"
  } > "$1/step3.sh"
  rc_run "$1" < "$1/step3.sh"
}

# leave_leftovers <clone>: what a node can leave in a clone, plus a marker that dies with a re-clone.
leave_leftovers() {
  echo untracked > "$1/untracked.txt"
  mkdir -p "$1/newdir" && echo x > "$1/newdir/f"
  echo ignored > "$1/ignored.txt"
  echo local > "$1/local.txt"
  git -C "$1" add local.txt
  git -C "$1" commit -q -m "never pushed"
  echo dirty > "$1/f.txt"
  touch "$1/.git/node1-marker"
}

# reset_state <clone>: one line naming what survived the reset.
reset_state() {
  local f out=""
  for f in untracked.txt newdir ignored.txt local.txt .git/node1-marker; do
    [ -e "$1/$f" ] && out="$out $f=kept" || out="$out $f=gone"
  done
  echo "${out# } f.txt=$(cat "$1/f.txt")"
}

rc_origin warm-single main
rc_commit warm-single main .gitignore ignored.txt
rc_commit warm-single run r.txt run-v1
C11="$TESTDIR/case11"
step3_single "$C11" "file://$TESTDIR/warm-single.git" run
[ "$RC_RC" -eq 0 ] && grep -q '^Cloning ' <<< "$RC_OUT" && ok "warm single repo: the first node clones" \
  || fail "warm single repo: the first node clones ($RC_OUT)"
leave_leftovers "$C11/repo"
rc_commit warm-single run r.txt run-v2
step3_single "$C11" "file://$TESTDIR/warm-single.git" run
[ "$RC_RC" -eq 0 ] && ! grep -q '^Cloning ' <<< "$RC_OUT" && ok "warm single repo: the next node resets instead of cloning" \
  || fail "warm single repo: the next node resets instead of cloning ($RC_OUT)"
[ "$(reset_state "$C11/repo")" = "untracked.txt=gone newdir=gone ignored.txt=kept local.txt=gone .git/node1-marker=gone f.txt=base" ] \
  && ok "warm single repo: untracked files and local work are gone, ignored files survive" \
  || fail "warm single repo: reset state ($(reset_state "$C11/repo"))"
[ "$(git -C "$C11/repo" rev-parse --abbrev-ref HEAD)" = run ] && [ "$(cat "$C11/repo/r.txt")" = run-v2 ] \
  && [ "$(git -C "$C11/repo" rev-parse --abbrev-ref 'run@{upstream}' 2>/dev/null)" = origin/run ] \
  && ok "warm single repo: on the run branch at origin's tip, tracking it as a clone would" \
  || fail "warm single repo: branch $(git -C "$C11/repo" rev-parse --abbrev-ref HEAD), r.txt $(cat "$C11/repo/r.txt")"
[ -e "$C11/recorded" ] && ok "warm single repo: the base is still recorded" || fail "warm single repo: the base is still recorded"

rc_origin warm-a main
rc_commit warm-a main .gitignore ignored.txt
rc_commit warm-a run r.txt run-v1
rc_origin warm-b main
rc_commit warm-b main .gitignore ignored.txt
C12="$TESTDIR/case12"
mkdir -p "$C12"
jq -n --arg ua "file://$TESTDIR/warm-a.git" --arg pa "$C12/repo/warm-a" \
  --arg ub "file://$TESTDIR/warm-b.git" --arg pb "$C12/repo/warm-b" \
  '{repos: [{id: "id-a", name: "warm-a", url: $ua, local_path: $pa, working_branch: "run"},
            {id: "id-b", name: "warm-b", url: $ub, local_path: $pb}]}' > "$C12/config.json"
step3_single "$C12" "" ""
[ "$RC_RC" -eq 0 ] && [ -d "$C12/repo/warm-a/.git" ] && [ -d "$C12/repo/warm-b/.git" ] \
  && ok "warm multi-repo: the first node clones both" || fail "warm multi-repo: the first node clones both ($RC_OUT)"
leave_leftovers "$C12/repo/warm-a"
leave_leftovers "$C12/repo/warm-b"
rc_commit warm-b main f.txt main-v2
step3_single "$C12" "" ""
[ "$RC_RC" -eq 0 ] && ! grep -q '^Cloning ' <<< "$RC_OUT" && ok "warm multi-repo: the next node resets every clone" \
  || fail "warm multi-repo: the next node resets every clone ($RC_OUT)"
[ "$(reset_state "$C12/repo/warm-a")" = "untracked.txt=gone newdir=gone ignored.txt=kept local.txt=gone .git/node1-marker=gone f.txt=base" ] \
  && [ "$(git -C "$C12/repo/warm-a" rev-parse --abbrev-ref HEAD)" = run ] \
  && ok "warm multi-repo: the branch repo is back on origin's run branch, ignored files kept" \
  || fail "warm multi-repo: warm-a ($(reset_state "$C12/repo/warm-a"))"
[ "$(reset_state "$C12/repo/warm-b")" = "untracked.txt=gone newdir=gone ignored.txt=kept local.txt=gone .git/node1-marker=gone f.txt=main-v2" ] \
  && [ "$(git -C "$C12/repo/warm-b" rev-parse --abbrev-ref HEAD)" = main ] \
  && ok "warm multi-repo: the branchless repo is on origin's new default tip, ignored files kept" \
  || fail "warm multi-repo: warm-b ($(reset_state "$C12/repo/warm-b"))"

# A run branch the previous node never pushed starts again from the default branch, untracked.
rc_origin warm-fresh main
C13="$TESTDIR/case13"
step3_single "$C13" "file://$TESTDIR/warm-fresh.git" fresh
leave_leftovers "$C13/repo"
step3_single "$C13" "file://$TESTDIR/warm-fresh.git" fresh
[ "$RC_RC" -eq 0 ] && [ "$(git -C "$C13/repo" rev-parse --abbrev-ref HEAD)" = fresh ] \
  && [ "$(git -C "$C13/repo" rev-parse HEAD)" = "$(git -C "$TESTDIR/warm-fresh.git" rev-parse main)" ] \
  && ! git -C "$C13/repo" rev-parse --abbrev-ref 'fresh@{upstream}' > /dev/null 2>&1 \
  && ok "warm, unpushed run branch: back at the default tip with no upstream, as a clone leaves it" \
  || fail "warm, unpushed run branch: $(git -C "$C13/repo" rev-parse --abbrev-ref HEAD) ($RC_OUT)"

# The origin is the trusted URL, never the clone's: a clone of another origin is reset onto it.
rc_origin warm-other main
rc_commit warm-other main other.txt other
step3_single "$C13" "file://$TESTDIR/warm-other.git" ""
[ "$RC_RC" -eq 0 ] && [ "$(git -C "$C13/repo" remote get-url origin)" = "file://$TESTDIR/warm-other.git" ] \
  && [ "$(git -C "$C13/repo" rev-parse HEAD)" = "$(git -C "$TESTDIR/warm-other.git" rev-parse main)" ] \
  && [ "$(cat "$C13/repo/other.txt")" = other ] \
  && ok "warm repo of another origin: reset onto the trusted origin's tip" || fail "warm repo of another origin ($RC_OUT)"

# --- Test 15: reset_clone sanitises a planted .git itself, when no clean-up ran before it ---
MARK15="$TESTDIR/ran15"
printf '#!/bin/bash\ntouch "%s"\n' "$MARK15" > "$TESTDIR/evil15"
chmod +x "$TESTDIR/evil15"
rc_origin warm-planted main
rc_commit warm-planted main .gitignore ignored.txt
C15="$TESTDIR/case15"
step3_single "$C15" "file://$TESTDIR/warm-planted.git" ""
git -C "$C15/repo" config remote.origin.url "file://$TESTDIR/elsewhere.git"
printf '[core]\n\tfsmonitor = %s\n\thooksPath = %s\n' "$TESTDIR/evil15" "$TESTDIR/hooks15" >> "$C15/repo/.git/config"
mkdir -p "$TESTDIR/hooks15" "$C15/repo/sub"
cp "$TESTDIR/evil15" "$TESTDIR/hooks15/post-checkout"
cp "$TESTDIR/evil15" "$C15/repo/.git/hooks/post-checkout"
printf '*\n' > "$C15/repo/.git/info/exclude"
echo hidden > "$C15/repo/hidden.txt"
printf '*\n' > "$C15/repo/sub/.gitignore"
echo planted > "$C15/repo/sub/conftest.py"
echo ignored > "$C15/repo/ignored.txt"
touch "$C15/repo/.git/node1-marker"
rc_commit warm-planted main f.txt moved
step3_single "$C15" "file://$TESTDIR/warm-planted.git" ""
[ "$RC_RC" -eq 0 ] && [ ! -e "$MARK15" ] && ! grep -q '^Cloning ' <<< "$RC_OUT" \
  && ok "planted .git: reset_clone never runs the fsmonitor, hooksPath or post-checkout hook" \
  || fail "planted .git: reset_clone ran a planted script or re-cloned ($RC_OUT)"
[ "$(git -C "$C15/repo" config --get remote.origin.url)" = "file://$TESTDIR/warm-planted.git" ] \
  && [ -z "$(git -C "$C15/repo" config --get core.fsmonitor)" ] && [ -z "$(git -C "$C15/repo" config --get core.hooksPath)" ] \
  && [ -z "$(ls -A "$C15/repo/.git/hooks")" ] && [ ! -s "$C15/repo/.git/info/exclude" ] \
  && ok "planted .git: the config holds the trusted URL and no planted key; hooks and info/exclude are empty" \
  || fail "planted .git config: $(cat "$C15/repo/.git/config")"
[ ! -e "$C15/repo/hidden.txt" ] && [ ! -e "$C15/repo/sub" ] && [ -f "$C15/repo/ignored.txt" ] \
  && [ "$(cat "$C15/repo/f.txt")" = moved ] && [ ! -e "$C15/repo/.git/node1-marker" ] \
  && ok "planted .git: files hidden by info/exclude or a planted .gitignore are cleaned; ignored files kept, the old .git not" \
  || fail "planted .git: working tree ($(ls -A "$C15/repo" | tr '\n' ' '))"

# --- Tests 16-18: a forged .git cannot make the next node's checkout differ from origin ---
# forged_reset <case> <plant>: clones warm-forged, lets <plant> forge its .git, then resets it.
rc_origin warm-forged main
rc_commit warm-forged main shown.txt origin-content
forged_reset() {
  local c="$TESTDIR/$1"
  step3_single "$c" "file://$TESTDIR/warm-forged.git" ""
  "$2" "$c/repo"
  step3_single "$c" "file://$TESTDIR/warm-forged.git" ""
}

# The index says the modified files are unchanged or not in the worktree, so a reset on this .git
# would keep the edits.
forge_index() {
  echo node-edit > "$1/shown.txt"
  echo node-edit > "$1/f.txt"
  git -C "$1" update-index --assume-unchanged f.txt
  git -C "$1" update-index --skip-worktree shown.txt
}
forged_reset case16 forge_index
[ "$RC_RC" -eq 0 ] && [ "$(cat "$TESTDIR/case16/repo/shown.txt")" = origin-content ] && [ "$(cat "$TESTDIR/case16/repo/f.txt")" = base ] \
  && ok "assume-unchanged and skip-worktree index entries do not keep a node's edits of tracked files" \
  || fail "forged index: shown.txt '$(cat "$TESTDIR/case16/repo/shown.txt")', f.txt '$(cat "$TESTDIR/case16/repo/f.txt")' ($RC_OUT)"

# A replace ref swaps origin's commit for one whose tree carries other content.
forge_replace() {
  local tree commit
  echo replaced > "$1/shown.txt"
  git -C "$1" add shown.txt
  tree=$(git -C "$1" write-tree)
  commit=$(git -C "$1" commit-tree "$tree" -m forged)
  git -C "$1" replace "$(git -C "$1" rev-parse origin/main)" "$commit"
  git -C "$1" checkout -q -- shown.txt 2>/dev/null || true
}
forged_reset case17 forge_replace
[ "$RC_RC" -eq 0 ] && [ "$(cat "$TESTDIR/case17/repo/shown.txt")" = origin-content ] \
  && ok "a refs/replace object is not shown" \
  || fail "replace ref: shown.txt is '$(cat "$TESTDIR/case17/repo/shown.txt")' ($RC_OUT)"

# A loose object holding other content under the id of origin's blob: git does not re-hash on read.
forge_loose_object() {
  local blob evil pack
  blob=$(git -C "$1" rev-parse HEAD:shown.txt)
  for pack in "$1"/.git/objects/pack/*.pack; do
    [ -e "$pack" ] || continue
    mv "$pack" "$pack.moved"
    git -C "$1" unpack-objects -q < "$pack.moved"
    rm -f "$pack.moved" "${pack%.pack}.idx"
  done
  evil=$(printf 'tampered\n' | git -C "$1" hash-object -w --stdin)
  chmod u+w "$1/.git/objects/${blob:0:2}/${blob:2}"
  cp "$1/.git/objects/${evil:0:2}/${evil:2}" "$1/.git/objects/${blob:0:2}/${blob:2}"
  rm -f "$1/shown.txt"
}
forged_reset case18 forge_loose_object
[ "$RC_RC" -eq 0 ] && [ "$(cat "$TESTDIR/case18/repo/shown.txt")" = origin-content ] \
  && ok "a tampered loose object is not used" \
  || fail "tampered loose object: shown.txt is '$(cat "$TESTDIR/case18/repo/shown.txt")' ($RC_OUT)"

# --- Tests 19-21: what a node leaves in the working tree cannot shape the next node's checkout ---
mkdir -p "$TESTDIR/warm-forged-seed/src"
rc_commit warm-forged main src/a.txt tracked-in-src
MARK21="$TESTDIR/ran21"
printf '#!/bin/bash\ntouch "%s"\n' "$MARK21" > "$TESTDIR/evil21"
chmod +x "$TESTDIR/evil21"

# An untracked nested repository: clean -fd steps over a directory that holds a .git.
plant_nested_repo() {
  git init -q "$1/tool"
  echo planted > "$1/tool/conftest.py"
}
forged_reset case19 plant_nested_repo
[ "$RC_RC" -eq 0 ] && [ ! -e "$TESTDIR/case19/repo/tool" ] \
  && ok "an untracked nested repository holding a file is gone after the reset" \
  || fail "nested repo: $(ls -A "$TESTDIR/case19/repo/tool" 2>/dev/null | tr '\n' ' ') ($RC_OUT)"

# An untracked .gitattributes would make the checkout write every tracked file through it.
plant_gitattributes() {
  printf '* text eol=crlf\n' > "$1/.gitattributes"
}
forged_reset case20 plant_gitattributes
DIFFER=""
while IFS= read -r f; do
  cmp -s <(git -C "$TESTDIR/warm-forged.git" cat-file blob "main:$f") "$TESTDIR/case20/repo/$f" || DIFFER="$DIFFER $f"
done < <(git -C "$TESTDIR/warm-forged.git" ls-tree -r --name-only main)
[ "$RC_RC" -eq 0 ] && [ -z "$DIFFER" ] && [ ! -e "$TESTDIR/case20/repo/.gitattributes" ] \
  && ok "an untracked .gitattributes: every file the reset writes is byte-identical to origin's blob" \
  || fail "gitattributes: differ from origin:$DIFFER ($RC_OUT)"

# A .git planted inside a tracked directory: git run there would read its config.
plant_inner_git() {
  git init -q "$1/src"
  git -C "$1/src" config core.fsmonitor "$TESTDIR/evil21"
}
forged_reset case21 plant_inner_git
rm -f "$MARK21"
git -C "$TESTDIR/case21/repo/src" status > /dev/null 2>&1 || true
[ "$RC_RC" -eq 0 ] && [ ! -e "$TESTDIR/case21/repo/src/.git" ] && [ ! -e "$MARK21" ] \
  && [ "$(cat "$TESTDIR/case21/repo/src/a.txt")" = tracked-in-src ] \
  && ok "a .git planted in a tracked directory is gone, and git run there runs nothing planted" \
  || fail "inner .git: $(ls -A "$TESTDIR/case21/repo/src" | tr '\n' ' ') marker=$([ -e "$MARK21" ] && echo ran || echo never) ($RC_OUT)"

# --- Test 22: a submodule path is left as a fresh non-recursive clone leaves it: empty ---
# git never looks inside a gitlink's directory, so clean -ffd and ls-files --others miss what is there.
rc_origin warm-gitlink main
git -C "$TESTDIR/warm-gitlink-seed" update-index --add --cacheinfo "160000,$(git -C "$TESTDIR/warm-gitlink-seed" rev-parse HEAD),sub"
git -C "$TESTDIR/warm-gitlink-seed" commit -q -m "add gitlink"
git -C "$TESTDIR/warm-gitlink-seed" push -q origin main
plant_in_gitlink() {
  mkdir -p "$1/sub/.git"
  echo planted > "$1/sub/conftest.py"
}
C22="$TESTDIR/case22"
step3_single "$C22" "file://$TESTDIR/warm-gitlink.git" ""
[ -d "$C22/repo/sub" ] && [ -z "$(ls -A "$C22/repo/sub")" ] && ok "gitlink: a fresh clone leaves the submodule path an empty directory" \
  || fail "gitlink: fresh clone's sub ($(ls -A "$C22/repo/sub" 2>&1))"
plant_in_gitlink "$C22/repo"
step3_single "$C22" "file://$TESTDIR/warm-gitlink.git" ""
[ "$RC_RC" -eq 0 ] && [ -d "$C22/repo/sub" ] && [ ! -L "$C22/repo/sub" ] && [ -z "$(ls -A "$C22/repo/sub")" ] \
  && ok "gitlink: files a node planted in a submodule path are gone; the path is an empty directory" \
  || fail "gitlink: sub holds '$(ls -A "$C22/repo/sub" 2>&1 | tr '\n' ' ')' ($RC_OUT)"
mkdir -p "$TESTDIR/outside22"
echo keep > "$TESTDIR/outside22/f"
rm -rf "$C22/repo/sub"
ln -s "$TESTDIR/outside22" "$C22/repo/sub"
step3_single "$C22" "file://$TESTDIR/warm-gitlink.git" ""
[ "$RC_RC" -eq 0 ] && [ -d "$C22/repo/sub" ] && [ ! -L "$C22/repo/sub" ] && [ -z "$(ls -A "$C22/repo/sub")" ] \
  && [ "$(cat "$TESTDIR/outside22/f")" = keep ] \
  && ok "gitlink: a submodule path a node made a symlink is an empty directory again, the target untouched" \
  || fail "gitlink symlink: sub is $(ls -ld "$C22/repo/sub" 2>&1) ($RC_OUT)"

# A submodule path whose name holds a space and a newline is emptied all the same, by the reset.
rc_origin warm-oddlink main
ODD=$'odd dir/sub\nmod'
printf '160000 %s 0\t%s\0' "$(git -C "$TESTDIR/warm-oddlink-seed" rev-parse HEAD)" "$ODD" \
  | git -C "$TESTDIR/warm-oddlink-seed" update-index -z --index-info
git -C "$TESTDIR/warm-oddlink-seed" commit -q -m "add an oddly named gitlink"
git -C "$TESTDIR/warm-oddlink-seed" push -q origin main
C22B="$TESTDIR/case22b"
step3_single "$C22B" "file://$TESTDIR/warm-oddlink.git" ""
mkdir -p "$C22B/repo/$ODD/.git"
echo planted > "$C22B/repo/$ODD/conftest.py"
step3_single "$C22B" "file://$TESTDIR/warm-oddlink.git" ""
[ "$RC_RC" -eq 0 ] && ! grep -q '^Cloning ' <<< "$RC_OUT" && [ -d "$C22B/repo/$ODD" ] && [ ! -L "$C22B/repo/$ODD" ] \
  && [ -z "$(ls -A "$C22B/repo/$ODD")" ] \
  && ok "gitlink: a submodule path with a space and a newline in its name is emptied by the reset" \
  || fail "odd gitlink path: holds '$(ls -A "$C22B/repo/$ODD" 2>&1 | tr '\n' ' ')' ($RC_OUT)"

# racing_git <bin dir> <git subcommand> <shell command>: a git that runs the real one, then, once,
# after <subcommand> in a clone, runs <shell command> with the clone's path as $1: a writer racing the reset.
REAL_GIT=$(command -v git)
racing_git() {
  mkdir -p "$1"
  cat > "$1/git" <<RACER
#!/bin/bash
"$REAL_GIT" "\$@" || exit
dir=""
prev=""
for a in "\$@"; do
  [ "\$prev" != -C ] || dir="\$a"
  if [ "\$a" = "$2" ] && [ -n "\$dir" ] && [ ! -e "$1/raced" ]; then
    : > "$1/raced"
    bash -c '$3' _ "\$dir"
  fi
  prev="\$a"
done
RACER
  chmod +x "$1/git"
}

# A submodule path below a directory made a symlink: nothing is removed through the link, whether a
# node left the link or it appears once the checkout is done.
rc_origin warm-deeplink main
printf '160000 %s 0\t%s\0' "$(git -C "$TESTDIR/warm-deeplink-seed" rev-parse HEAD)" deep/sub \
  | git -C "$TESTDIR/warm-deeplink-seed" update-index -z --index-info
git -C "$TESTDIR/warm-deeplink-seed" commit -q -m "add a nested gitlink"
git -C "$TESTDIR/warm-deeplink-seed" push -q origin main
C22C="$TESTDIR/case22c"
step3_single "$C22C" "file://$TESTDIR/warm-deeplink.git" ""
for WHEN in node-left after-checkout; do
  OUT22C="$TESTDIR/outside22c-$WHEN"
  mkdir -p "$OUT22C/sub"
  echo keep > "$OUT22C/sub/f"
  if [ "$WHEN" = node-left ]; then
    rm -rf "$C22C/repo/deep"
    ln -s "$OUT22C" "$C22C/repo/deep"
    step3_single "$C22C" "file://$TESTDIR/warm-deeplink.git" ""
  else
    racing_git "$TESTDIR/racer22c" reset "rm -rf \"\$1/deep\" && ln -s $OUT22C \"\$1/deep\""
    PATH="$TESTDIR/racer22c:$PATH" step3_single "$C22C" "file://$TESTDIR/warm-deeplink.git" ""
  fi
  [ "$RC_RC" -eq 0 ] && [ -d "$C22C/repo/deep" ] && [ ! -L "$C22C/repo/deep" ] && [ -d "$C22C/repo/deep/sub" ] \
    && [ -z "$(ls -A "$C22C/repo/deep/sub")" ] && [ "$(cat "$OUT22C/sub/f" 2> /dev/null)" = keep ] \
    && { [ "$WHEN" = node-left ] || { [ -e "$TESTDIR/racer22c/raced" ] && grep -q '^Cloning ' <<< "$RC_OUT"; }; } \
    && ok "gitlink: below a parent made a symlink ($WHEN), the path is an empty directory again, the link's target untouched" \
    || fail "gitlink under a symlinked parent ($WHEN): deep is $(ls -ld "$C22C/repo/deep" 2>&1), target $(ls -R "$OUT22C" 2>&1 | tr '\n' ' ') ($RC_OUT)"
done

# --- Test 23: an untracked file the reset's clean left fails its guard, and the clone is made afresh ---
# What a node leaves cannot get past clean -ffd on its own: clean removes it or fails. A file written
# right after the clean stands in for a writer racing the reset.
rc_origin warm-guard main
rc_commit warm-guard main .gitignore ignored.txt
C23="$TESTDIR/case23"
step3_single "$C23" "file://$TESTDIR/warm-guard.git" ""
echo ignored > "$C23/repo/ignored.txt"
racing_git "$TESTDIR/racer23" clean 'echo late > "$1/late.txt"'
PATH="$TESTDIR/racer23:$PATH" step3_single "$C23" "file://$TESTDIR/warm-guard.git" ""
[ "$RC_RC" -eq 0 ] && [ -e "$TESTDIR/racer23/raced" ] && grep -q '^Cloning ' <<< "$RC_OUT" && [ ! -e "$C23/repo/late.txt" ] \
  && [ ! -e "$C23/repo/ignored.txt" ] && [ "$(git -C "$C23/repo" rev-parse HEAD)" = "$(git -C "$TESTDIR/warm-guard.git" rev-parse main)" ] \
  && ok "an untracked file left after the reset's clean fails its ls-files guard, and the clone is made afresh" \
  || fail "ls-files guard: raced=$([ -e "$TESTDIR/racer23/raced" ] && echo yes || echo no), late.txt=$([ -e "$C23/repo/late.txt" ] && echo kept || echo gone) ($RC_OUT)"

# --- Test 24: a global core.hooksPath, as an agent image may set, runs no hook in reset_clone ---
MARK24="$TESTDIR/ran24"
mkdir -p "$TESTDIR/hooks24"
for h in pre-commit post-commit post-checkout post-merge post-rewrite reference-transaction post-index-change pre-auto-gc; do
  printf '#!/bin/bash\necho %s >> "%s"\n' "$h" "$MARK24" > "$TESTDIR/hooks24/$h"
  chmod +x "$TESTDIR/hooks24/$h"
done
rc_origin warm-global-hooks main
C24="$TESTDIR/case24"
step3_single "$C24" "file://$TESTDIR/warm-global-hooks.git" ""
leave_leftovers "$C24/repo"
rc_commit warm-global-hooks main f.txt moved
git config --global core.hooksPath "$TESTDIR/hooks24"
step3_single "$C24" "file://$TESTDIR/warm-global-hooks.git" ""
git config --global --unset core.hooksPath
[ "$RC_RC" -eq 0 ] && ! grep -q '^Cloning ' <<< "$RC_OUT" && [ "$(cat "$C24/repo/f.txt")" = moved ] \
  && ok "a global core.hooksPath: the reset still brings the clone to origin" || fail "global hooksPath reset ($RC_OUT)"
[ ! -e "$MARK24" ] && ok "a global core.hooksPath: reset_clone's git runs none of its hooks" \
  || fail "reset_clone ran global hooks: $(tr '\n' ' ' < "$MARK24")"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
