#!/bin/bash
# Unit tests for list-story-tasks (no live container needed).
#
# Runs the real, unmodified script with a stub `curl` prepended onto PATH (the
# test-propose-roadmap.sh technique), recording each call's argv.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SCRIPT="$(dirname "${BASH_SOURCE[0]}")/../list-story-tasks"

FAKE_BIN="$TESTDIR/bin"
mkdir -p "$FAKE_BIN"
export CURL_ARGV_LOG="$TESTDIR/curl_argv"

# Mirrors the script's `curl -s -w "\n%{http_code}" ...` output shape: body, newline, code.
cat >"$FAKE_BIN/curl" <<'STUB'
#!/bin/bash
printf '%s\n' "$*" >>"$CURL_ARGV_LOG"
[ "${CURL_STUB_EXIT:-0}" = 0 ] || exit "$CURL_STUB_EXIT"
printf '%s\n%s' "${CURL_STUB_BODY:-"[]"}" "${CURL_STUB_HTTP_CODE:-200}"
STUB
chmod +x "$FAKE_BIN/curl"

run_list() {
    : >"$CURL_ARGV_LOG"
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

ROWS='[{"taskId":"t-1","title":"Wire the API","state":"merged","branches":[{"repo":"mock-repo","branch":"choruskube-run-r1","sha":"abc"}],"note":null,"updatedAt":"2026-12-19T00:00:00Z"}]'

# --- list_gets_the_route_with_the_bearer ---
CURL_STUB_BODY="$ROWS" run_list
[ "$RC" -eq 0 ] && ok "list_gets_the_route_with_the_bearer: exits 0" \
    || fail "list_gets_the_route_with_the_bearer: exits 0 (got $RC: $OUT)"
[ "$OUT" = "$ROWS" ] && ok "list_gets_the_route_with_the_bearer: prints the array" \
    || fail "list_gets_the_route_with_the_bearer: prints the array (got: $OUT)"
grep -qE ' http://api\.example/internal/runs/run-1/node-executions/node-1/story-tasks$' "$CURL_ARGV_LOG" \
    && ok "list_gets_the_route_with_the_bearer: GET …/story-tasks" \
    || fail "list_gets_the_route_with_the_bearer: route ($(cat "$CURL_ARGV_LOG"))"
if grep -qE -- '-X (PUT|POST|PATCH|DELETE)' "$CURL_ARGV_LOG"; then
    fail "list_gets_the_route_with_the_bearer: a plain GET ($(cat "$CURL_ARGV_LOG"))"
else
    ok "list_gets_the_route_with_the_bearer: a plain GET"
fi
grep -qF "Authorization: Bearer test-secret" "$CURL_ARGV_LOG" \
    && ok "list_gets_the_route_with_the_bearer: Bearer JOB_SECRET" \
    || fail "list_gets_the_route_with_the_bearer: Bearer JOB_SECRET"

# --- list_404_exits_1 ---
CURL_STUB_HTTP_CODE=404 CURL_STUB_BODY='{"message":"Node execution not found"}' run_list
[ "$RC" -eq 1 ] && grep -qF "HTTP 404" <<<"$OUT" && grep -qF "Node execution not found" <<<"$OUT" \
    && ok "list_404_exits_1: exits 1 naming the code and the body" \
    || fail "list_404_exits_1 (got $RC: $OUT)"

# --- an unreachable API server fails loudly ---
CURL_STUB_EXIT=7 run_list
[ "$RC" -eq 1 ] && grep -qF "curl exited 7" <<<"$OUT" \
    && ok "unreachable_api_exits_1_with_a_diagnostic" || fail "unreachable_api_exits_1_with_a_diagnostic (got $RC: $OUT)"

# --- missing environment fails before any call ---
: >"$CURL_ARGV_LOG"
set +e
OUT=$(PATH="$FAKE_BIN:$PATH" API_SERVER_URL="http://api.example" RUN_ID="run-1" NODE_EXECUTION_ID="node-1" \
    JOB_SECRET="" bash "$SCRIPT" 2>&1)
RC=$?
set -e
[ "$RC" -eq 1 ] && [ ! -s "$CURL_ARGV_LOG" ] && grep -qF "JOB_SECRET" <<<"$OUT" \
    && ok "missing_job_secret_exits_1_before_any_call" || fail "missing_job_secret_exits_1_before_any_call (got $RC: $OUT)"

# --- --help ---
run_list --help
[ "$RC" -eq 0 ] && grep -qF "Usage: list-story-tasks" <<<"$OUT" && [ ! -s "$CURL_ARGV_LOG" ] \
    && ok "help_prints_usage_without_a_call" || fail "help_prints_usage_without_a_call (got $RC: $OUT)"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
