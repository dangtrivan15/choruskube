#!/bin/bash
# Unit tests for story-commit-check (no live container needed).
#
# Runs the real script against real git: a bare repo stands in for origin, Build's clone pushes
# the story branch to it, and Test's clone is a fresh clone of that branch rebased onto origin's
# main, as the driver leaves it. A stub `list-story-tasks` on PATH stands in for the Task set, and
# /workspace is sed-swapped for a temp dir (the test-check-prs.sh technique).
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SRC="$(dirname "${BASH_SOURCE[0]}")/../story-commit-check"
STORY=choruskube-run-r1
ABSENT=ffffffffffffffffffffffffffffffffffffffff

export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@test.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@test.com

FAKE_BIN="$TESTDIR/bin"
mkdir -p "$FAKE_BIN"
# Fails its first STUB_LIST_FAILURES calls (all of them with STUB_LIST_EXIT), counting calls in LIST_CALLS.
export LIST_CALLS="$TESTDIR/list_calls"
cat >"$FAKE_BIN/list-story-tasks" <<'STUB'
#!/bin/bash
echo call >>"$LIST_CALLS"
if [ "${STUB_LIST_EXIT:-0}" != 0 ] || [ "$(wc -l <"$LIST_CALLS")" -le "${STUB_LIST_FAILURES:-0}" ]; then
  echo "ERROR: Failed to list the run's Tasks (HTTP 500): boom" >&2
  exit "${STUB_LIST_EXIT:-1}"
fi
printf '%s\n' "$STUB_TASKS"
STUB
chmod +x "$FAKE_BIN/list-story-tasks"

# --- Fixture plumbing ---

# new_case <name>: a fresh workspace and a copy of the script whose /workspace is it.
new_case() {
    CASE_DIR="$TESTDIR/$1"
    WS="$CASE_DIR/workspace"
    mkdir -p "$WS/repo"
    COPY="$CASE_DIR/story-commit-check"
    # No waits between retries of the Task-set read: the retries are what these cases count.
    sed -e "s#/workspace#$WS#g" -e 's/^LIST_RETRY_DELAYS=(.*)$/LIST_RETRY_DELAYS=(0 0)/' "$SRC" >"$COPY"
    : >"$LIST_CALLS"
}

# make_repo <repo>: a bare origin whose main has one commit, and Build's clone of it on the story branch.
make_repo() {
    local origin="$CASE_DIR/$1.git" build="$CASE_DIR/$1-build"
    git init -q --bare "$origin"
    git -C "$origin" symbolic-ref HEAD refs/heads/main
    git clone -q "$origin" "$build" 2>/dev/null
    git -C "$build" symbolic-ref HEAD refs/heads/main
    bcommit "$1" base.txt "base" >/dev/null
    git -C "$build" push -q origin main
    git -C "$build" checkout -q -b "$STORY"
}

# bcommit <repo> <file> <message>... : one commit in Build's clone; prints its sha.
bcommit() {
    local build="$CASE_DIR/$1-build" file="$2"
    shift 2
    echo "$file" >"$build/$file"
    git -C "$build" add "$file"
    local args=() m
    for m in "$@"; do args+=(-m "$m"); done
    git -C "$build" commit -q "${args[@]}"
    git -C "$build" rev-parse HEAD
}

push_story() { git -C "$CASE_DIR/$1-build" push -q -f origin "$STORY"; }

# move_main <repo>: origin's main gains a commit the story branch does not have.
move_main() {
    local build="$CASE_DIR/$1-build"
    git -C "$build" checkout -q main
    bcommit "$1" "main-$RANDOM.txt" "main moved" >/dev/null
    git -C "$build" push -q origin main
    git -C "$build" checkout -q "$STORY"
}

# tested_clone <repo> <path>: Test's clone — the story branch, rebased onto origin's main.
tested_clone() {
    git clone -q "$CASE_DIR/$1.git" "$2" 2>/dev/null
    git -C "$2" checkout -q "$STORY"
    git -C "$2" rebase -q origin/main >/dev/null
}

repo_entry() { jq -nc --arg n "$1" --arg p "$WS/repo/$1" '{id: ("id-" + $n), name: $n, local_path: $p}'; }
write_config() { printf '%s\n' "$1" >"$WS/config.json"; }
branch() { jq -nc --arg r "$1" --arg b "$STORY" --arg s "$2" '{repo: $r, branch: $b, sha: $s}'; }
# task <id> <title> <state> [<branch json>...]
task() {
    local id="$1" title="$2" state="$3"
    shift 3
    jq -nc --arg id "$id" --arg t "$title" --arg s "$state" --argjson b "[$(IFS=,; echo "$*")]" \
        '{taskId: $id, title: $t, state: $s, branches: $b, note: null, updatedAt: "2026-12-19T00:00:00Z"}'
}
tasks() { echo "[$(IFS=,; echo "$*")]"; }

run_check() {
    set +e
    : >"$LIST_CALLS"
    OUT=$(PATH="$FAKE_BIN:$PATH" STUB_TASKS="$1" bash "$COPY" 2>&1)
    RC=$?
    set -e
}

# --- passes_when_every_merged_commit_is_on_head ---
# t-2's commit carries no trailer: its sha on HEAD is enough.
new_case on_head
make_repo mock-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
SHA2=$(bcommit mock-repo b.txt "Wire the API")
push_story mock-repo
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")")" \
    "$(task t-2 "Wire the API" merged "$(branch mock-repo "$SHA2")")")"
[ "$RC" -eq 0 ] && [ -z "$OUT" ] && ok "passes_when_every_merged_commit_is_on_head" \
    || fail "passes_when_every_merged_commit_is_on_head (got $RC: $OUT)"

# --- passes_by_trailer_after_a_rebase_changed_the_sha ---
new_case rebased
make_repo mock-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
push_story mock-repo
move_main mock-repo
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
if git -C "$WS/repo/mock-repo" merge-base --is-ancestor "$SHA1" HEAD; then
    fail "passes_by_trailer_after_a_rebase_changed_the_sha: the fixture's rebase left the recorded sha on HEAD"
else
    run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")")")"
    [ "$RC" -eq 0 ] && ok "passes_by_trailer_after_a_rebase_changed_the_sha" \
        || fail "passes_by_trailer_after_a_rebase_changed_the_sha (got $RC: $OUT)"
fi

# --- fails_naming_the_task_and_repo_when_neither_sha_nor_trailer_is_on_head ---
# The missing Task's commit exists in the clone, on a pushed side branch: being on HEAD is what counts.
new_case missing
make_repo mock-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
push_story mock-repo
git -C "$CASE_DIR/mock-repo-build" checkout -q -b side
SIDE=$(bcommit mock-repo c.txt "Wire the API")
git -C "$CASE_DIR/mock-repo-build" push -q origin side
git -C "$CASE_DIR/mock-repo-build" checkout -q "$STORY"
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")")" \
    "$(task t-2 "Wire the API" merged "$(branch mock-repo "$SIDE")")")"
[ "$RC" -eq 1 ] && ok "fails_naming_the_task_and_repo: exits 1" \
    || fail "fails_naming_the_task_and_repo: exits 1 (got $RC: $OUT)"
[ "$OUT" = "Task 'Wire the API' (t-2): no commit for it on mock-repo's tested branch (neither $SIDE nor a 'ChorusKube-Task: t-2' trailer)" ] \
    && ok "fails_naming_the_task_and_repo: one line naming the Task and the repo, and only the miss" \
    || fail "fails_naming_the_task_and_repo: output (got: $OUT)"

# --- a_trailer_naming_another_task_does_not_count ---
new_case other_trailer
make_repo mock-repo
bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-10" >/dev/null
bcommit mock-repo b.txt "Wire the API" "Follows ChorusKube-Task: t-1" "ChorusKube-Task: t-2" >/dev/null
push_story mock-repo
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
run_check "$(tasks "$(task t-1 "Add the view" merged "$(branch mock-repo "$ABSENT")")")"
[ "$RC" -eq 1 ] && grep -qF "Task 'Add the view' (t-1)" <<<"$OUT" \
    && ok "a_trailer_naming_another_task_does_not_count (t-10, or t-1 mid-line)" \
    || fail "a_trailer_naming_another_task_does_not_count (got $RC: $OUT)"

# --- a_planned_task_in_the_set_fails_the_check ---
# Review may add a Task after Build finished; Test failing is what sends it back to Build.
new_case planned
make_repo mock-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
push_story mock-repo
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")")" \
    "$(task t-2 "Review's follow-up" planned)")"
[ "$RC" -eq 1 ] && [ "$OUT" = "Task 'Review's follow-up' (t-2): planned, not merged into the story branch" ] \
    && ok "a_planned_task_in_the_set_fails_the_check: one line naming the Task and its state" \
    || fail "a_planned_task_in_the_set_fails_the_check (got $RC: $OUT)"

# --- names_every_unmerged_task_with_its_state ---
# A built Task's own branch is never what Test checks: only merged rows are looked up in git.
new_case unmerged
make_repo mock-repo
push_story mock-repo
tested_clone mock-repo "$WS/repo/mock-repo"
write_config "{\"repos\":[$(repo_entry mock-repo)]}"
run_check "$(tasks "$(task t-1 "Add the model" planned)" \
    "$(task t-2 "Wire the API" started)" \
    "$(task t-3 "Add the view" built "$(branch mock-repo "$ABSENT")")")"
[ "$RC" -eq 1 ] && [ "$OUT" = "Task 'Add the model' (t-1): planned, not merged into the story branch
Task 'Wire the API' (t-2): started, not merged into the story branch
Task 'Add the view' (t-3): built, not merged into the story branch" ] \
    && ok "names_every_unmerged_task_with_its_state" \
    || fail "names_every_unmerged_task_with_its_state (got $RC: $OUT)"

# --- passes_with_an_empty_set ---
run_check "[]"
[ "$RC" -eq 0 ] && [ -z "$OUT" ] && ok "passes_with_an_empty_set" || fail "passes_with_an_empty_set (got $RC: $OUT)"

# --- checks_every_repo_a_task_names ---
new_case two_repos
make_repo mock-repo
make_repo other-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
push_story mock-repo
push_story other-repo
tested_clone mock-repo "$WS/repo/mock-repo"
tested_clone other-repo "$WS/repo/other-repo"
write_config "{\"repos\":[$(repo_entry mock-repo),$(repo_entry other-repo)]}"
run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")" "$(branch other-repo "$ABSENT")")")"
[ "$RC" -eq 1 ] && [ "$OUT" = "Task 'Add the model' (t-1): no commit for it on other-repo's tested branch (neither $ABSENT nor a 'ChorusKube-Task: t-1' trailer)" ] \
    && ok "checks_every_repo_a_task_names: each repo in its own clone" \
    || fail "checks_every_repo_a_task_names (got $RC: $OUT)"

# --- uses_the_workspace_repo_when_config_lists_no_repos ---
new_case single
make_repo mock-repo
SHA1=$(bcommit mock-repo a.txt "Add the model" "ChorusKube-Task: t-1")
push_story mock-repo
rmdir "$WS/repo"
tested_clone mock-repo "$WS/repo"
write_config '{"run_id":"r"}'
run_check "$(tasks "$(task t-1 "Add the model" merged "$(branch mock-repo "$SHA1")")")"
[ "$RC" -eq 0 ] && ok "uses_the_workspace_repo_when_config_lists_no_repos" \
    || fail "uses_the_workspace_repo_when_config_lists_no_repos (got $RC: $OUT)"

# --- a_failing_list_fails_the_check_after_its_retries ---
set +e
: >"$LIST_CALLS"
OUT=$(PATH="$FAKE_BIN:$PATH" STUB_LIST_EXIT=1 bash "$COPY" 2>&1)
RC=$?
set -e
[ "$RC" -eq 1 ] && grep -qF "HTTP 500" <<<"$OUT" \
    && grep -qF "ERROR: could not read the run's Task set, so no Task was checked." <<<"$OUT" \
    && [ "$(wc -l <"$LIST_CALLS" | tr -d ' ')" = 3 ] \
    && ok "a_failing_list_fails_the_check_after_its_retries" \
    || fail "a_failing_list_fails_the_check_after_its_retries (got $RC after $(wc -l <"$LIST_CALLS") reads: $OUT)"

# --- a_read_that_fails_once_is_retried ---
# A failed read sends Test back to Build for a whole pass, so a blip must not.
set +e
: >"$LIST_CALLS"
OUT=$(PATH="$FAKE_BIN:$PATH" STUB_LIST_FAILURES=1 STUB_TASKS="[]" bash "$COPY" 2>&1)
RC=$?
set -e
[ "$RC" -eq 0 ] && [ "$(wc -l <"$LIST_CALLS" | tr -d ' ')" = 2 ] \
    && ok "a_read_that_fails_once_is_retried" || fail "a_read_that_fails_once_is_retried (got $RC: $OUT)"

# --- an_empty_answer_fails_the_check ---
run_check ""
[ "$RC" -eq 1 ] && grep -qF "ERROR: list-story-tasks printed something other than a list of Tasks." <<<"$OUT" \
    && ok "an_empty_answer_fails_the_check" || fail "an_empty_answer_fails_the_check (got $RC: $OUT)"

# --- an_answer_with_anything_after_its_list_fails_the_check_with_exit_1 ---
for answer in '[] junk' '[] []'; do
    run_check "$answer"
    [ "$RC" -eq 1 ] && grep -qF "ERROR: list-story-tasks printed something other than a list of Tasks." <<<"$OUT" \
        && ok "an_answer_with_anything_after_its_list_fails_the_check_with_exit_1 ('$answer')" \
        || fail "an_answer_with_anything_after_its_list_fails_the_check_with_exit_1 ('$answer' got $RC: $OUT)"
done

# --- a_merged_task_without_a_recorded_commit_fails_the_check ---
run_check "$(tasks "$(task t-1 "Add the model" merged)")"
[ "$RC" -eq 1 ] && [ "$OUT" = "Task 'Add the model' (t-1): merged with no commit recorded, so none could be checked" ] \
    && ok "a_merged_task_without_a_recorded_commit_fails_the_check" \
    || fail "a_merged_task_without_a_recorded_commit_fails_the_check (got $RC: $OUT)"

# --- a_list_that_is_not_an_array_fails_the_check ---
run_check '{"message":"unexpected"}'
[ "$RC" -eq 1 ] && grep -qF "ERROR:" <<<"$OUT" \
    && ok "a_list_that_is_not_an_array_fails_the_check" || fail "a_list_that_is_not_an_array_fails_the_check (got $RC: $OUT)"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
