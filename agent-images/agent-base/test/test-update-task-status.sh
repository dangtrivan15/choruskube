#!/bin/bash
# Unit tests for update-task-status (no live container needed).
#
# Runs the real, unmodified script with a stub `curl` prepended onto PATH (the
# test-propose-roadmap.sh technique). The stub records each call's argv and the
# request body it was handed, so the assertions check the method, the URL and the
# JSON actually sent.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SCRIPT="$(dirname "${BASH_SOURCE[0]}")/../update-task-status"

FAKE_BIN="$TESTDIR/bin"
mkdir -p "$FAKE_BIN"
export CURL_ARGV_LOG="$TESTDIR/curl_argv"
export CURL_BODY_LOG="$TESTDIR/curl_body"

# Mirrors the script's `curl -s -w "\n%{http_code}" ...` output shape: body, newline, code.
cat >"$FAKE_BIN/curl" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >>"$CURL_ARGV_LOG"
prev=""
for a in "$@"; do
  [ "$prev" != "-d" ] || printf '%s' "$a" >"$CURL_BODY_LOG"
  prev="$a"
done
printf '%s\n%s' "${CURL_STUB_BODY:-"{}"}" "${CURL_STUB_HTTP_CODE:-200}"
STUB
chmod +x "$FAKE_BIN/curl"

run_uts() {
    : >"$CURL_ARGV_LOG"
    : >"$CURL_BODY_LOG"
    set +e
    OUT=$(PATH="$FAKE_BIN:$PATH" \
        API_SERVER_URL="http://api.example" \
        RUN_ID="run-1" \
        NODE_EXECUTION_ID="node-1" \
        JOB_SECRET="test-secret" \
        bash "$SCRIPT" "$@" 2>&1)
    RC=$?
    set -e
}

SHA=0123456789abcdef0123456789abcdef01234567

# --- state_puts_to_the_story_tasks_route ---
CURL_STUB_BODY='{"taskId":"t-1","state":"started"}' run_uts --task-id t-1 --state started
[ "$RC" -eq 0 ] && ok "state_puts_to_the_story_tasks_route: exits 0" \
    || fail "state_puts_to_the_story_tasks_route: exits 0 (got $RC: $OUT)"
grep -qF -- "-X PUT" "$CURL_ARGV_LOG" && ok "state_puts_to_the_story_tasks_route: PUT" \
    || fail "state_puts_to_the_story_tasks_route: PUT ($(cat "$CURL_ARGV_LOG"))"
grep -qE ' http://api\.example/internal/runs/run-1/node-executions/node-1/story-tasks/t-1$' "$CURL_ARGV_LOG" \
    && ok "state_puts_to_the_story_tasks_route: URL ends /story-tasks/t-1" \
    || fail "state_puts_to_the_story_tasks_route: URL ends /story-tasks/t-1 ($(cat "$CURL_ARGV_LOG"))"
grep -qF "Authorization: Bearer test-secret" "$CURL_ARGV_LOG" \
    && ok "state_puts_to_the_story_tasks_route: Bearer JOB_SECRET" \
    || fail "state_puts_to_the_story_tasks_route: Bearer JOB_SECRET"
[ "$OUT" = '{"taskId":"t-1","state":"started"}' ] && ok "state_puts_to_the_story_tasks_route: prints the row" \
    || fail "state_puts_to_the_story_tasks_route: prints the row (got: $OUT)"
[ "$(jq -c . "$CURL_BODY_LOG")" = '{"state":"started","branches":[]}' ] \
    && ok "state_puts_to_the_story_tasks_route: body is the state with no branches" \
    || fail "state_puts_to_the_story_tasks_route: body ($(cat "$CURL_BODY_LOG"))"

# --- branches_become_json ---
run_uts --task-id t-1 --state merged --branch "mock-repo=choruskube-run-r1@$SHA" \
    --branch "other-repo=choruskube-run-r1@$SHA" --note "landed"
[ "$RC" -eq 0 ] && ok "branches_become_json: exits 0" || fail "branches_become_json: exits 0 (got $RC: $OUT)"
[ "$(jq -c '.branches[0]' "$CURL_BODY_LOG")" = "{\"repo\":\"mock-repo\",\"branch\":\"choruskube-run-r1\",\"sha\":\"$SHA\"}" ] \
    && ok "branches_become_json: branches[0] carries repo, branch and sha" \
    || fail "branches_become_json: branches[0] ($(cat "$CURL_BODY_LOG"))"
[ "$(jq -r '.branches | length' "$CURL_BODY_LOG")" = 2 ] && [ "$(jq -r '.branches[1].repo' "$CURL_BODY_LOG")" = other-repo ] \
    && ok "branches_become_json: every --branch becomes an entry, in order" \
    || fail "branches_become_json: every --branch becomes an entry ($(cat "$CURL_BODY_LOG"))"
[ "$(jq -r '.state + "|" + .note' "$CURL_BODY_LOG")" = "merged|landed" ] \
    && ok "branches_become_json: state and note travel with them" \
    || fail "branches_become_json: state and note ($(cat "$CURL_BODY_LOG"))"

# --- branch_with_at_in_its_name_splits_at_the_last_at ---
run_uts --task-id t-1 --state built --branch "mock-repo=feat@v2=x@$SHA"
[ "$RC" -eq 0 ] && ok "branch_with_at_in_its_name_splits_at_the_last_at: exits 0" \
    || fail "branch_with_at_in_its_name_splits_at_the_last_at: exits 0 (got $RC: $OUT)"
[ "$(jq -c '.branches[0]' "$CURL_BODY_LOG")" = "{\"repo\":\"mock-repo\",\"branch\":\"feat@v2=x\",\"sha\":\"$SHA\"}" ] \
    && ok "branch_with_at_in_its_name_splits_at_the_last_at: repo at the first =, sha after the last @" \
    || fail "branch_with_at_in_its_name_splits_at_the_last_at ($(cat "$CURL_BODY_LOG"))"

# --- malformed_branch_fails_before_any_call ---
for spec in "mock-repo" "mock-repo@$SHA" "mock-repo=choruskube-run-r1" "=choruskube-run-r1@$SHA" \
    "mock-repo=@$SHA" "mock-repo=choruskube-run-r1@"; do
    run_uts --task-id t-1 --state merged --branch "$spec"
    [ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF -- "$spec" <<<"$OUT" \
        && ok "malformed_branch_fails_before_any_call: '$spec'" \
        || fail "malformed_branch_fails_before_any_call: '$spec' (got $RC: $OUT)"
done

# --- state_and_status_conflict ---
run_uts --task-id t-1 --state started --status done
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF -- "--state" <<<"$OUT" && grep -qF -- "--status" <<<"$OUT" \
    && ok "state_and_status_conflict: exits 1 naming both, before any call" \
    || fail "state_and_status_conflict (got $RC: $OUT)"

# --- state_without_task_id_fails --- (a triggering Task's id is no default for a set move)
TASK_ID=t-env run_uts --state started
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF -- "--task-id" <<<"$OUT" \
    && ok "state_without_task_id_fails: exits 1 before any call, even with TASK_ID set" \
    || fail "state_without_task_id_fails (got $RC: $OUT)"

# --- unknown_state_fails_before_any_call ---
run_uts --task-id t-1 --state planned
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF "planned" <<<"$OUT" \
    && ok "unknown_state_fails_before_any_call" || fail "unknown_state_fails_before_any_call (got $RC: $OUT)"

# --- branch_and_run_id_need_their_own_mode ---
run_uts --task-id t-1 --status done --branch "mock-repo=choruskube-run-r1@$SHA"
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF -- "--branch" <<<"$OUT" \
    && ok "branch_without_state_fails_before_any_call" || fail "branch_without_state_fails_before_any_call (got $RC: $OUT)"
run_uts --task-id t-1 --state started --run-id run-2
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF -- "--run-id" <<<"$OUT" \
    && ok "run_id_with_state_fails_before_any_call" || fail "run_id_with_state_fails_before_any_call (got $RC: $OUT)"

# --- http_409_prints_the_body_and_exits_1 ---
CURL_STUB_HTTP_CODE=409 CURL_STUB_BODY='{"message":"A Task cannot move from merged to built"}' \
    run_uts --task-id t-1 --state built --branch "mock-repo=choruskube-run-r1-task-t-1@$SHA"
[ "$RC" -eq 1 ] && ok "http_409_prints_the_body_and_exits_1: exits 1" \
    || fail "http_409_prints_the_body_and_exits_1: exits 1 (got $RC: $OUT)"
[ "$OUT" = "ERROR: Failed to update the Task's state (HTTP 409): {\"message\":\"A Task cannot move from merged to built\"}" ] \
    && ok "http_409_prints_the_body_and_exits_1: names the code and the body" \
    || fail "http_409_prints_the_body_and_exits_1: message (got: $OUT)"

# --- status_mode_still_patches_the_old_route ---
run_uts --task-id t-1 --status done --note "all green"
[ "$RC" -eq 0 ] && ok "status_mode_still_patches_the_old_route: exits 0" \
    || fail "status_mode_still_patches_the_old_route: exits 0 (got $RC: $OUT)"
grep -qF -- "-X PATCH" "$CURL_ARGV_LOG" \
    && grep -qE ' http://api\.example/internal/runs/run-1/node-executions/node-1/tasks/t-1/status$' "$CURL_ARGV_LOG" \
    && ok "status_mode_still_patches_the_old_route: PATCH …/tasks/t-1/status" \
    || fail "status_mode_still_patches_the_old_route: route ($(cat "$CURL_ARGV_LOG"))"
[ "$(jq -c . "$CURL_BODY_LOG")" = '{"status":"done","runId":"run-1","note":"all green"}' ] \
    && ok "status_mode_still_patches_the_old_route: body unchanged" \
    || fail "status_mode_still_patches_the_old_route: body ($(cat "$CURL_BODY_LOG"))"
TASK_ID=t-env run_uts --status backlog
grep -qE '/tasks/t-env/status$' "$CURL_ARGV_LOG" \
    && ok "status_mode_still_defaults_the_task_id_to_TASK_ID" \
    || fail "status_mode_still_defaults_the_task_id_to_TASK_ID ($(cat "$CURL_ARGV_LOG"))"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
