#!/bin/bash
# Tests for git-hooks/pre-commit, which stops an agent commit from adding a CLAUDE.md to a repo whose
# rules live only in AGENTS.md, and for the driver's failure safety net committing through it. Real git
# repos; git runs the hook as it does in the pod, through a global core.hooksPath.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

CC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
HOOKS="$CC_DIR/git-hooks"
ENTRYPOINT="$CC_DIR/../agent-base/entrypoint.sh"

# A throwaway HOME whose global config names the hooks directory, as the image's ~/.gitconfig does. It
# keeps the developer's own git config (hooks, signing) out, and a warm pod's agent config too.
export HOME="$TESTDIR/home"
export XDG_CONFIG_HOME="$HOME/.config"
export GIT_CONFIG_NOSYSTEM=1
unset GIT_CONFIG_GLOBAL GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE CHORUSKUBE_SAFETY_COMMIT \
  GIT_LITERAL_PATHSPECS GIT_GLOB_PATHSPECS GIT_NOGLOB_PATHSPECS GIT_ICASE_PATHSPECS
mkdir -p "$HOME"
cd "$TESTDIR"
git config --global user.email "agent@choruskube.local"
git config --global user.name "ChorusKube Agent"
git config --global commit.gpgsign false
git config --global init.defaultBranch main
git config --global advice.detachedHead false
git config --global core.hooksPath "$HOOKS"

[ -x "$HOOKS/pre-commit" ] && ok "the hook is executable in the tree" || fail "git-hooks/pre-commit is not executable"
[ "$(ls -A "$HOOKS")" = pre-commit ] && ok "the hooks directory holds only pre-commit" \
  || fail "the hooks directory holds more than pre-commit: $(ls -A "$HOOKS" | tr '\n' ' ')"

# write <dir> <path>=<content>...: writes each file, making its directories.
write() {
  local dir="$1" kv
  shift
  for kv in "$@"; do
    mkdir -p "$(dirname "$dir/${kv%%=*}")"
    printf '%s\n' "${kv#*=}" > "$dir/${kv%%=*}"
  done
}

# seed <dir> <path>=<content>...: a repo whose one commit holds those files, made with no hook.
seed() {
  local dir="$1"
  shift
  git init -q "$dir"
  write "$dir" "$@"
  git -C "$dir" add -A
  git -C "$dir" -c core.hooksPath=/dev/null commit -q -m seed
}

# commit_in <dir> [VAR=value...]: stages everything and commits it the way an agent does. Sets RC, ERR
# (the commit's stderr) and BEFORE/AFTER (HEAD around it).
commit_in() {
  local dir="$1"
  shift
  git -C "$dir" add -A
  commit_staged "$dir" "$@"
}

# commit_staged <dir> [VAR=value...]: commit_in without the add.
commit_staged() {
  local dir="$1"
  shift
  BEFORE=$(git -C "$dir" rev-parse -q --verify HEAD || true)
  set +e
  ERR=$(env "$@" git -C "$dir" commit -q -m change 2>&1 >/dev/null)
  RC=$?
  set -e
  AFTER=$(git -C "$dir" rev-parse -q --verify HEAD || true)
}

refused() { [ "$RC" -ne 0 ] && [ "$BEFORE" = "$AFTER" ]; }
committed() { [ "$RC" -eq 0 ] && [ -n "$AFTER" ] && [ "$BEFORE" != "$AFTER" ]; }
in_head() { git -C "$1" cat-file -e "HEAD:$2" 2>/dev/null; }

# expect_refused <label> <dir> <file>: the last commit was refused, and its message names <file>.
expect_refused() {
  if refused && grep -q -F "refusing to add" <<< "$ERR" && grep -q -F "$3" <<< "$ERR"; then
    ok "$1"
  else
    fail "$1 (rc=$RC, $BEFORE -> $AFTER: $ERR)"
  fi
}

# expect_committed <label>: the last commit went through.
expect_committed() {
  if committed; then ok "$1"; else fail "$1 (rc=$RC, $BEFORE -> $AFTER: $ERR)"; fi
}

AGENTS_ONLY=(AGENTS.md="# rules" README.md=readme notes.md=notes)

# --- An AGENTS.md-only repo: a commit that adds a shadow file is refused ---
R="$TESTDIR/root"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" CLAUDE.md=shadow
commit_in "$R"
expect_refused "a root CLAUDE.md is refused" "$R" CLAUDE.md
[ "$(printf '%s\n' "$ERR" | wc -l | tr -d ' ')" = 2 ] \
  && grep -q -F "Claude Code stops reading" <<< "$ERR" && grep -q -F "put the content in AGENTS.md (or a nested AGENTS.md)" <<< "$ERR" \
  && ok "the refusal says why and where the content goes, in two lines" || fail "refusal message: $ERR"

R="$TESTDIR/nested"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" src/app/CLAUDE.md=shadow
commit_in "$R"
expect_refused "a nested CLAUDE.md is refused" "$R" src/app/CLAUDE.md

R="$TESTDIR/dot-claude"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" .claude/CLAUDE.md=shadow
commit_in "$R"
expect_refused "a .claude/CLAUDE.md is refused" "$R" .claude/CLAUDE.md

R="$TESTDIR/local"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" CLAUDE.local.md=shadow
commit_in "$R"
expect_refused "a CLAUDE.local.md is refused" "$R" CLAUDE.local.md

R="$TESTDIR/rename"
seed "$R" "${AGENTS_ONLY[@]}"
git -C "$R" mv notes.md CLAUDE.md
commit_staged "$R"
expect_refused "a rename to CLAUDE.md is refused" "$R" CLAUDE.md

R="$TESTDIR/beside-work"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" CLAUDE.md=shadow docs/CLAUDE.local.md=shadow src/feature.txt=work README.md=edited
commit_in "$R"
refused && grep -q -F "CLAUDE.md, docs/CLAUDE.local.md" <<< "$ERR" \
  && ok "beside other work: the whole commit is refused, every shadow file named" || fail "beside other work (rc=$RC: $ERR)"

R="$TESTDIR/unborn"
git init -q "$R"
write "$R" AGENTS.md="# rules" CLAUDE.md=shadow
commit_in "$R"
[ "$RC" -ne 0 ] && [ -z "$AFTER" ] && ok "a first commit that adds AGENTS.md and CLAUDE.md together is refused" \
  || fail "unborn HEAD (rc=$RC: $ERR)"

R="$TESTDIR/literal-env"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" docs/CLAUDE.md=shadow
commit_in "$R" GIT_LITERAL_PATHSPECS=1
expect_refused "an inherited GIT_LITERAL_PATHSPECS does not turn the check off" "$R" docs/CLAUDE.md

R="$TESTDIR/worktree-main"
seed "$R" "${AGENTS_ONLY[@]}"
git -C "$R" worktree add -q "$TESTDIR/worktree-task" -b task HEAD
write "$TESTDIR/worktree-task" CLAUDE.md=shadow
commit_in "$TESTDIR/worktree-task"
expect_refused "in a linked worktree, as a story run's Task builds, it is refused too" "$TESTDIR/worktree-task" CLAUDE.md

# --- Allowed: ordinary work, modifications and deletions, and any repo that is not AGENTS.md-only ---
R="$TESTDIR/ordinary"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" AGENTS.md="# more rules" src/AGENTS.md="# nested rules" src/CLAUDE.md.bak=x docs/MYCLAUDE.md=x
commit_in "$R"
expect_committed "an AGENTS.md-only repo: other files, AGENTS.md edits and look-alike names commit"

R="$TESTDIR/tracks"
seed "$R" AGENTS.md="# rules" CLAUDE.md=rules
write "$R" CLAUDE.md="edited rules"
commit_in "$R"
expect_committed "a tracked CLAUDE.md may be modified"
git -C "$R" rm -q CLAUDE.md
commit_staged "$R"
expect_committed "a tracked CLAUDE.md may be deleted"
! in_head "$R" CLAUDE.md && ok "the deletion is what was committed" || fail "CLAUDE.md still in HEAD"

R="$TESTDIR/tracks-nested"
seed "$R" AGENTS.md="# rules" docs/CLAUDE.md=rules
write "$R" CLAUDE.md=more src/CLAUDE.local.md=more
commit_in "$R"
expect_committed "a repo that already tracks a CLAUDE.md may add more"

R="$TESTDIR/moves-tracked"
seed "$R" AGENTS.md="# rules" docs/CLAUDE.md=rules
git -C "$R" mv docs/CLAUDE.md CLAUDE.md
commit_staged "$R"
expect_committed "moving the CLAUDE.md a repo tracks is allowed: it was not AGENTS.md-only"

R="$TESTDIR/no-agents"
seed "$R" README.md=readme
write "$R" CLAUDE.md=rules .claude/CLAUDE.md=rules
commit_in "$R"
expect_committed "a repo without AGENTS.md may add CLAUDE.md"

R="$TESTDIR/nested-agents-only"
seed "$R" README.md=readme docs/AGENTS.md="# rules"
write "$R" CLAUDE.md=rules
commit_in "$R"
expect_committed "a repo whose only AGENTS.md is nested may add CLAUDE.md: it has no root AGENTS.md"

R="$TESTDIR/switch"
seed "$R" "${AGENTS_ONLY[@]}"
git -C "$R" mv AGENTS.md CLAUDE.md
commit_staged "$R"
expect_committed "a commit that moves the rules from AGENTS.md to CLAUDE.md is allowed"

R="$TESTDIR/merge"
seed "$R" "${AGENTS_ONLY[@]}"
git -C "$R" checkout -q -b upstream
write "$R" CLAUDE.md=rules README.md=upstream
git -C "$R" add -A
git -C "$R" -c core.hooksPath=/dev/null commit -q -m "upstream switches to CLAUDE.md"
git -C "$R" checkout -q main
write "$R" README.md=ours
git -C "$R" add -A
git -C "$R" commit -q -m ours
git -C "$R" merge -q --no-edit upstream > /dev/null 2>&1 || true
write "$R" README.md=resolved
git -C "$R" add -A
BEFORE=$(git -C "$R" rev-parse HEAD)
set +e
ERR=$(git -C "$R" commit -q --no-edit 2>&1 >/dev/null)
RC=$?
set -e
AFTER=$(git -C "$R" rev-parse HEAD)
committed && [ "$(git -C "$R" rev-list --parents -n 1 HEAD | wc -w | tr -d ' ')" = 3 ] \
  && ok "concluding a conflicted merge of a branch that tracks CLAUDE.md is allowed, as a clean merge is" \
  || fail "conflicted merge (rc=$RC: $ERR)"

# --- Safety-net mode: the shadow file is unstaged with a warning, the rest is committed ---
R="$TESTDIR/safety"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" CLAUDE.md=shadow .claude/CLAUDE.md=shadow src/work.txt=work
commit_in "$R" CHORUSKUBE_SAFETY_COMMIT=1
committed && in_head "$R" src/work.txt && ! in_head "$R" CLAUDE.md && ! in_head "$R" .claude/CLAUDE.md \
  && ok "safety mode: the commit keeps the work and leaves both shadow files out" || fail "safety mode (rc=$RC: $ERR)"
[ -f "$R/CLAUDE.md" ] && [ "$(git -C "$R" status --porcelain -- CLAUDE.md)" = "?? CLAUDE.md" ] \
  && ok "safety mode: the shadow file stays in the working tree, untracked" || fail "safety mode working tree"
grep -q -F "left .claude/CLAUDE.md, CLAUDE.md out of this commit" <<< "$ERR" \
  && ok "safety mode: it warns, naming what it left out" || fail "safety mode warning: $ERR"

R="$TESTDIR/safety-only"
seed "$R" "${AGENTS_ONLY[@]}"
write "$R" CLAUDE.md=shadow
commit_in "$R" CHORUSKUBE_SAFETY_COMMIT=1
refused && [ -z "$(git -C "$R" diff --cached --name-only)" ] \
  && ok "safety mode, nothing else staged: no commit, not an empty one, and the file unstaged" \
  || fail "safety mode alone (rc=$RC, $BEFORE -> $AFTER: $ERR)"

R="$TESTDIR/safety-tracks"
seed "$R" README.md=readme
write "$R" CLAUDE.md=rules
commit_in "$R" CHORUSKUBE_SAFETY_COMMIT=1
committed && in_head "$R" CLAUDE.md && [ -z "$ERR" ] \
  && ok "safety mode outside an AGENTS.md-only repo commits CLAUDE.md like anything else" || fail "safety mode, no AGENTS.md ($ERR)"

# --- The driver's failure safety net, run for real ---
# Same extract-the-fragment harness as agent-base/test/test-config-parsing.sh's safety-net tests.
SN_BRANCH="choruskube-run-test"

# sn_repo <name> <path>=<content>...: an origin and a clone on the run branch, seeded with the files.
sn_repo() {
  local name="$1" work="$TESTDIR/$1"
  shift
  git init -q --bare "$TESTDIR/$name.git"
  seed "$work" "$@"
  git -C "$work" remote add origin "$TESTDIR/$name.git"
  git -C "$work" push -q -u origin main
  git -C "$work" checkout -q -b "$SN_BRANCH"
  git -C "$work" push -q -u origin "$SN_BRANCH"
}

# sn_run <name>: runs the safety net over that one clone; sets SN_OUT (stdout and stderr) and SN_RC.
sn_run() {
  local repos
  repos=$(jq -nc --arg p "$TESTDIR/$1" --arg n "$1" --arg br "$SN_BRANCH" '[{name:$n,local_path:$p,working_branch:$br}]')
  {
    echo 'set -euo pipefail'
    echo 'RUN_ID=run-1'
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RESULT_STATUS=failed'
    echo 'ERROR_MESSAGE="the agent ran out of turns"'
    echo 'RESULT=""'
    printf 'REPOS_JSON=%q\n' "$repos"
    echo 'REPO_URL=""'
    echo 'WORKING_BRANCH=""'
    awk '/^# --- Failure safety net/{f=1} /^# --- Quota park:/{f=0} f' "$ENTRYPOINT"
  } > "$TESTDIR/$1-net.sh"
  set +e
  SN_OUT=$(bash "$TESTDIR/$1-net.sh" 2>&1)
  SN_RC=$?
  set -e
}

sn_repo net "${AGENTS_ONLY[@]}"
write "$TESTDIR/net" CLAUDE.md=shadow src/feature.txt=work
SN_HEAD=$(git -C "$TESTDIR/net" rev-parse HEAD)
sn_run net
[ "$SN_RC" -eq 0 ] && [ "$(git -C "$TESTDIR/net" rev-list --count "$SN_HEAD"..HEAD)" = 1 ] \
  && in_head "$TESTDIR/net" src/feature.txt && ! in_head "$TESTDIR/net" CLAUDE.md \
  && ok "the safety net commits the other work and leaves the shadow file out" || fail "safety net commit ($SN_OUT)"
[ "$(git -C "$TESTDIR/net.git" rev-parse "$SN_BRANCH")" = "$(git -C "$TESTDIR/net" rev-parse HEAD)" ] \
  && grep -q -F "net: pushed $SN_BRANCH" <<< "$SN_OUT" \
  && ok "the safety net pushes that commit and reports it" || fail "safety net push ($SN_OUT)"
grep -q -F "left CLAUDE.md out of this commit" <<< "$SN_OUT" && ! grep -q -F "could not commit" <<< "$SN_OUT" \
  && ok "the hook's warning reaches the pod log, and the commit is not reported as failed" || fail "safety net log ($SN_OUT)"

sn_repo net-only "${AGENTS_ONLY[@]}"
write "$TESTDIR/net-only" CLAUDE.md=shadow
SN_HEAD=$(git -C "$TESTDIR/net-only" rev-parse HEAD)
sn_run net-only
[ "$SN_RC" -eq 0 ] && [ "$(git -C "$TESTDIR/net-only" rev-parse HEAD)" = "$SN_HEAD" ] \
  && grep -q -F "net-only: nothing new to push" <<< "$SN_OUT" && ! grep -q -F "could not commit" <<< "$SN_OUT" \
  && ok "a shadow file alone: no commit, nothing pushed, and no commit failure reported" || fail "safety net, shadow alone ($SN_OUT)"

sn_repo net-locked "${AGENTS_ONLY[@]}"
write "$TESTDIR/net-locked" src/feature.txt=work
: > "$TESTDIR/net-locked/.git/index.lock"
sn_run net-locked
[ "$SN_RC" -eq 0 ] && grep -q -F "WARNING: could not commit pending changes in net-locked" <<< "$SN_OUT" \
  && ok "work it could not stage is still reported as a commit failure" || fail "safety net, locked index ($SN_OUT)"
rm -f "$TESTDIR/net-locked/.git/index.lock"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
