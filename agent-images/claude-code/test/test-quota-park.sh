#!/bin/bash
# Unit tests for quota-lib.sh and the entrypoint's quota handling.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

LIB="$(dirname "${BASH_SOURCE[0]}")/../quota-lib.sh"
RS_LIB="$(dirname "${BASH_SOURCE[0]}")/../repo-session-lib.sh"
# shellcheck source=/dev/null
source "$LIB"

# Fixtures. NOW_A is the reference incident time. NOW_B is late evening, which is
# the only window where a midnight rollover can still land inside the 6h bound --
# from any earlier hour, "tomorrow" is by definition more than 6h away. NOW_C is
# morning, so noon is both in the future and in bounds. NOW_D is noon on a day
# where 6pm and 6:01pm land at exactly +21600 and +21660 seconds respectively.
NOW_A=1787230680   # 2026-08-20T12:58:00Z
NOW_B=1787268600   # 2026-08-20T23:30:00Z
NOW_C=1787216400   # 2026-08-20T09:00:00Z
NOW_D=1787313600   # 2026-08-21T12:00:00Z
LIMIT_MSG="You've hit your session limit · resets 3:40pm (UTC)"

# --- Test 1: the observed message parses to the right instant (15:40Z, +2h42m) ---
GOT=$(quota_reset_at "$LIMIT_MSG" "$NOW_A") \
  && [ "$GOT" = "$((NOW_A + 9720))" ] \
  && ok "parses 3:40pm (UTC)" || fail "parses 3:40pm (UTC)"

# --- Test 2: whole-hour form with no minutes (14:00Z, +1h02m) ---
GOT=$(quota_reset_at "You've hit your session limit · resets 2pm (UTC)" "$NOW_A") \
  && [ "$GOT" = "$((NOW_A + 3720))" ] \
  && ok "parses the whole-hour form" || fail "parses the whole-hour form"

# --- Test 3: rollover past midnight, and 12am means 00:00 not 12:00 ---
GOT=$(quota_reset_at "You've hit your session limit · resets 12:15am (UTC)" "$NOW_B") \
  && [ "$GOT" = "$((NOW_B + 2700))" ] \
  && ok "rolls over past midnight, 12am is 00:00" || fail "rolls over past midnight, 12am is 00:00"

# --- Test 4: an ordinary hour after rollover ---
GOT=$(quota_reset_at "You've hit your session limit · resets 1:00am (UTC)" "$NOW_B") \
  && [ "$GOT" = "$((NOW_B + 5400))" ] \
  && ok "parses 1:00am after rollover" || fail "parses 1:00am after rollover"

# --- Test 5: 12pm means noon, not midnight ---
GOT=$(quota_reset_at "You've hit your session limit · resets 12pm (UTC)" "$NOW_C") \
  && [ "$GOT" = "$((NOW_C + 10800))" ] \
  && ok "12pm is noon" || fail "12pm is noon"

# --- Test 6: a non-UTC label must not park ---
# Parsing a local-time label as UTC would silently shift the wake time.
quota_reset_at "You've hit your session limit · resets 3:40pm (PDT)" "$NOW_A" >/dev/null 2>&1 \
  && fail "refuses a non-UTC timezone label" || ok "refuses a non-UTC timezone label"

# --- Test 7: beyond the 6h bound must not park (20:00Z, +7h02m) ---
quota_reset_at "You've hit your session limit · resets 8pm (UTC)" "$NOW_A" >/dev/null 2>&1 \
  && fail "refuses a reset beyond 6 hours" || ok "refuses a reset beyond 6 hours"

# --- Test 8: a rollover that lands beyond the bound must not park ---
# From 12:58, "11am" can only mean tomorrow, 22h out.
quota_reset_at "You've hit your session limit · resets 11:00am (UTC)" "$NOW_A" >/dev/null 2>&1 \
  && fail "refuses a rollover beyond the bound" || ok "refuses a rollover beyond the bound"

# --- Test 9: unrelated errors must not park ---
quota_reset_at "Error: connection reset by peer" "$NOW_A" >/dev/null 2>&1 \
  && fail "ignores an unrelated error" || ok "ignores an unrelated error"

# --- Test 10: the signature without a parseable time must not park ---
quota_reset_at "You've hit your session limit" "$NOW_A" >/dev/null 2>&1 \
  && fail "refuses the signature with no time" || ok "refuses the signature with no time"

# --- Test 11: a reset landing at exactly +21600s (the boundary) must park ---
# NOW_D is 12:00pm on 2026-08-21. 6:00pm is 6 hours later = 21600s exactly.
# Expected: $((NOW_D + 21600)) = $((1787313600 + 21600)) = 1787335200
GOT=$(quota_reset_at "You've hit your session limit · resets 6:00pm (UTC)" "$NOW_D") \
  && [ "$GOT" = "$((NOW_D + 21600))" ] \
  && ok "parks a reset at exactly +21600s" || fail "parks a reset at exactly +21600s"

# --- Test 12: a reset landing at +21660s (one minute over) must refuse ---
# NOW_D is 12:00pm on 2026-08-21. 6:01pm is 6 hours 1 minute later = 21660s.
# This is 60 seconds beyond the 21600s bound.
quota_reset_at "You've hit your session limit · resets 6:01pm (UTC)" "$NOW_D" >/dev/null 2>&1 \
  && fail "refuses a reset at +21660s" || ok "refuses a reset at +21660s"

# --- Test 13: exact token values are substituted out ---
export CLAUDE_CODE_OAUTH_TOKEN="sk-ant-oat01-EXAMPLEEXAMPLEEXAMPLE"
export GITHUB_TOKEN_FOR_REDACTION="ghs_EXAMPLE0000000000000000000000000000"
SRC="$TESTDIR/transcript.jsonl"
DST="$TESTDIR/redacted.jsonl"
cat > "$SRC" <<JSONL
{"type":"user","message":{"content":"token is $CLAUDE_CODE_OAUTH_TOKEN ok"}}
{"type":"assistant","message":{"content":"gh token $GITHUB_TOKEN_FOR_REDACTION here"}}
{"type":"assistant","message":{"content":"unrelated ghp_OTHER0000000000000000000000000000 value"}}
{"type":"result","result":"done"}
JSONL
redact_transcript "$SRC" "$DST"

grep -qF "$CLAUDE_CODE_OAUTH_TOKEN" "$DST" \
  && fail "oauth token removed" || ok "oauth token removed"
grep -qF "$GITHUB_TOKEN_FOR_REDACTION" "$DST" \
  && fail "github token removed" || ok "github token removed"
grep -q "ghp_OTHER" "$DST" \
  && fail "unknown github token shape scrubbed" || ok "unknown github token shape scrubbed"

# --- Test 14: redaction preserves valid JSONL, line for line ---
[ "$(wc -l < "$SRC")" = "$(wc -l < "$DST")" ] \
  && ok "line count preserved" || fail "line count preserved"
if jq -e . "$DST" >/dev/null 2>&1; then ok "every line still parses as JSON"; else fail "every line still parses as JSON"; fi
[ "$(jq -r 'select(.type=="result") | .result' "$DST")" = "done" ] \
  && ok "untouched content survives" || fail "untouched content survives"

# --- Test 15: no secret value reaches a process argument list ---
# A secret passed as a sed expression would be visible in `ps` to anything
# sharing the pod's PID namespace.
grep -qE 's\|\$(CLAUDE_CODE_OAUTH_TOKEN|GITHUB_TOKEN_FOR_REDACTION)' "$LIB" \
  && fail "secrets kept out of argv" || ok "secrets kept out of argv"
grep -q -- '-f "\$script"' "$LIB" \
  && ok "redaction uses a sed script file" || fail "redaction uses a sed script file"
unset CLAUDE_CODE_OAUTH_TOKEN GITHUB_TOKEN_FOR_REDACTION


# --- Test 16: failure path cleans up both script and partial output ---
export CLAUDE_CODE_OAUTH_TOKEN="sk-ant-oat01-EXAMPLEEXAMPLEEXAMPLE"
SCRATCH="$TESTDIR/failpath"
mkdir -p "$SCRATCH"
SRC_FAIL="$SCRATCH/missing.jsonl"
DST_FAIL="$SCRATCH/output.jsonl"

# Save and set TMPDIR to control where mktemp creates the script file
SAVED_TMPDIR="${TMPDIR:-}"
export TMPDIR="$SCRATCH"

# Call redact_transcript with missing source file (will fail)
if redact_transcript "$SRC_FAIL" "$DST_FAIL" >/dev/null 2>&1; then
  fail "failure path returns non-zero"
else
  ok "failure path returns non-zero"
fi

# Restore TMPDIR
if [ -n "$SAVED_TMPDIR" ]; then
  export TMPDIR="$SAVED_TMPDIR"
else
  unset TMPDIR
fi

# Positive control: verify the emptiness check actually detects leftover files.
# Plant a dummy file and assert it is detected, then clean up.
touch "$SCRATCH/dummy_test_file"
if [ -z "$(find "$SCRATCH" -type f 2>/dev/null)" ]; then
  fail "positive control: emptiness check detects files"
else
  ok "positive control: emptiness check detects files"
fi
rm -f "$SCRATCH/dummy_test_file"

# Assert: the scratch directory is now empty (no leaked sed script, no partial output file)
if [ -z "$(find "$SCRATCH" -type f 2>/dev/null)" ]; then
  ok "scratch directory is empty after failure"
else
  fail "scratch directory is empty after failure"
fi

# Assert: the output file specifically does not exist
if [ -f "$DST_FAIL" ]; then
  fail "output file does not exist after failure"
else
  ok "output file does not exist after failure"
fi

unset CLAUDE_CODE_OAUTH_TOKEN

ENTRYPOINT="$(dirname "${BASH_SOURCE[0]}")/../../agent-base/entrypoint.sh"

# --- Test 17: the entrypoint sources the library ---
grep -q 'source .*quota-lib.sh' "$ENTRYPOINT" \
  && ok "entrypoint sources quota-lib.sh" || fail "entrypoint sources quota-lib.sh"

# --- Test 18: a quota hit is detected off the result text ---
grep -q 'QUOTA_RESET_AT=$(quota_reset_at' "$ENTRYPOINT" \
  && ok "entrypoint detects a quota hit" || fail "entrypoint detects a quota hit"

# --- Test 19: every post-main retry loop is guarded on QUOTA_RESET_AT ---
# The reference failure spent all three attempts in 28 seconds because the
# artifact loop re-entered run_claude after the limit was already known.
GUARDED=$(grep -c 'z "\$QUOTA_RESET_AT" \] && \[ \$ATTEMPT -lt \$MAX_RETRIES' "$ENTRYPOINT" || true)
[ "$GUARDED" -eq 4 ] \
  && ok "all four retry loops guarded" || fail "all four retry loops guarded (found $GUARDED of 4)"

# --- Test 20: the quota reason is not overwritten by a later branch ---
grep -q 'ERROR_MESSAGE="Claude quota exhausted' "$ENTRYPOINT" \
  && ok "quota reason is set" || fail "quota reason is set"
grep -q 'if \[ -z "\$QUOTA_RESET_AT" \] && \[ -n "\$MISSING_FILES" \]' "$ENTRYPOINT" \
  && ok "artifact branch cannot overwrite the quota reason" \
  || fail "artifact branch cannot overwrite the quota reason"

# --- Test 21: the library ships in the image ---
grep -q 'COPY quota-lib.sh' "$(dirname "${BASH_SOURCE[0]}")/../Dockerfile" \
  && ok "quota-lib.sh is copied into the image" || fail "quota-lib.sh is copied into the image"

# --- Test 22: every post-detection failure-message `if` is guarded on QUOTA_RESET_AT ---
# Test 19 counts the four `while` loops; this counts a different set of lines --
# the four `if` blocks that assign RESULT_STATUS/ERROR_MESSAGE after them, at
# entrypoint.sh:850 (artifact), :875 (decision), :909 (escalation), and :953 (PR).
# Test 20 only asserts the artifact one by name; losing the guard on any of the
# other three would silently reopen the exact bug this task fixes -- a later
# phase's diagnostic overwriting the quota reason -- with the rest of the suite
# still green.
MSG_GUARDED=$(grep -c 'if \[ -z "\$QUOTA_RESET_AT" \] && ' "$ENTRYPOINT" || true)
[ "$MSG_GUARDED" -eq 4 ] \
  && ok "all four failure-message ifs guarded" \
  || fail "all four failure-message ifs guarded (found $MSG_GUARDED of 4)"

# --- Test 23: the errexit fallback pattern is itself errexit-safe (positive control) ---
# entrypoint.sh:796 assigns from quota_reset_at's refuse path under the entrypoint's
# own `set -euo pipefail`, tolerated only by the trailing `|| QUOTA_RESET_AT=""`.
# Reproduce that exact pattern in a fresh subshell with the same shell options and
# assert the subshell survives and the variable ends up empty.
#
# The subshell below is run as a bare statement, never as the direct condition of
# `if`/`&&`/`||` -- bash documents that when a compound command's return status is
# being tested that way, -e is ignored for every command inside it, EVEN ONE THAT
# re-enables -e internally. Wrapping it in `if (...); then` here would silently
# defeat the very thing this test is trying to exercise, so the exit status is
# captured with `set +e` / `set -e` around a standalone statement instead, and
# tested afterward with a plain `[ ... ]` that runs no risky command itself.
set +e
(
  set -euo pipefail
  source "$LIB"
  QUOTA_RESET_AT=$(quota_reset_at "an unrelated, non-quota error") || QUOTA_RESET_AT=""
  [ -z "$QUOTA_RESET_AT" ]
)
RC_POSITIVE=$?
set -e
if [ "$RC_POSITIVE" -eq 0 ]; then
  ok "errexit fallback pattern survives set -e and leaves the var empty"
else
  fail "errexit fallback pattern survives set -e and leaves the var empty"
fi

# --- Test 24: without the fallback, the same assignment kills the shell (negative control) ---
# Without this control, Test 23 passing would prove nothing about why the `||`
# fallback matters. This shows the fallback is load-bearing: dropping it aborts
# the whole script on every ordinary is_error result, not just quota ones --
# a regression worse than the bug this task fixes. Same bare-statement technique
# as Test 23, for the same reason: run inside `if (...); then` and bash's
# conditional-context exemption would swallow the very errexit this test proves.
set +e
(
  set -euo pipefail
  source "$LIB"
  QUOTA_RESET_AT=$(quota_reset_at "an unrelated, non-quota error")
  echo "unreachable: errexit did not fire"
)
RC_NEGATIVE=$?
set -e
if [ "$RC_NEGATIVE" -ne 0 ]; then
  ok "assignment without the fallback aborts under set -e"
else
  fail "assignment without the fallback aborts under set -e"
fi

# --- Test 25: the call site still carries the errexit fallback ---
# Structural counterpart to Tests 23/24: Test 18 only greps the
# `QUOTA_RESET_AT=$(quota_reset_at` prefix, so it would still pass even if the
# trailing `|| QUOTA_RESET_AT=""` at entrypoint.sh:796 were deleted.
grep -qF 'QUOTA_RESET_AT=$(quota_reset_at "${CLAUDE_RESULT:-}") || QUOTA_RESET_AT=""' "$ENTRYPOINT" \
  && ok "quota_reset_at call site keeps its errexit fallback" \
  || fail "quota_reset_at call site keeps its errexit fallback"

# --- Test 26: the transcript directory is discovered, not reconstructed ---
grep -q 'CLAUDE_PROJECT_DIR=\$(ls -d "\$HOME"/.claude/projects/\*' "$ENTRYPOINT" \
  && ok "transcript directory is discovered" || fail "transcript directory is discovered"

# --- Test 27: the uploaded copy is the redacted one, never the original ---
grep -q 'redact_transcript "\$TRANSCRIPT_SRC" "\$TRANSCRIPT_REDACTED"' "$ENTRYPOINT" \
  && ok "transcript is redacted before upload" || fail "transcript is redacted before upload"
grep -q 'artifact put "\$TRANSCRIPT_REDACTED" "\$SESSION_ARTIFACT_PATH"' "$ENTRYPOINT" \
  && ok "the redacted copy is what is uploaded" || fail "the redacted copy is what is uploaded"
grep -q 'artifact put "\$TRANSCRIPT_SRC"' "$ENTRYPOINT" \
  && fail "the raw transcript is never uploaded" || ok "the raw transcript is never uploaded"

# --- Test 28: the callback carries the park fields ---
for f in resume_at session_id session_artifact_path; do
  grep -q "$f:" "$ENTRYPOINT" \
    && ok "callback carries $f" || fail "callback carries $f"
done
grep -q 'RESULT_STATUS="rate_limited"' "$ENTRYPOINT" \
  && ok "callback status is rate_limited" || fail "callback status is rate_limited"

# --- Test 29: an upload failure still parks, just without a session ---
# Losing the session costs re-derivation; it must never cost the node.
grep -q 'SESSION_ARTIFACT_PATH=""  # upload failed' "$ENTRYPOINT" \
  && ok "upload failure degrades to a sessionless park" \
  || fail "upload failure degrades to a sessionless park"

# --- Test 30: the callback's null-vs-empty serialisation, exercised for real ---
# Tests 26-29 above are static greps over entrypoint.sh's source text; none of
# them ever run the code. This test extracts the actual `jq -n ...` filter
# from entrypoint.sh's Step 6 by marker (not hand-copied, so it cannot drift
# from what ships) and runs it for real, once with the park fields empty and
# once with them populated, asserting on the resulting JSON with `jq -e`
# rather than string-matching the serialised text -- a filter that always
# printed the literal word "null" would fool a text match but not this.
CALLBACK_CAPTURE="$TESTDIR/callback_body.json"

# entrypoint.sh's callback deliberately uses GNU `date -u -d "@epoch"` (the
# agent image is Linux); a BSD/macOS dev shell's plain `date` lacks -d. Prefer
# the system date if it already understands -d (true in CI/the agent image),
# else shim in Homebrew's coreutils `gdate` -- the identical GNU
# implementation used in the container, just under a different name -- so the
# positive case below exercises real GNU date semantics instead of being
# quietly skipped.
GNU_DATE_DIR=""
if date -u -d "@0" '+%Y' >/dev/null 2>&1; then
  :
elif command -v gdate >/dev/null 2>&1 && gdate -u -d "@0" '+%Y' >/dev/null 2>&1; then
  GNU_DATE_DIR="$TESTDIR/gnu-date-bin"
  mkdir -p "$GNU_DATE_DIR"
  ln -sf "$(command -v gdate)" "$GNU_DATE_DIR/date"
fi

build_callback_harness() {
  # $1 = QUOTA_RESET_AT, $2 = SESSION_ARTIFACT_PATH, $3 = CLAUDE_SESSION_ID,
  # $4 = RESULT_STATUS on entry (default "failed"; the park block would have set
  # "rate_limited" before this region runs).
  # send-callback is stubbed to capture its argument instead of POSTing it.
  {
    echo 'set -euo pipefail'
    printf 'send-callback() { printf %%s "$1" > %q; }\n' "$CALLBACK_CAPTURE"
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RUN_ID=run-1'
    printf 'RESULT_STATUS=%q\n' "${4:-failed}"
    echo 'RESULT=""'
    echo 'ARTIFACT_REFS="{}"'
    echo 'ERROR_MESSAGE="boom"'
    printf 'QUOTA_RESET_AT=%q\n' "$1"
    printf 'SESSION_ARTIFACT_PATH=%q\n' "$2"
    printf 'CLAUDE_SESSION_ID=%q\n' "$3"
    awk '/^# --- Step 6: POST callback to orchestrator ---/{f=1} f{print} /^send-callback "\$CALLBACK_BODY"/{f=0}' "$ENTRYPOINT"
  }
}

run_callback_harness() {
  if [ -n "$GNU_DATE_DIR" ]; then
    PATH="$GNU_DATE_DIR:$PATH" bash "$1" 2>"$TESTDIR/callback_run.err"
  else
    bash "$1" 2>"$TESTDIR/callback_run.err"
  fi
}

# 30a: negative case -- both park fields absent must serialise as JSON null,
# not the empty string the shell variables actually hold. A filter that just
# passed the empty string through (dropping the `if $x == "" then null` guard)
# would pass a text-matching test looking for the field name, but fails this.
build_callback_harness "" "" "" > "$TESTDIR/callback_neg.sh"
if run_callback_harness "$TESTDIR/callback_neg.sh" && jq -e \
    '(.resume_at == null) and (.session_id == null) and (.session_artifact_path == null)' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1; then
  ok "callback serialises absent park fields as JSON null"
else
  fail "callback serialises absent park fields as JSON null ($(cat "$CALLBACK_CAPTURE" 2>/dev/null) $(cat "$TESTDIR/callback_run.err" 2>/dev/null))"
fi

# 30b: positive case -- populated fields must be non-null AND carry the exact
# expected values. The negative case alone would pass against a filter that
# always emits null; this half alone would pass against a filter that always
# emits some fixed placeholder. Together they pin the real behaviour down.
QUOTA_EPOCH=1787230680
EXPECTED_RESUME_AT=$(date -u -d "@$QUOTA_EPOCH" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null \
  || gdate -u -d "@$QUOTA_EPOCH" '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || true)
SESSION_PATH="acme/runs/run-1/exec-1/session/sess-abc123.jsonl"
build_callback_harness "$QUOTA_EPOCH" "$SESSION_PATH" "sess-abc123" > "$TESTDIR/callback_pos.sh"
if [ -n "$EXPECTED_RESUME_AT" ] \
    && run_callback_harness "$TESTDIR/callback_pos.sh" \
    && jq -e \
      --arg ts "$EXPECTED_RESUME_AT" --arg sid "sess-abc123" --arg sp "$SESSION_PATH" \
      '(.resume_at == $ts) and (.session_id == $sid) and (.session_artifact_path == $sp)' \
      "$CALLBACK_CAPTURE" >/dev/null 2>&1; then
  ok "callback serialises populated park fields as their exact non-null values"
else
  fail "callback serialises populated park fields as their exact non-null values ($(cat "$CALLBACK_CAPTURE" 2>/dev/null) $(cat "$TESTDIR/callback_run.err" 2>/dev/null))"
fi

# 30c: the RFC3339 conversion fails. resume_at is the one field the orchestrator
# hard-requires on a rate_limited callback -- it answers 400 without it -- and
# send-callback has no retry, so emitting `status: "rate_limited"` with
# `resume_at: null` aborts the pod with no callback at all and the node only
# surfaces on its heartbeat timeout. The node must fall back to reporting an
# ordinary failure instead. An unparseable epoch makes `date` fail identically
# under GNU and BSD date, so this scenario is deterministic on both.
build_callback_harness "not-an-epoch" "$SESSION_PATH" "sess-abc123" "rate_limited" > "$TESTDIR/callback_baddate.sh"
if run_callback_harness "$TESTDIR/callback_baddate.sh" && jq -e \
    '(.status == "failed") and (.resume_at == null) and (.session_id == null) and (.session_artifact_path == null)' \
    "$CALLBACK_CAPTURE" >/dev/null 2>&1; then
  ok "an unrenderable reset instant reports a failure instead of a rejectable park"
else
  fail "an unrenderable reset instant reports a failure instead of a rejectable park ($(cat "$CALLBACK_CAPTURE" 2>/dev/null) $(cat "$TESTDIR/callback_run.err" 2>/dev/null))"
fi

# --- Test 31: the park block survives every named failure mode, for real ---
# The property with no assertion at all until now: an unguarded failing
# command inside the quota-park block would abort the pod under
# `set -euo pipefail` *before the callback is ever sent* -- a worse outcome
# than the quota-hit bug this feature exists to fix. Extracts the real
# `# --- Quota park:` block by marker (the same technique
# test-config-parsing.sh already uses for its safety-net fragment, and the
# same boundary that fragment now stops at) and runs it with
# fetch-github-token, redact_transcript, and artifact stubbed as shell
# functions, once per failure mode, asserting the harness both survives
# (reaches a sentinel after the block) and leaves SESSION_ARTIFACT_PATH in the
# state that failure mode should produce.
build_park_harness() {
  # $1 = scenario tag, selecting which single stub fails and whether a
  # transcript file exists at the discovered path.
  local scenario="$1"
  local home_dir="$TESTDIR/park_home_$scenario"
  local proj_dir="$home_dir/.claude/projects/proj1"
  # The flag on with no repo: no /workspace/repo exists, so claude ran in /workspace.
  [ "$scenario" = "flag_on_no_repos" ] && proj_dir="$home_dir/.claude/projects/-workspace"
  mkdir -p "$proj_dir"
  local sess="sess-$scenario"
  # A quota hit that lands before the stream's `init` event carries no session
  # id at all, so the harness must be able to express that.
  case "$scenario" in no_session|no_projects_dir) sess="" ;; esac
  if [ "$scenario" != "no_transcript" ] && [ -n "$sess" ]; then
    echo '{"type":"result","result":"partial"}' > "$proj_dir/$sess.jsonl"
  fi
  # A second project directory makes `head -1`'s pick arbitrary.
  [ "$scenario" = "multi_dirs" ] && mkdir -p "$home_dir/.claude/projects/proj2"
  # ...and no projects directory at all is now reachable: parking no longer
  # implies that claude ever ran far enough to create one.
  [ "$scenario" = "no_projects_dir" ] && rm -rf "$home_dir/.claude"

  {
    echo 'set -euo pipefail'
    printf 'export HOME=%q\n' "$home_dir"
    printf 'QUOTA_RESET_AT=%q\n' "1787230680"
    printf 'CLAUDE_SESSION_ID=%q\n' "$sess"
    printf 'OUTPUT_PATH=%q\n' "acme/runs/run-1/exec-1/out/"
    echo 'RESULT_STATUS=failed'
    printf 'source %q\n' "$RS_LIB"
    if [ "$scenario" = "flag_on_no_repos" ]; then echo 'REPO_SESSIONS=true'; else echo 'REPO_SESSIONS=false'; fi
    echo 'RS_MODE=off'
    if [ "$scenario" = "flag_on_no_repos" ]; then echo 'CLAUDE_CWD=/workspace'; else echo 'CLAUDE_CWD=/workspace/repo'; fi

    if [ "$scenario" = "token_fetch_fail" ]; then
      echo 'fetch-github-token() { echo "token endpoint unreachable" >&2; return 1; }'
    else
      echo 'fetch-github-token() { echo "gh-token"; return 0; }'
    fi

    if [ "$scenario" = "redact_fail" ]; then
      echo 'redact_transcript() { echo "redaction failed" >&2; return 1; }'
    elif [ "$scenario" = "token_scope" ]; then
      # Reports what the redaction function itself sees versus what a child
      # process spawned from the same shell sees.
      cat <<'STUB'
redact_transcript() {
  echo "FUNC_SEES:${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"
  echo "CHILD_SEES:$(bash -c 'printf %s "${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"')"
  cp "$1" "$2"
}
STUB
    else
      echo 'redact_transcript() { cp "$1" "$2"; }'
    fi

    if [ "$scenario" = "upload_fail" ]; then
      echo 'artifact() { [ "$1" = "put" ] && { echo "presign failed" >&2; return 1; } || return 0; }'
    else
      echo 'artifact() { return 0; }'
    fi

    awk '/^# --- Quota park:/{f=1} /^# --- Step 5:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "PARK_BLOCK_SENTINEL"'
    echo 'echo "SESSION_ARTIFACT_PATH_RESULT:${SESSION_ARTIFACT_PATH}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
  }
}

run_park_scenario() {
  local scenario="$1" expect_session="$2"
  build_park_harness "$scenario" > "$TESTDIR/park_$scenario.sh"
  local out rc
  set +e
  out=$(bash "$TESTDIR/park_$scenario.sh" 2>&1)
  rc=$?
  set -e

  if [ "$rc" -eq 0 ] && grep -q '^PARK_BLOCK_SENTINEL$' <<< "$out"; then
    ok "park block survives: $scenario"
  else
    fail "park block survives: $scenario (exit=$rc, output: $out)"
  fi

  local got_path
  got_path=$(printf '%s\n' "$out" | sed -n 's/^SESSION_ARTIFACT_PATH_RESULT://p')
  if [ "$expect_session" = "empty" ]; then
    [ -z "$got_path" ] \
      && ok "SESSION_ARTIFACT_PATH stays empty: $scenario" \
      || fail "SESSION_ARTIFACT_PATH stays empty: $scenario (got '$got_path')"
  else
    [ -n "$got_path" ] \
      && ok "SESSION_ARTIFACT_PATH still carries a session: $scenario" \
      || fail "SESSION_ARTIFACT_PATH still carries a session: $scenario (got empty)"
  fi

  # The park itself -- distinct from whether a session reference survived. Every
  # degraded mode above must still leave RESULT_STATUS at rate_limited: losing
  # the session costs the resume, never the park. Without this assertion a gate
  # that refused to park at all would still pass the two checks above, because
  # "no session" is exactly what they expect from a degraded scenario.
  local got_status
  got_status=$(printf '%s\n' "$out" | sed -n 's/^RESULT_STATUS_RESULT://p')
  [ "$got_status" = "rate_limited" ] \
    && ok "the node still parks: $scenario" \
    || fail "the node still parks: $scenario (RESULT_STATUS='$got_status')"

  PARK_SCENARIO_OUT="$out"
}
PARK_SCENARIO_OUT=""

# No transcript at the discovered path, redaction failing, and upload failing
# each cut the chain before a session reference is produced -- the node still
# parks (see Test 31's survival assertion), just without one.
run_park_scenario no_transcript empty
run_park_scenario redact_fail empty
run_park_scenario upload_fail empty
# fetch-github-token failing is deliberately NOT fatal to parking: the block
# continues with GITHUB_TOKEN_FOR_REDACTION empty (redact_transcript simply
# skips the exact-value GitHub-token substitution), and quota-lib.sh's
# shape-based scrub (Test 13) still catches common GitHub token shapes
# regardless of whether the exact value was ever fetched. The correct outcome
# here is therefore a *sessioned* park, not a sessionless one -- confirmed
# against a mutation that made a token-fetch failure wrongly skip parking
# entirely (see the fix-round-1 report for the mutation and its result).
run_park_scenario token_fetch_fail nonempty

# A quota hit that lands before the stream's `init` event has no session id to
# park. That is a supported degraded outcome -- the next iteration starts fresh
# -- and strictly better than not parking at all, since parking is what stops
# the node spending its retries against an exhausted quota. Same expected shape
# as a failed upload: parked, with session_id and session_artifact_path null.
run_park_scenario no_session empty

# The same park with no ~/.claude/projects at all -- a quota hit before claude
# created it. The discovery `ls` fails outright here, and under `set -o pipefail`
# an unguarded pipeline assignment would abort the pod before the callback: the
# same class of defect as reading an uninitialised variable, in the same block.
run_park_scenario no_projects_dir empty

# Two project directories under ~/.claude/projects: `head -1` then picks one
# arbitrarily and can park a transcript from the wrong session, whose resume
# fails obscurely a pod later. The park must still happen; the anomaly must be
# named at park time.
run_park_scenario multi_dirs nonempty
if grep -q 'Claude project directories found' <<< "$PARK_SCENARIO_OUT" \
    && grep -q 'proj2' <<< "$PARK_SCENARIO_OUT"; then
  ok "multiple project directories are named in a warning"
else
  fail "multiple project directories are named in a warning (got: $PARK_SCENARIO_OUT)"
fi

# The redaction token must reach redact_transcript -- a shell function in this
# same shell -- without being exported into the environment of the `artifact`
# and `curl` children the block spawns straight afterwards.
run_park_scenario token_scope nonempty
if grep -q '^FUNC_SEES:gh-token$' <<< "$PARK_SCENARIO_OUT" \
    && grep -q '^CHILD_SEES:<unset>$' <<< "$PARK_SCENARIO_OUT"; then
  ok "the redaction token reaches the function but not its child processes"
else
  fail "the redaction token reaches the function but not its child processes (got: $PARK_SCENARIO_OUT)"
fi
# Flag off parks the root's transcript alone, as a plain .jsonl object.
if grep -qx 'SESSION_ARTIFACT_PATH_RESULT:acme/runs/run-1/exec-1/session/sess-token_scope.jsonl' <<< "$PARK_SCENARIO_OUT"; then
  ok "flag off parks a single jsonl exactly as before"
else
  fail "flag off parks a single jsonl exactly as before (got: $PARK_SCENARIO_OUT)"
fi

# The flag on but no repo to give a session: the mode is off, so the park is the plain one.
run_park_scenario flag_on_no_repos nonempty
if grep -qx 'SESSION_ARTIFACT_PATH_RESULT:acme/runs/run-1/exec-1/session/sess-flag_on_no_repos.jsonl' <<< "$PARK_SCENARIO_OUT"; then
  ok "flag on without repos parks the root's transcript as a plain jsonl"
else
  fail "flag on without repos parks the root's transcript as a plain jsonl (got: $PARK_SCENARIO_OUT)"
fi

# --- Test 32: the session reference is read from config.json ---
grep -q "RESUME_SESSION_ID=\$(jq -r '.session_id // empty'" "$ENTRYPOINT" \
  && ok "session_id read from config" || fail "session_id read from config"
grep -q "RESUME_SESSION_PATH=\$(jq -r '.session_artifact_path // empty'" "$ENTRYPOINT" \
  && ok "session_artifact_path read from config" || fail "session_artifact_path read from config"

# --- Test 33: the config reads actually parse a fixture, run for real (behavioral) ---
# Test 32's grep already pins the full filter text through the closing quote,
# so it is not "a fixed prefix" a subtly-wrong filter could slip past. What it
# cannot tell is whether that line is live: a grep matches the same substring
# whether the assignment executes, is commented out, sits in a dead branch, or
# is shadowed by a later reassignment before use. Extract the real two-line
# assignment by marker and execute it against fixture config.json files, so a
# read that text-matches but never actually runs -- or a fixture the jq filter
# resolves incorrectly -- fails here even when Test 32 still passes.
build_config_read_harness() {
  {
    echo 'set -euo pipefail'
    printf 'CONFIG_FILE=%q\n' "$1"
    awk '/^RESUME_SESSION_ID=\$\(jq/,/^RESUME_SESSION_PATH=\$\(jq/' "$ENTRYPOINT"
    echo 'echo "ID:$RESUME_SESSION_ID"'
    echo 'echo "PATH:$RESUME_SESSION_PATH"'
  }
}

RESUME_CONFIG="$TESTDIR/resume_config.json"
cat > "$RESUME_CONFIG" <<'EOF'
{"run_id":"r1","node_execution_id":"e1","prompt":"x","session_id":"sess-789","session_artifact_path":"acme/runs/r1/e1/session/sess-789.jsonl"}
EOF
build_config_read_harness "$RESUME_CONFIG" > "$TESTDIR/config_read.sh"
set +e
CONFIG_READ_OUT=$(bash "$TESTDIR/config_read.sh" 2>&1)
set -e
if grep -qF "ID:sess-789" <<< "$CONFIG_READ_OUT" && grep -qF "PATH:acme/runs/r1/e1/session/sess-789.jsonl" <<< "$CONFIG_READ_OUT"; then
  ok "session_id and session_artifact_path parse from config (behavioral)"
else
  fail "session_id and session_artifact_path parse from config (behavioral) (got: $CONFIG_READ_OUT)"
fi

RESUME_CONFIG_ABSENT="$TESTDIR/resume_config_absent.json"
cat > "$RESUME_CONFIG_ABSENT" <<'EOF'
{"run_id":"r1","node_execution_id":"e1","prompt":"x"}
EOF
build_config_read_harness "$RESUME_CONFIG_ABSENT" > "$TESTDIR/config_read_absent.sh"
set +e
CONFIG_READ_ABSENT_OUT=$(bash "$TESTDIR/config_read_absent.sh" 2>&1)
set -e
if grep -qx "ID:" <<< "$CONFIG_READ_ABSENT_OUT" && grep -qx "PATH:" <<< "$CONFIG_READ_ABSENT_OUT"; then
  ok "absent session fields read blank, not null (behavioral)"
else
  fail "absent session fields read blank, not null (behavioral) (got: $CONFIG_READ_ABSENT_OUT)"
fi

# --- Test 34: a restored session resumes instead of starting fresh ---
grep -q 'run_claude "\$RESUME_PROMPT" "--resume \$RESUME_SESSION_ID"' "$ENTRYPOINT" \
  && ok "restored session is resumed" || fail "restored session is resumed"

# --- Test 35: the parked object is consumed exactly once ---
# Overwrite, not delete: the presign endpoint allows only GET and PUT.
grep -q 'artifact put /tmp/empty_session "\$RESUME_SESSION_PATH"' "$ENTRYPOINT" \
  && ok "parked object is cleared after restore" || fail "parked object is cleared after restore"

# --- Test 36: a failed restore falls back to a fresh run ---
grep -q 'RESUME_SESSION_ID=""  # restore failed' "$ENTRYPOINT" \
  && ok "failed restore falls back to a fresh run" || fail "failed restore falls back to a fresh run"

# --- Test 37: Attempt 1 actually branches on RESUME_SESSION_ID, exercised for real (behavioral) ---
# Tests 34 and the fresh-path invocation (entrypoint.sh:773 historically) are both
# source-text greps; neither runs the branch. Extract the real "Attempt 1" block by
# marker and run it twice with run_claude stubbed to capture its arguments: once
# with a resume session set, once without. This also answers the self-review
# question of whether the fresh path still gets FULL_PROMPT/SYSTEM_PROMPT correctly
# now that the branch exists.
build_attempt1_harness() {
  # $1 = RESUME_SESSION_ID, $2 = FULL_PROMPT, $3 = SYSTEM_PROMPT, $4 = call-log path
  {
    echo 'set -euo pipefail'
    printf 'RESUME_SESSION_ID=%q\n' "$1"
    printf 'FULL_PROMPT=%q\n' "$2"
    printf 'SYSTEM_PROMPT=%q\n' "$3"
    printf 'CALL_LOG=%q\n' "$4"
    echo 'MAX_RETRIES=3'
    echo 'ATTEMPT=1'
    echo 'CLAUDE_SUBTYPE=""; CLAUDE_TURNS=""; CLAUDE_RESULT=""'
    echo 'run_claude() { { printf "ARG1:%s\n" "$1"; printf "ARG2:%s\n" "${2:-}"; printf "ARG3:%s\n" "${3:-}"; } >> "$CALL_LOG"; echo ""; }'
    echo 'parse_claude_output() { :; }'
    awk '/^  # Attempt 1:/{f=1} /^  # Retry loop:/{f=0} f' "$ENTRYPOINT"
  }
}

ATTEMPT1_LOG_RESUME="$TESTDIR/attempt1_resume.log"
build_attempt1_harness "sess-resume-1" "Run ID: r1

do the thing" "sys prompt text" "$ATTEMPT1_LOG_RESUME" > "$TESTDIR/attempt1_resume.sh"
set +e
bash "$TESTDIR/attempt1_resume.sh" >/dev/null 2>"$TESTDIR/attempt1_resume.err"
set -e
if [ -f "$ATTEMPT1_LOG_RESUME" ] \
    && grep -q '^ARG2:--resume sess-resume-1$' "$ATTEMPT1_LOG_RESUME" \
    && grep -q '^ARG3:$' "$ATTEMPT1_LOG_RESUME"; then
  ok "resume branch calls run_claude with --resume and no system prompt (behavioral)"
else
  fail "resume branch calls run_claude with --resume and no system prompt (behavioral) (log: $(cat "$ATTEMPT1_LOG_RESUME" 2>/dev/null))"
fi

ATTEMPT1_LOG_FRESH="$TESTDIR/attempt1_fresh.log"
build_attempt1_harness "" "Run ID: r1

do the thing" "sys prompt text" "$ATTEMPT1_LOG_FRESH" > "$TESTDIR/attempt1_fresh.sh"
set +e
bash "$TESTDIR/attempt1_fresh.sh" >/dev/null 2>"$TESTDIR/attempt1_fresh.err"
set -e
if [ -f "$ATTEMPT1_LOG_FRESH" ] \
    && grep -qF 'ARG1:Run ID: r1' "$ATTEMPT1_LOG_FRESH" \
    && grep -q '^ARG2:$' "$ATTEMPT1_LOG_FRESH" \
    && grep -qF 'ARG3:sys prompt text' "$ATTEMPT1_LOG_FRESH"; then
  ok "fresh path still calls run_claude with FULL_PROMPT and SYSTEM_PROMPT (behavioral)"
else
  fail "fresh path still calls run_claude with FULL_PROMPT and SYSTEM_PROMPT (behavioral) (log: $(cat "$ATTEMPT1_LOG_FRESH" 2>/dev/null))"
fi

# --- Test 38: the quota-resume restore block, exercised for real (behavioral) ---
# Mirrors the quota-park block harness (Test 31 above): extract the real
# "# --- Quota resume:" block by marker and run it with `artifact` stubbed as a
# shell function, once per scenario. Verifies four properties that no grep above
# can: the restore destination path is correct, the consume-once overwrite ships
# a genuinely empty file, a failed restore clears RESUME_SESSION_ID so Attempt 1
# takes the fresh path, and a failed clear does not undo a successful restore.
build_resume_harness() {
  # $1 = scenario, $2 = HOME dir, $3 = call-log path, $4 = the claude cwd (Step 3b's CLAUDE_CWD)
  local scenario="$1" home_dir="$2" call_log="$3" cwd="${4:-/workspace/repo}"
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$RS_LIB"
    printf 'export HOME=%q\n' "$home_dir"
    printf 'CALL_LOG=%q\n' "$call_log"
    printf 'CLAUDE_CWD=%q\n' "$cwd"
    echo 'RS_MODE=off'

    if [ "$scenario" = "not_configured" ]; then
      printf 'RESUME_SESSION_ID=%q\n' ""
      printf 'RESUME_SESSION_PATH=%q\n' ""
    else
      printf 'RESUME_SESSION_ID=%q\n' "sess-resume-2"
      printf 'RESUME_SESSION_PATH=%q\n' "acme/runs/r1/e1/session/sess-resume-2.jsonl"
    fi

    if [ "$scenario" = "get_fails" ]; then
      # Writes a realistic diagnostic to stderr: `artifact` prints the presign
      # endpoint's error body there, never the signed URL, so it is exactly the
      # text the warning must carry.
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then echo "Access denied: path outside allowed scope" >&2; return 1; fi; return 0; }'
    elif [ "$scenario" = "get_absent" ]; then
      # Exit 4: the store answered 404, the one status `artifact` reserves for
      # "no such object".
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then echo "artifact: GET (attempt 1/5): HTTP 404" >&2; return 4; fi; return 0; }'
    elif [ "$scenario" = "put_fails" ]; then
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then printf stub > "$3"; return 0; fi; [ "$1" = "put" ] && { echo "SIZE:$(wc -c < "$2" | tr -d " ")" >> "$CALL_LOG"; return 1; }; return 0; }'
    else
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then printf stub > "$3"; return 0; fi; if [ "$1" = "put" ]; then echo "SIZE:$(wc -c < "$2" | tr -d " ")" >> "$CALL_LOG"; return 0; fi; return 0; }'
    fi

    awk '/^  # --- Quota resume:/{f=1} /^  # Attempt 1:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "RESUME_BLOCK_SENTINEL"'
    echo 'echo "RESUME_SESSION_ID_RESULT:${RESUME_SESSION_ID}"'
  }
}

run_resume_scenario() {
  # $1 = scenario, $2 = the claude cwd (default /workspace/repo), $3 = tag naming the case's files
  local scenario="$1" cwd="${2:-/workspace/repo}" tag="${3:-$1}"
  local home_dir="$TESTDIR/resume_home_$tag"
  mkdir -p "$home_dir"
  if [ "$scenario" = "mkdir_fails" ]; then
    # Pre-create the exact target path as a regular FILE, not a directory, so
    # `mkdir -p` deterministically fails with "not a directory"/"File exists"
    # rather than relying on something environmental (permissions, disk
    # pressure) that would make the scenario flaky.
    mkdir -p "$home_dir/.claude/projects"
    touch "$home_dir/.claude/projects/-workspace-repo"
  fi
  local call_log="$TESTDIR/resume_calls_$tag.log"
  : > "$call_log"
  build_resume_harness "$scenario" "$home_dir" "$call_log" "$cwd" > "$TESTDIR/resume_$tag.sh"
  local out rc
  set +e
  out=$(bash "$TESTDIR/resume_$tag.sh" 2>&1)
  rc=$?
  set -e
  # Newline-separated on purpose (not a single echo's space-joined args): the
  # script's own output can end mid-word, and joining it to $rc / the call log
  # with a bare space would silently glue two unrelated tokens onto one line.
  printf '%s\n---RC:%s---\n%s\n' "$out" "$rc" "$(cat "$call_log" 2>/dev/null)"
}

# 38a: no session parked for this run -- the block must be a complete no-op.
OUT_NOT_CONFIGURED=$(run_resume_scenario not_configured)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_NOT_CONFIGURED" \
    && ! grep -q "^artifact " <<< "$OUT_NOT_CONFIGURED"; then
  ok "resume block: no-op when nothing is parked"
else
  fail "resume block: no-op when nothing is parked (got: $OUT_NOT_CONFIGURED)"
fi

# 38b: successful restore -- correct destination path, consume-once ships zero bytes,
# RESUME_SESSION_ID survives so Attempt 1 will take the resume branch, and the
# restored transcript's absolute path is echoed (fix round 1, REQUIRED 2) so a
# real pod's log shows exactly where the file landed.
OUT_SUCCESS=$(run_resume_scenario restore_success)
EXPECT_DEST="resume_home_restore_success/.claude/projects/-workspace-repo/sess-resume-2.jsonl"
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_SUCCESS" \
    && grep -qF "artifact get acme/runs/r1/e1/session/sess-resume-2.jsonl" <<< "$OUT_SUCCESS" \
    && grep -qF "$EXPECT_DEST" <<< "$OUT_SUCCESS" \
    && grep -qF "Restored parked session sess-resume-2 -> " <<< "$OUT_SUCCESS" \
    && grep -qF "artifact put /tmp/empty_session acme/runs/r1/e1/session/sess-resume-2.jsonl" <<< "$OUT_SUCCESS" \
    && grep -qF "SIZE:0" <<< "$OUT_SUCCESS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:sess-resume-2$' <<< "$OUT_SUCCESS"; then
  ok "resume block: successful restore lands at the right path, echoes it, and clears the object with zero bytes"
else
  fail "resume block: successful restore lands at the right path, echoes it, and clears the object with zero bytes (got: $OUT_SUCCESS)"
fi

# 38b2: the echoed line names the resolved transcript path specifically, not
# merely some line elsewhere in the output that happens to contain the path
# substring (which 38b's grep alone would not distinguish). EXPECT_DEST above
# is deliberately just a suffix (portable across whatever $TESTDIR mktemp
# picked), so build the exact full path here for an exact-line check.
FULL_EXPECTED_TRANSCRIPT="$TESTDIR/resume_home_restore_success/.claude/projects/-workspace-repo/sess-resume-2.jsonl"
if grep -qF "Restored parked session sess-resume-2 -> $FULL_EXPECTED_TRANSCRIPT" <<< "$OUT_SUCCESS"; then
  ok "resume block: the restored transcript path is echoed on its own line"
else
  fail "resume block: the restored transcript path is echoed on its own line (got: $OUT_SUCCESS)"
fi

# 38b3: with repo sessions on and one repo, claude runs in that repo's root, so the
# transcript must land under that cwd's project directory or --resume finds nothing.
OUT_ONE_REPO=$(run_resume_scenario restore_success /workspace/repo/alpha one_repo)
if grep -qF "Restored parked session sess-resume-2 -> $TESTDIR/resume_home_one_repo/.claude/projects/-workspace-repo-alpha/sess-resume-2.jsonl" <<< "$OUT_ONE_REPO" \
    && grep -q '^RESUME_SESSION_ID_RESULT:sess-resume-2$' <<< "$OUT_ONE_REPO"; then
  ok "resume block: the transcript lands under the claude cwd's project directory"
else
  fail "resume block: the transcript lands under the claude cwd's project directory (got: $OUT_ONE_REPO)"
fi

# 38b4: Claude encodes every non-alphanumeric character of the cwd as '-', not only '/'.
# A repo name with '.' or '_' is where the two differ; alpha above cannot show it.
OUT_DOTTED=$(run_resume_scenario restore_success /workspace/repo/my_svc.io dotted_repo)
if grep -qF "Restored parked session sess-resume-2 -> $TESTDIR/resume_home_dotted_repo/.claude/projects/-workspace-repo-my-svc-io/sess-resume-2.jsonl" <<< "$OUT_DOTTED" \
    && grep -q '^RESUME_SESSION_ID_RESULT:sess-resume-2$' <<< "$OUT_DOTTED"; then
  ok "resume block: a repo name with '.' and '_' restores where Claude Code looks"
else
  fail "resume block: a repo name with '.' and '_' restores where Claude Code looks (got: $OUT_DOTTED)"
fi

# 38c: restore fails -- RESUME_SESSION_ID must be cleared (fresh-path fallback), the
# object must NOT be touched (nothing to clear -- restore never happened), and the
# block must survive under set -euo pipefail rather than aborting the pod.
OUT_GET_FAILS=$(run_resume_scenario get_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_GET_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_GET_FAILS" \
    && ! grep -q "^artifact put" <<< "$OUT_GET_FAILS"; then
  ok "resume block: failed restore falls back and never attempts to clear the object"
else
  fail "resume block: failed restore falls back and never attempts to clear the object (got: $OUT_GET_FAILS)"
fi

# 38c2: the warning names the cause. `artifact` never prints the signed URL --
# on failure it prints the presign endpoint's error body or its own per-attempt
# status line, neither carrying a signature -- so discarding its stderr threw away
# the whole diagnosis of a silently degrading restore. Asserted as an exact
# substring of the warning line, not merely as "the text appears somewhere in the
# output".
if grep -qF "could not restore the parked session; starting fresh (Access denied: path outside allowed scope)" <<< "$OUT_GET_FAILS"; then
  ok "resume block: the restore warning carries artifact's own diagnostic"
else
  fail "resume block: the restore warning carries artifact's own diagnostic (got: $OUT_GET_FAILS)"
fi

# 38c3: a parked session whose object is gone (artifact's exit 4, "no such
# object") falls back to a fresh run exactly like any other failed restore -- the
# distinct status that lets Step 1 skip an optional input earns no special case here.
OUT_GET_ABSENT=$(run_resume_scenario get_absent)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_GET_ABSENT" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_GET_ABSENT" \
    && grep -qF "could not restore the parked session; starting fresh" <<< "$OUT_GET_ABSENT" \
    && ! grep -q "^artifact put" <<< "$OUT_GET_ABSENT"; then
  ok "resume block: a missing parked session (exit 4) also falls back to a fresh run"
else
  fail "resume block: a missing parked session (exit 4) also falls back to a fresh run (got: $OUT_GET_ABSENT)"
fi

# 38d: restore succeeds but the consume-once clear fails -- the node must still
# resume (losing the clear costs a lingering parked object, not the node), and the
# block must survive.
OUT_PUT_FAILS=$(run_resume_scenario put_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_PUT_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:sess-resume-2$' <<< "$OUT_PUT_FAILS" \
    && grep -qF "SIZE:0" <<< "$OUT_PUT_FAILS"; then
  ok "resume block: a failed consume-once clear still lets the node resume"
else
  fail "resume block: a failed consume-once clear still lets the node resume (got: $OUT_PUT_FAILS)"
fi

# 38e: mkdir -p fails -- fix round 1. A stray non-directory file already
# occupies the exact target path (planted by run_resume_scenario), so
# `mkdir -p "$RESTORE_DIR"` fails deterministically. Before this fix the mkdir
# ran as a bare command under `set -euo pipefail`, so its failure aborted the
# whole script before the else-branch fallback ever ran -- a lost session
# costing the node, not just the resume. It must now degrade exactly like a
# failed fetch: RESUME_SESSION_ID cleared, the block survives to its sentinel,
# and `artifact` is never called at all (the mkdir failure short-circuits the
# `&&` before the fetch is even attempted).
OUT_MKDIR_FAILS=$(run_resume_scenario mkdir_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_MKDIR_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_MKDIR_FAILS" \
    && ! grep -q "^artifact " <<< "$OUT_MKDIR_FAILS"; then
  ok "resume block: a failed mkdir degrades to a fresh run without calling artifact"
else
  fail "resume block: a failed mkdir degrades to a fresh run without calling artifact (got: $OUT_MKDIR_FAILS)"
fi

# --- Test 39: a node that never enters the AI branch still reaches the callback ---
# Every park test above pre-seeds QUOTA_RESET_AT and CLAUDE_SESSION_ID into its
# harness, so none of them can see what happens when nothing ever assigns them.
# Only the AI branch does: a script-executor node and a skipped-agent node both
# fall straight through to the quota-park block and the callback without
# entering it, and under `set -euo pipefail` reading an unset variable there
# aborts the pod BEFORE send-callback runs -- no callback at all, and the node
# only surfaces when its heartbeat timeout expires.
#
# So this harness deliberately declares neither variable. It takes the real
# top-level initialisations by marker (Step 4's opening lines) and then the real
# fall-through region (failure safety net through send-callback), with `artifact`
# and `send-callback` stubbed. Anything the AI branch alone would have set is
# absent by construction, which is exactly the shape of a script-executor run.
build_fallthrough_harness() {
  # $1 = home/work dir, $2 = capture file, $3 = extra lines to inject after the
  # top-level initialisations (the executor branch's own effect on RESULT_STATUS).
  local dir="$1" capture="$2" extra="$3"
  mkdir -p "$dir/out"
  echo "report body" > "$dir/out/test_output.txt"
  {
    echo 'set -euo pipefail'
    printf 'export HOME=%q\n' "$dir"
    printf 'WORKSPACE_OUT=%q\n' "$dir/out"
    echo 'OUTPUT_PATH="acme/runs/run-1/exec-1/out/"'
    echo 'RUN_ID=run-1'
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'REPOS_JSON=""'
    echo 'REPO_URL=""'
    echo 'WORKING_BRANCH=""'
    echo 'artifact() { return 0; }'
    printf 'send-callback() { printf %%s "$1" > %q; }\n' "$capture"
    awk '/^# --- Step 4: Execute ---/{f=1} /^# --- Compose decisions suffix/{f=0} f' "$ENTRYPOINT"
    printf '%s\n' "$extra"
    awk '/^# --- Failure safety net/{f=1} f; /^send-callback "\$CALLBACK_BODY"/{exit}' "$ENTRYPOINT"
    echo 'echo "FALLTHROUGH_SENTINEL"'
  }
}

run_fallthrough() {
  # $1 = tag, $2 = extra lines. Echoes "<rc>|<stdout+stderr>".
  local tag="$1" extra="$2"
  local dir="$TESTDIR/fallthrough_$tag"
  local capture="$TESTDIR/fallthrough_$tag.json"
  rm -f "$capture"
  build_fallthrough_harness "$dir" "$capture" "$extra" > "$TESTDIR/fallthrough_$tag.sh"
  local out rc
  set +e
  out=$(bash "$TESTDIR/fallthrough_$tag.sh" 2>&1)
  rc=$?
  set -e
  printf '%s|%s\n' "$rc" "$(printf '%s' "$out" | tr '\n' ' ')"
}

# 39a: the passing script-executor shape -- RESULT_STATUS left at "completed",
# RESULT replaced by the script branch's pointer text.
FT_A=$(run_fallthrough script 'RESULT="Read test_output.txt for full script output"')
FT_A_CAPTURE="$TESTDIR/fallthrough_script.json"
if [ "${FT_A%%|*}" -eq 0 ] \
    && grep -q 'FALLTHROUGH_SENTINEL' <<< "$FT_A" \
    && [ -s "$FT_A_CAPTURE" ] \
    && jq -e '(.status == "completed") and (.resume_at == null) and (.session_id == null) and (.session_artifact_path == null)' \
      "$FT_A_CAPTURE" >/dev/null 2>&1; then
  ok "script-executor node reaches send-callback with an unparked body"
else
  fail "script-executor node reaches send-callback with an unparked body ($FT_A / $(cat "$FT_A_CAPTURE" 2>/dev/null))"
fi

# 39b: the skipped-agent shape -- the branch reports a failure and clears RESULT,
# so the failure safety net runs on the way to the callback as well.
FT_B=$(run_fallthrough skipped 'RESULT=""
RESULT_STATUS="failed"
ERROR_MESSAGE="Could not fetch valid decisions for this node"')
FT_B_CAPTURE="$TESTDIR/fallthrough_skipped.json"
if [ "${FT_B%%|*}" -eq 0 ] \
    && grep -q 'FALLTHROUGH_SENTINEL' <<< "$FT_B" \
    && [ -s "$FT_B_CAPTURE" ] \
    && jq -e '(.status == "failed") and (.resume_at == null) and (.session_id == null)' \
      "$FT_B_CAPTURE" >/dev/null 2>&1; then
  ok "skipped-agent node reaches send-callback with an unparked body"
else
  fail "skipped-agent node reaches send-callback with an unparked body ($FT_B / $(cat "$FT_B_CAPTURE" 2>/dev/null))"
fi

# --- Test 40: a quota hit inside a retry loop parks instead of burning the budget ---
# QUOTA_RESET_AT was computed once, from attempt 1's result. Quota is fleet-wide
# and resets on a wall clock, so a hit can land on any later attempt just as
# easily -- and an artifact/decision/escalation/PR retry that met one still spent
# the rest of the budget and still reported its own diagnostic ("Required output
# files not produced after N attempts"), which is the exact pair of defects this
# feature exists to remove, in a narrower window.
#
# Run the real artifact-enforcement block (extracted by marker) with the real
# refresh_quota_reset_at helper (also extracted by marker) and the real
# quota_reset_at from quota-lib.sh. Only run_claude and parse_claude_output are
# stubbed, and parse_claude_output returns a genuine quota message.

# The library parses a wall-clock time against the real "now", so the fixture
# has to be built relative to it. Inverse of quota_reset_at's own arithmetic.
make_quota_message() {
  local now target hh mm h12 mer
  now=$(date -u +%s)
  target=$((now + ${1:-3600}))
  hh=$(( (target % 86400) / 3600 ))
  mm=$(( (target % 3600) / 60 ))
  mer=am
  h12=$hh
  [ "$hh" -ge 12 ] && mer=pm
  if [ "$hh" -eq 0 ]; then
    h12=12
  elif [ "$hh" -gt 12 ]; then
    h12=$((hh - 12))
  fi
  printf "You've hit your session limit · resets %d:%02d%s (UTC)" "$h12" "$mm" "$mer"
}

# Sanity-check the fixture itself before relying on it: a message the library
# refuses would make the assertions below vacuous in the wrong direction.
LOOP_QUOTA_MSG=$(make_quota_message 3600)
quota_reset_at "$LOOP_QUOTA_MSG" >/dev/null \
  && ok "the in-loop quota fixture is one the library actually parses" \
  || fail "the in-loop quota fixture is one the library actually parses ($LOOP_QUOTA_MSG)"

build_artifact_loop_harness() {
  # $1 = call log, $2 = WORKSPACE_OUT, $3 = config file, $4 = the quota message
  # parse_claude_output will report on the first in-loop attempt.
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$LIB"
    printf 'CALL_LOG=%q\n' "$1"
    printf 'WORKSPACE_OUT=%q\n' "$2"
    printf 'CONFIG_FILE=%q\n' "$3"
    printf 'QUOTA_MESSAGE=%q\n' "$4"
    # Attempt 1 succeeded: a result, no error, status still completed. Only the
    # required output file is missing, which is what sends the loop round again.
    echo 'ATTEMPT=1'
    echo 'MAX_RETRIES=3'
    echo 'RS_MODE=off'
    echo 'CLAUDE_SESSION_ID=sess-loop'
    echo 'CLAUDE_RESULT="the first attempt finished"'
    echo 'CLAUDE_PARTIAL_TEXT=""'
    echo 'CLAUDE_IS_ERROR=false'
    echo 'CLAUDE_SUBTYPE=""; CLAUDE_TERMINAL_REASON=""; CLAUDE_ERRORS=""'
    echo 'QUOTA_RESET_AT=""'
    echo 'RESULT="the first attempt finished"'
    echo 'RESULT_STATUS="completed"'
    echo 'ERROR_MESSAGE=""'
    echo 'run_claude() { echo "call" >> "$CALL_LOG"; echo ""; }'
    echo 'parse_claude_output() { CLAUDE_IS_ERROR=true; CLAUDE_RESULT="$QUOTA_MESSAGE"; }'
    awk '/^  # Helper: \(re-\)decide/{f=1} /^  # Defaults; config.json/{f=0} f' "$ENTRYPOINT"
    awk '/^  # --- Artifact enforcement:/{f=1} /^  # Decision verification:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "LOOP_SENTINEL"'
    echo 'echo "QUOTA_RESET_AT_RESULT:${QUOTA_RESET_AT}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
    echo 'echo "ERROR_MESSAGE_RESULT:${ERROR_MESSAGE}"'
    echo 'echo "RUN_CLAUDE_CALLS:$(grep -c . "$CALL_LOG" || true)"'
  }
}

LOOP_OUT_DIR="$TESTDIR/loop_out"
mkdir -p "$LOOP_OUT_DIR"
LOOP_CONFIG="$TESTDIR/loop_config.json"
cat > "$LOOP_CONFIG" <<'EOF'
{"output_spec": {"files": [{"name": "report.md", "required": true}]}}
EOF
LOOP_CALL_LOG="$TESTDIR/loop_calls.log"
: > "$LOOP_CALL_LOG"
build_artifact_loop_harness "$LOOP_CALL_LOG" "$LOOP_OUT_DIR" "$LOOP_CONFIG" "$LOOP_QUOTA_MSG" \
  > "$TESTDIR/artifact_loop.sh"
set +e
LOOP_OUT=$(bash "$TESTDIR/artifact_loop.sh" 2>&1)
LOOP_RC=$?
set -e

# 40a: the loop stops the moment the quota is seen. MAX_RETRIES is 3 and the
# required file never appears, so without the re-evaluation the loop makes two
# calls (attempts 2 and 3); with it, exactly one.
if [ "$LOOP_RC" -eq 0 ] \
    && grep -q '^LOOP_SENTINEL$' <<< "$LOOP_OUT" \
    && grep -q '^RUN_CLAUDE_CALLS:1$' <<< "$LOOP_OUT"; then
  ok "an in-loop quota hit stops the retry loop after one attempt"
else
  fail "an in-loop quota hit stops the retry loop after one attempt (rc=$LOOP_RC, got: $LOOP_OUT)"
fi

# 40b: the park is armed, so the quota-park block downstream will actually park.
if grep -qE '^QUOTA_RESET_AT_RESULT:[0-9]+$' <<< "$LOOP_OUT"; then
  ok "an in-loop quota hit sets the reset instant"
else
  fail "an in-loop quota hit sets the reset instant (got: $LOOP_OUT)"
fi

# 40c: the reported reason is the quota, not the loop's own diagnostic. This is
# the half a purely count-based assertion would miss -- and RESULT_STATUS must
# be "failed" here, because that is what runs the failure safety net (committing
# and pushing the pod's work) before the park block flips it to rate_limited.
if grep -q '^ERROR_MESSAGE_RESULT:Claude quota exhausted' <<< "$LOOP_OUT" \
    && ! grep -q 'Required output files not produced' <<< "$LOOP_OUT" \
    && grep -q '^RESULT_STATUS_RESULT:failed$' <<< "$LOOP_OUT"; then
  ok "an in-loop quota hit reports the quota, not the missing-artifact diagnostic"
else
  fail "an in-loop quota hit reports the quota, not the missing-artifact diagnostic (got: $LOOP_OUT)"
fi

# 40d: the helper is wired into every one of the four retry loops, not just the
# artifact one exercised above. Structural, deliberately: standing up four
# behavioral harnesses would test the same helper four times, whereas losing the
# call in any single loop is what silently reopens the bug.
LOOP_REFRESH_CALLS=$(grep -c '^ *refresh_quota_reset_at$' "$ENTRYPOINT" || true)
[ "$LOOP_REFRESH_CALLS" -eq 5 ] \
  && ok "the quota re-check runs at the first detection and in all four retry loops" \
  || fail "the quota re-check runs at the first detection and in all four retry loops (found $LOOP_REFRESH_CALLS of 5)"

# --- Test 41: a failed output upload during a quota hit still reports a
# failed callback, never a rejectable park ---
# Extracts the real Step 5 (output upload loop) and Step 6 (callback
# construction) together by marker -- they must run in the same shell, because
# it is Step 5 clearing QUOTA_RESET_AT and SESSION_ARTIFACT_PATH on a failed put
# that stops Step 6 from rendering a rate_limited callback the orchestrator
# would reject (resume_at required, pointing at a session nothing can resume).
# `artifact put` is stubbed to fail on one file; `send-callback` is stubbed to capture.
build_step5_then_6_harness() {
  # $1 = WORKSPACE_OUT dir, $2 = callback capture file, $3 = "quota" to start
  # from an in-flight quota park (anything else: an ordinary completed run),
  # $4 = output file, relative to $1, whose put fails ("" = none), $5 = log of
  # every put attempted, one "<local> -> <object>" line each
  {
    echo 'set -euo pipefail'
    printf 'WORKSPACE_OUT=%q\n' "$1"
    echo 'OUTPUT_PATH="acme/runs/run-1/exec-1/out/"'
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RUN_ID=run-1'
    if [ "$3" = "quota" ]; then
      echo 'RESULT_STATUS=rate_limited'
      echo 'RESULT=""'
      echo 'ERROR_MESSAGE="Claude quota exhausted; resuming at 15:00 UTC"'
      printf 'QUOTA_RESET_AT=%q\n' "1787230680"
      echo 'CLAUDE_SESSION_ID=sess-quota-1'
      echo 'SESSION_ARTIFACT_PATH="acme/runs/run-1/exec-1/session/sess-quota-1.jsonl"'
    else
      echo 'RESULT_STATUS=completed'
      echo 'RESULT="all done"'
      echo 'ERROR_MESSAGE=""'
      echo 'QUOTA_RESET_AT=""'
      echo 'CLAUDE_SESSION_ID=sess-1'
      echo 'SESSION_ARTIFACT_PATH=""'
    fi
    printf 'FAIL_PUT=%q\nPUT_LOG=%q\n' "${4:+$1/$4}" "$5"
    echo 'artifact() { [ "$1" = "put" ] || return 0; echo "$2 -> $3" >> "$PUT_LOG"; if [ "$2" = "$FAIL_PUT" ]; then echo "stub: upload refused" >&2; return 1; fi; return 0; }'
    printf 'send-callback() { printf %%s "$1" > %q; }\n' "$2"
    awk '/^# --- Step 5: Push output artifacts/{f=1} /^# --- Step 6: POST callback/{f=0} f' "$ENTRYPOINT"
    awk '/^# --- Step 6: POST callback to orchestrator ---/{f=1} f{print} /^send-callback "\$CALLBACK_BODY"/{f=0}' "$ENTRYPOINT"
  }
}

STEP56_OUT_DIR="$TESTDIR/step56_out"
mkdir -p "$STEP56_OUT_DIR"
echo "some output" > "$STEP56_OUT_DIR/result.md"
STEP56_CALLBACK="$TESTDIR/step56_callback.json"
build_step5_then_6_harness "$STEP56_OUT_DIR" "$STEP56_CALLBACK" quota result.md "$TESTDIR/step56_puts.log" > "$TESTDIR/step56.sh"
set +e
STEP56_OUT=$(bash "$TESTDIR/step56.sh" 2>&1)
STEP56_RC=$?
set -e

[ "$STEP56_RC" -eq 0 ] && ok "a failed output upload during a quota hit does not crash the pod" \
  || fail "a failed output upload during a quota hit does not crash the pod (rc=$STEP56_RC, got: $STEP56_OUT)"

if jq -e '
    .status == "failed"
    and .resume_at == null
    and .session_id == null
    and .session_artifact_path == null
    and .artifact_refs == {}
  ' "$STEP56_CALLBACK" >/dev/null 2>&1; then
  ok "a failed output upload during a quota hit reports failed with no park reference"
else
  fail "a failed output upload during a quota hit reports failed with no park reference (got: $(cat "$STEP56_CALLBACK" 2>/dev/null))"
fi

if jq -e '.error_message | contains("Claude quota exhausted") and contains("could not upload output artifact")' \
    "$STEP56_CALLBACK" >/dev/null 2>&1; then
  ok "the failed callback keeps the quota reason and names the upload failure"
else
  fail "the failed callback keeps the quota reason and names the upload failure (got: $(cat "$STEP56_CALLBACK" 2>/dev/null))"
fi

# --- Test 42: Step 5 outside a quota hit ---
# The same Step 5 + Step 6 harness on an ordinary completed run with three
# outputs, one nested: every put succeeding reports the output prefix, and one
# failing put fails the node and stops the uploads at that file.
STEP42_OUT_DIR="$TESTDIR/step42_out"
mkdir -p "$STEP42_OUT_DIR/sub"
echo a > "$STEP42_OUT_DIR/a.md"; echo b > "$STEP42_OUT_DIR/b.md"; echo c > "$STEP42_OUT_DIR/sub/c.md"
run_step42() {
  # $1 = output file whose put fails ("" = none), $2 = label
  STEP42_CALLBACK="$TESTDIR/step42_callback_$2.json"
  STEP42_PUTS="$TESTDIR/step42_puts_$2.log"
  : > "$STEP42_PUTS"
  build_step5_then_6_harness "$STEP42_OUT_DIR" "$STEP42_CALLBACK" plain "$1" "$STEP42_PUTS" > "$TESTDIR/step42_$2.sh"
  set +e
  STEP42_OUT=$(bash "$TESTDIR/step42_$2.sh" 2>&1)
  STEP42_RC=$?
  set -e
}

run_step42 "" ok
if [ "$STEP42_RC" -eq 0 ] \
    && jq -e '.status == "completed" and .error_message == null and .artifact_refs == {"output": "acme/runs/run-1/exec-1/out/"}' \
      "$STEP42_CALLBACK" >/dev/null 2>&1 \
    && [ "$(wc -l < "$STEP42_PUTS")" -eq 3 ] \
    && grep -qxF "$STEP42_OUT_DIR/sub/c.md -> acme/runs/run-1/exec-1/out/sub/c.md" "$STEP42_PUTS"; then
  ok "every output uploads under the output prefix and the callback references it"
else
  fail "every output uploads under the output prefix and the callback references it (rc=$STEP42_RC, out: $STEP42_OUT, callback: $(cat "$STEP42_CALLBACK" 2>/dev/null), puts: $(cat "$STEP42_PUTS"))"
fi

# Fails the file Step 5 will try first (find's order is the filesystem's), so
# any put after it would be a put past the failure.
STEP42_FIRST=$(cd "$STEP42_OUT_DIR" && find . -type f | head -n 1)
STEP42_FIRST="${STEP42_FIRST#./}"
run_step42 "$STEP42_FIRST" failed
if [ "$STEP42_RC" -eq 0 ] \
    && jq -e --arg f "$STEP42_FIRST" '.status == "failed" and .artifact_refs == {} and .resume_at == null
        and (.error_message | contains("could not upload output artifact: " + $f) and contains("stub: upload refused"))' \
      "$STEP42_CALLBACK" >/dev/null 2>&1; then
  ok "a failed output upload on a completed run reports failed and names the file"
else
  fail "a failed output upload on a completed run reports failed and names the file (rc=$STEP42_RC, out: $STEP42_OUT, callback: $(cat "$STEP42_CALLBACK" 2>/dev/null))"
fi
if [ "$(wc -l < "$STEP42_PUTS")" -eq 1 ]; then
  ok "uploads stop at the first failed put"
else
  fail "uploads stop at the first failed put (puts: $(cat "$STEP42_PUTS"))"
fi

# --- Test 43: the latest future quota reset any repo session recorded ---
# shellcheck source=/dev/null
source "$RS_LIB"
RSQ="$TESTDIR/rs_quota"
mkdir -p "$RSQ"
cat > "$RSQ/state.json" <<JSON
{"repos":{"alpha":{"sessionId":"a","calls":[{"quotaResetAt":$((NOW_A - 60))},{"quotaResetAt":$((NOW_A + 600))},{"quotaResetAt":null}]},
          "beta":{"sessionId":"b","calls":[{"quotaResetAt":$((NOW_A + 3600))},{"isError":true}]}},"active":{}}
JSON
GOT=$(repo_sessions_quota_reset_at "$RSQ" "$NOW_A" 2>/dev/null) && [ "$GOT" = "$((NOW_A + 3600))" ] \
  && ok "repo-session quota: the latest future reset across every repo's calls" \
  || fail "repo-session quota: the latest future reset across every repo's calls (got '${GOT:-}')"
GOT=$(repo_sessions_quota_reset_at "$RSQ" "$((NOW_A + 3600))" 2>/dev/null) \
  && fail "repo-session quota: a reset at or before now is ignored (got '$GOT')" \
  || ok "repo-session quota: a reset at or before now is ignored"
repo_sessions_quota_reset_at "$TESTDIR/rs_quota_none" "$NOW_A" >/dev/null 2>&1 \
  && fail "repo-session quota: a missing state.json finds nothing" \
  || ok "repo-session quota: a missing state.json finds nothing"
mkdir -p "$TESTDIR/rs_quota_bad"
printf 'not json' > "$TESTDIR/rs_quota_bad/state.json"
repo_sessions_quota_reset_at "$TESTDIR/rs_quota_bad" "$NOW_A" >/dev/null 2>&1 \
  && fail "repo-session quota: a malformed state.json finds nothing" \
  || ok "repo-session quota: a malformed state.json finds nothing"
printf '{"repos":{"alpha":{"calls":"x"},"beta":"y"}}' > "$TESTDIR/rs_quota_bad/state.json"
repo_sessions_quota_reset_at "$TESTDIR/rs_quota_bad" "$NOW_A" >/dev/null 2>&1 \
  && fail "repo-session quota: odd shapes find nothing" \
  || ok "repo-session quota: odd shapes find nothing"
# No `now` argument: compares against the clock.
printf '{"repos":{"alpha":{"calls":[{"quotaResetAt":%s}]}}}' "$(( $(date +%s) + 3600 ))" > "$TESTDIR/rs_quota_bad/state.json"
GOT=$(repo_sessions_quota_reset_at "$TESTDIR/rs_quota_bad" 2>/dev/null) && [ -n "$GOT" ] \
  && ok "repo-session quota: now defaults to the clock" \
  || fail "repo-session quota: now defaults to the clock"
set +e
RSQ_SETE=$(set -euo pipefail; V=$(repo_sessions_quota_reset_at "$TESTDIR/rs_quota_none") || V=""; echo "survived:$V")
set -e
[ "$RSQ_SETE" = "survived:" ] \
  && ok "repo-session quota: a set -e caller survives finding nothing" \
  || fail "repo-session quota: a set -e caller survives finding nothing (got '$RSQ_SETE')"

# --- Test 44: a repo session's quota hit parks the node when the root's error names none ---
# The real refresh_quota_reset_at, cut by marker, with the real quota-lib and repo-session lib.
build_refresh_harness() {
  # $1 = RS_MODE, $2 = CLAUDE_IS_ERROR, $3 = the root's result text,
  # $4 = the repo-session state dir
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$LIB"
    printf 'source %q\n' "$RS_LIB"
    printf 'RS_MODE=%q\n' "$1"
    printf 'REPO_SESSIONS_DIR=%q\n' "$4"
    echo 'QUOTA_RESET_AT=""'
    printf 'CLAUDE_IS_ERROR=%q\n' "$2"
    printf 'CLAUDE_RESULT=%q\n' "$3"
    echo 'CLAUDE_PARTIAL_TEXT="partial"'
    echo 'RESULT=""; RESULT_STATUS=completed; ERROR_MESSAGE=""'
    awk '/^  # Helper: \(re-\)decide/{f=1} /^  # Defaults; config.json/{f=0} f' "$ENTRYPOINT"
    echo 'refresh_quota_reset_at'
    echo 'echo "QUOTA_RESET_AT_RESULT:${QUOTA_RESET_AT}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
    echo 'echo "ERROR_MESSAGE_RESULT:${ERROR_MESSAGE}"'
  }
}
run_refresh() {
  build_refresh_harness "$@" > "$TESTDIR/refresh.sh"
  set +e
  REFRESH_OUT=$(bash "$TESTDIR/refresh.sh" 2>&1)
  REFRESH_RC=$?
  set -e
}
RS_REFRESH="$TESTDIR/rs_refresh"
mkdir -p "$RS_REFRESH"
REPO_RESET=$(( $(date +%s) + 3600 ))
printf '{"repos":{"alpha":{"sessionId":"a","calls":[{"isError":true,"quotaResetAt":%s}]}},"active":{}}' "$REPO_RESET" \
  > "$RS_REFRESH/state.json"

run_refresh multi true "API Error: 529 overloaded" "$RS_REFRESH"
if [ "$REFRESH_RC" -eq 0 ] \
    && grep -qx "QUOTA_RESET_AT_RESULT:$REPO_RESET" <<< "$REFRESH_OUT" \
    && grep -qx 'RESULT_STATUS_RESULT:failed' <<< "$REFRESH_OUT" \
    && grep -q '^ERROR_MESSAGE_RESULT:Claude quota exhausted' <<< "$REFRESH_OUT"; then
  ok "repo-session quota sets the reset time when the root's text has none"
else
  fail "repo-session quota sets the reset time when the root's text has none (rc=$REFRESH_RC, got: $REFRESH_OUT)"
fi

run_refresh multi false "all done" "$RS_REFRESH"
if [ "$REFRESH_RC" -eq 0 ] && grep -qx 'QUOTA_RESET_AT_RESULT:' <<< "$REFRESH_OUT" \
    && grep -qx 'RESULT_STATUS_RESULT:completed' <<< "$REFRESH_OUT"; then
  ok "repo-session quota: a root result that is no error still never parks"
else
  fail "repo-session quota: a root result that is no error still never parks (rc=$REFRESH_RC, got: $REFRESH_OUT)"
fi

run_refresh off true "API Error: 529 overloaded" "$RS_REFRESH"
if [ "$REFRESH_RC" -eq 0 ] && grep -qx 'QUOTA_RESET_AT_RESULT:' <<< "$REFRESH_OUT"; then
  ok "repo-session quota: consulted only in multi mode"
else
  fail "repo-session quota: consulted only in multi mode (rc=$REFRESH_RC, got: $REFRESH_OUT)"
fi

ROOT_QUOTA_MSG=$(make_quota_message 1800)
ROOT_RESET=$(quota_reset_at "$ROOT_QUOTA_MSG")
run_refresh multi true "$ROOT_QUOTA_MSG" "$RS_REFRESH"
if [ "$REFRESH_RC" -eq 0 ] && grep -qx "QUOTA_RESET_AT_RESULT:$ROOT_RESET" <<< "$REFRESH_OUT"; then
  ok "repo-session quota: the root's own reset time wins"
else
  fail "repo-session quota: the root's own reset time wins (want $ROOT_RESET, rc=$REFRESH_RC, got: $REFRESH_OUT)"
fi

# --- Test 45: with repo sessions on, the park carries every session in one redacted bundle ---
FAKE_GH="ghs_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0000"
FAKE_GH_OTHER="ghp_OTHEROTHEROTHEROTHEROTHER000000"
FAKE_OAUTH="sk-ant-oat01-FAKEFAKEFAKEFAKEFAKE"
RS_REPOS_JSON='[{"name":"alpha","local_path":"/workspace/repo/alpha"},{"name":"beta","local_path":"/workspace/repo/beta"}]'

write_secret_transcript() {
  # $1 = file, $2 = whose transcript
  printf '{"type":"assistant","message":{"content":"%s saw %s, %s and %s"}}\n' \
    "$2" "$FAKE_GH" "$FAKE_GH_OTHER" "$FAKE_OAUTH" > "$1"
}

build_bundle_park_harness() {
  # $1 = scenario: bundle (every transcript present), repo_missing (beta's absent),
  # root_missing (the root's absent)
  local scenario="$1"
  local home_dir="$TESTDIR/bundle_park_$scenario"
  local proj="$home_dir/.claude/projects"
  mkdir -p "$proj/-workspace-repo" "$proj/-workspace-repo-alpha" "$proj/-workspace-repo-beta" \
    "$home_dir/rs" "$home_dir/tmp"
  # Sorts first: a park that still discovered one directory would pick this one.
  mkdir -p "$proj/-aaa-decoy"
  [ "$scenario" = root_missing ] || write_secret_transcript "$proj/-workspace-repo/sess-root.jsonl" root
  write_secret_transcript "$proj/-workspace-repo-alpha/sid-alpha.jsonl" alpha
  [ "$scenario" = repo_missing ] || write_secret_transcript "$proj/-workspace-repo-beta/sid-beta.jsonl" beta
  cat > "$home_dir/rs/state.json" <<'JSON'
{"repos":{"alpha":{"sessionId":"sid-alpha","calls":[{"turns":2,"costUsd":0.1,"isError":false,"quotaResetAt":null}]},
          "beta":{"sessionId":"sid-beta","calls":[]}},"active":{"alpha":4242}}
JSON
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$LIB"
    printf 'source %q\n' "$RS_LIB"
    printf 'export HOME=%q TMPDIR=%q\n' "$home_dir" "$home_dir/tmp"
    printf 'export CLAUDE_CODE_OAUTH_TOKEN=%q\n' "$FAKE_OAUTH"
    printf 'QUOTA_RESET_AT=%q\n' "1787230680"
    echo 'CLAUDE_SESSION_ID=sess-root'
    printf 'OUTPUT_PATH=%q\n' "acme/runs/run-1/exec-1/out/"
    echo 'RESULT_STATUS=failed'
    echo 'REPO_SESSIONS=true'
    echo 'RS_MODE=multi'
    echo 'CLAUDE_CWD=/workspace/repo'
    printf 'REPO_SESSIONS_DIR=%q\n' "$home_dir/rs"
    printf 'REPOS_JSON=%q\n' "$RS_REPOS_JSON"
    printf 'fetch-github-token() { echo %q; }\n' "$FAKE_GH"
    printf 'artifact() { if [ "$1" = put ]; then cp "$2" %q && echo "PUT:$3"; fi; return 0; }\n' "$home_dir/parked.tar.gz"
    awk '/^# --- Quota park:/{f=1} /^# --- Step 5:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "PARK_BLOCK_SENTINEL"'
    echo 'echo "SESSION_ARTIFACT_PATH_RESULT:${SESSION_ARTIFACT_PATH}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
  }
}

run_bundle_park() {
  BP_HOME="$TESTDIR/bundle_park_$1"
  build_bundle_park_harness "$1" > "$TESTDIR/bundle_park_$1.sh"
  set +e
  BP_OUT=$(bash "$TESTDIR/bundle_park_$1.sh" 2>&1)
  BP_RC=$?
  set -e
  BP_MEMBERS=""
  BP_EXTRACT="$BP_HOME/extracted"
  if [ -f "$BP_HOME/parked.tar.gz" ]; then
    BP_MEMBERS=$(tar -tzf "$BP_HOME/parked.tar.gz" 2>/dev/null | grep -v '/$' | sort | tr '\n' ' ' || true)
    mkdir -p "$BP_EXTRACT"
    tar -xzf "$BP_HOME/parked.tar.gz" -C "$BP_EXTRACT" 2>/dev/null || true
  fi
}

run_bundle_park bundle
BUNDLE_PATH="acme/runs/run-1/exec-1/session/sess-root.tar.gz"
if [ "$BP_RC" -eq 0 ] && grep -q '^PARK_BLOCK_SENTINEL$' <<< "$BP_OUT" \
    && grep -qx "SESSION_ARTIFACT_PATH_RESULT:$BUNDLE_PATH" <<< "$BP_OUT" \
    && grep -qx "PUT:$BUNDLE_PATH" <<< "$BP_OUT" \
    && grep -qx 'RESULT_STATUS_RESULT:rate_limited' <<< "$BP_OUT"; then
  ok "bundle park uploads one .tar.gz at the session path and parks"
else
  fail "bundle park uploads one .tar.gz at the session path and parks (rc=$BP_RC, got: $BP_OUT)"
fi
[ "$BP_MEMBERS" = "repos/alpha/sid-alpha.jsonl repos/beta/sid-beta.jsonl root/sess-root.jsonl state.json " ] \
  && ok "bundle park holds root, each repo transcript and state" \
  || fail "bundle park holds root, each repo transcript and state (members: '$BP_MEMBERS')"
if [ -d "$BP_EXTRACT" ] \
    && ! grep -rqF 'ghs_' "$BP_EXTRACT" && ! grep -rqF 'ghp_' "$BP_EXTRACT" && ! grep -rqF "$FAKE_OAUTH" "$BP_EXTRACT" \
    && grep -qF '[redacted-github-token]' "$BP_EXTRACT/root/sess-root.jsonl" \
    && grep -qF '[redacted-github-token]' "$BP_EXTRACT/repos/alpha/sid-alpha.jsonl" \
    && grep -qF '[redacted-oauth-token]' "$BP_EXTRACT/repos/beta/sid-beta.jsonl"; then
  ok "bundle park holds root, each repo transcript and state, all redacted"
else
  fail "bundle park holds root, each repo transcript and state, all redacted ($(grep -rl 'ghs_\|ghp_\|sk-ant' "$BP_EXTRACT" 2>/dev/null))"
fi
# A pid means nothing in the next pod, and the runner there signals every group .active names.
jq -e '.active == {} and .repos.alpha.sessionId == "sid-alpha" and .repos.beta.sessionId == "sid-beta"' \
    "$BP_EXTRACT/state.json" >/dev/null 2>&1 \
  && ok "bundle park clears .active in the parked state" \
  || fail "bundle park clears .active in the parked state ($(cat "$BP_EXTRACT/state.json" 2>/dev/null))"
grep -q 'Claude project directories found' <<< "$BP_OUT" \
  && fail "bundle park builds each path from its cwd instead of discovering one directory" \
  || ok "bundle park builds each path from its cwd instead of discovering one directory"
[ -z "$(ls -A "$BP_HOME/tmp" 2>/dev/null)" ] \
  && ok "bundle park leaves no temp files behind" \
  || fail "bundle park leaves no temp files behind ($(ls -A "$BP_HOME/tmp"))"

run_bundle_park repo_missing
if [ "$BP_RC" -eq 0 ] && grep -qx "SESSION_ARTIFACT_PATH_RESULT:$BUNDLE_PATH" <<< "$BP_OUT" \
    && [ "$BP_MEMBERS" = "repos/alpha/sid-alpha.jsonl root/sess-root.jsonl state.json " ] \
    && grep -q 'WARNING:.*beta' <<< "$BP_OUT"; then
  ok "bundle park skips a repo whose transcript is missing, with a warning"
else
  fail "bundle park skips a repo whose transcript is missing, with a warning (rc=$BP_RC, members '$BP_MEMBERS', got: $BP_OUT)"
fi
# The skipped repo's session id goes too, or the next pod spends a --resume that cannot work.
jq -e '.repos.beta.sessionId == null and .repos.alpha.sessionId == "sid-alpha" and (.repos.alpha.calls | length) == 1' \
    "$BP_EXTRACT/state.json" >/dev/null 2>&1 \
  && ok "bundle park clears the session id of a repo it left out" \
  || fail "bundle park clears the session id of a repo it left out ($(cat "$BP_EXTRACT/state.json" 2>/dev/null))"

run_bundle_park root_missing
if [ "$BP_RC" -eq 0 ] && grep -q '^PARK_BLOCK_SENTINEL$' <<< "$BP_OUT" \
    && grep -qx 'SESSION_ARTIFACT_PATH_RESULT:' <<< "$BP_OUT" \
    && grep -qx 'RESULT_STATUS_RESULT:rate_limited' <<< "$BP_OUT" \
    && ! grep -q '^PUT:' <<< "$BP_OUT" \
    && grep -q 'WARNING:' <<< "$BP_OUT"; then
  ok "bundle park without a root transcript parks without a session"
else
  fail "bundle park without a root transcript parks without a session (rc=$BP_RC, got: $BP_OUT)"
fi

# The library call alone: a repo with no established session is left out, and a
# missing root transcript writes nothing and leaves no temp dir.
LIBPARK="$TESTDIR/libpark"
mkdir -p "$LIBPARK/home/.claude/projects/-workspace-repo" "$LIBPARK/home/.claude/projects/-workspace-repo-alpha" \
  "$LIBPARK/home/.claude/projects/-workspace-repo-beta" "$LIBPARK/rs" "$LIBPARK/tmp"
echo '{"r":1}' > "$LIBPARK/home/.claude/projects/-workspace-repo/sess-x.jsonl"
echo '{"a":1}' > "$LIBPARK/home/.claude/projects/-workspace-repo-alpha/stray.jsonl"
echo '{"b":1}' > "$LIBPARK/home/.claude/projects/-workspace-repo-beta/sid-b.jsonl"
printf '{"repos":{"alpha":{"sessionId":null,"calls":[]},"beta":{"sessionId":"sid-b","calls":[]}},"active":{}}' \
  > "$LIBPARK/rs/state.json"
set +e
(
  export HOME="$LIBPARK/home" TMPDIR="$LIBPARK/tmp"
  REPOS_JSON="$RS_REPOS_JSON"
  repo_sessions_park_bundle /workspace/repo sess-x "$LIBPARK/rs" "$LIBPARK/out.tar.gz"
) >/dev/null 2>&1
LIBPARK_RC=$?
set -e
LIBPARK_MEMBERS=$(tar -tzf "$LIBPARK/out.tar.gz" 2>/dev/null | grep -v '/$' | sort | tr '\n' ' ' || true)
[ "$LIBPARK_RC" -eq 0 ] && [ "$LIBPARK_MEMBERS" = "repos/beta/sid-b.jsonl root/sess-x.jsonl state.json " ] \
  && ok "park_bundle leaves out a repo with no session id" \
  || fail "park_bundle leaves out a repo with no session id (rc=$LIBPARK_RC, members '$LIBPARK_MEMBERS')"
set +e
(
  export HOME="$LIBPARK/home" TMPDIR="$LIBPARK/tmp"
  REPOS_JSON="$RS_REPOS_JSON"
  repo_sessions_park_bundle /workspace/repo sess-absent "$LIBPARK/rs" "$LIBPARK/absent.tar.gz"
) >/dev/null 2>&1
LIBPARK_RC=$?
set -e
[ "$LIBPARK_RC" -eq 1 ] && [ ! -e "$LIBPARK/absent.tar.gz" ] && [ -z "$(ls -A "$LIBPARK/tmp")" ] \
  && ok "park_bundle returns 1 without a root transcript, writing nothing" \
  || fail "park_bundle returns 1 without a root transcript, writing nothing (rc=$LIBPARK_RC, tmp: $(ls -A "$LIBPARK/tmp"))"

# One repo's name inside another's: only the repo actually packed keeps its session id.
OVERLAP="$TESTDIR/overlap"
mkdir -p "$OVERLAP/home/.claude/projects/-workspace-repo" "$OVERLAP/home/.claude/projects/-workspace-repo-api-server" \
  "$OVERLAP/rs" "$OVERLAP/tmp" "$OVERLAP/x"
echo '{"r":1}' > "$OVERLAP/home/.claude/projects/-workspace-repo/sess-x.jsonl"
echo '{"s":1}' > "$OVERLAP/home/.claude/projects/-workspace-repo-api-server/sid-srv.jsonl"
printf '{"repos":{"api":{"sessionId":"sid-api","calls":[]},"api-server":{"sessionId":"sid-srv","calls":[]}},"active":{}}' \
  > "$OVERLAP/rs/state.json"
set +e
(
  export HOME="$OVERLAP/home" TMPDIR="$OVERLAP/tmp"
  REPOS_JSON='[{"name":"api","local_path":"/workspace/repo/api"},{"name":"api-server","local_path":"/workspace/repo/api-server"}]'
  repo_sessions_park_bundle /workspace/repo sess-x "$OVERLAP/rs" "$OVERLAP/out.tar.gz"
) >/dev/null 2>&1
OVERLAP_RC=$?
set -e
tar -xzf "$OVERLAP/out.tar.gz" -C "$OVERLAP/x" 2>/dev/null || true
[ "$OVERLAP_RC" -eq 0 ] \
  && jq -e '.repos.api.sessionId == null and .repos["api-server"].sessionId == "sid-srv"' "$OVERLAP/x/state.json" >/dev/null 2>&1 \
  && ok "park_bundle clears a left-out repo whose name is inside a packed one's" \
  || fail "park_bundle clears a left-out repo whose name is inside a packed one's (rc=$OVERLAP_RC, $(cat "$OVERLAP/x/state.json" 2>/dev/null))"

# --- Test 46: a bundle restores each transcript under its encoded project dir ---
make_bundle() {
  # $1 = output .tar.gz, $2 = staging dir; every top-level entry becomes a member
  local entries
  entries=$(cd "$2" && ls -A)
  # shellcheck disable=SC2086
  (cd "$2" && COPYFILE_DISABLE=1 tar -czf "$1" $entries)
}
BUNDLE_STAGE="$TESTDIR/bundle_stage"
mkdir -p "$BUNDLE_STAGE/root" "$BUNDLE_STAGE/repos/alpha" "$BUNDLE_STAGE/repos/beta"
echo '{"line":"root"}' > "$BUNDLE_STAGE/root/sess-root.jsonl"
echo '{"line":"alpha"}' > "$BUNDLE_STAGE/repos/alpha/sid-alpha.jsonl"
echo '{"line":"beta"}' > "$BUNDLE_STAGE/repos/beta/sid-beta.jsonl"
printf '{"repos":{"alpha":{"sessionId":"sid-alpha","calls":[]},"beta":{"sessionId":"sid-beta","calls":[]}},"active":{}}' \
  > "$BUNDLE_STAGE/state.json"
GOOD_BUNDLE="$TESTDIR/good_bundle.tar.gz"
make_bundle "$GOOD_BUNDLE" "$BUNDLE_STAGE"
BAD_STAGE="$TESTDIR/bad_stage"
cp -R "$BUNDLE_STAGE" "$BAD_STAGE"
mkdir -p "$BAD_STAGE/other"
echo '{}' > "$BAD_STAGE/other/x.jsonl"
BAD_BUNDLE="$TESTDIR/bad_bundle.tar.gz"
make_bundle "$BAD_BUNDLE" "$BAD_STAGE"
NOROOT_STAGE="$TESTDIR/noroot_stage"
cp -R "$BUNDLE_STAGE" "$NOROOT_STAGE"
rm -rf "$NOROOT_STAGE/root"
NOROOT_BUNDLE="$TESTDIR/noroot_bundle.tar.gz"
make_bundle "$NOROOT_BUNDLE" "$NOROOT_STAGE"
# The root transcript under another session id than the one the callback named.
WRONGROOT_STAGE="$TESTDIR/wrongroot_stage"
cp -R "$BUNDLE_STAGE" "$WRONGROOT_STAGE"
mv "$WRONGROOT_STAGE/root/sess-root.jsonl" "$WRONGROOT_STAGE/root/sess-other.jsonl"
WRONGROOT_BUNDLE="$TESTDIR/wrongroot_bundle.tar.gz"
make_bundle "$WRONGROOT_BUNDLE" "$WRONGROOT_STAGE"
# A link member, at the root or under a repo, would make the restore copy in whatever
# local file it points at. tar stores the link itself, not its target.
LINK_STAGE="$TESTDIR/link_stage"
cp -R "$BUNDLE_STAGE" "$LINK_STAGE"
ln -sf /etc/hosts "$LINK_STAGE/root/sess-root.jsonl"
LINK_BUNDLE="$TESTDIR/link_bundle.tar.gz"
make_bundle "$LINK_BUNDLE" "$LINK_STAGE"
REPOLINK_STAGE="$TESTDIR/repolink_stage"
cp -R "$BUNDLE_STAGE" "$REPOLINK_STAGE"
ln -sf /etc/hosts "$REPOLINK_STAGE/repos/alpha/sid-alpha.jsonl"
REPOLINK_BUNDLE="$TESTDIR/repolink_bundle.tar.gz"
make_bundle "$REPOLINK_BUNDLE" "$REPOLINK_STAGE"
CORRUPT_BUNDLE="$TESTDIR/corrupt_bundle.tar.gz"
echo 'not a tarball' > "$CORRUPT_BUNDLE"
LEGACY_JSONL="$TESTDIR/legacy.jsonl"
echo '{"line":"legacy"}' > "$LEGACY_JSONL"

build_bundle_resume_harness() {
  # $1 = tag, $2 = fixture the stubbed GET returns, $3 = parked object path, $4 = REPOS_JSON
  local home_dir="$TESTDIR/bundle_resume_$1"
  mkdir -p "$home_dir/rs" "$home_dir/tmp"
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$RS_LIB"
    printf 'export HOME=%q TMPDIR=%q\n' "$home_dir" "$home_dir/tmp"
    printf 'CALL_LOG=%q\n' "$home_dir/calls.log"
    echo 'REPO_SESSIONS=true'
    echo 'RS_MODE=multi'
    echo 'CLAUDE_CWD=/workspace/repo'
    printf 'REPO_SESSIONS_DIR=%q\n' "$home_dir/rs"
    printf 'REPOS_JSON=%q\n' "$4"
    echo 'RESUME_SESSION_ID=sess-root'
    printf 'RESUME_SESSION_PATH=%q\n' "$3"
    printf 'FIXTURE=%q\n' "$2"
    echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = get ]; then cp "$FIXTURE" "$3"; return 0; fi; echo "SIZE:$(wc -c < "$2" | tr -d " ")" >> "$CALL_LOG"; return 0; }'
    awk '/^  # --- Quota resume:/{f=1} /^  # Attempt 1:/{f=0} f' "$ENTRYPOINT" \
      | sed "s#/tmp/session_restore.tar.gz#$home_dir/session_restore.tar.gz#"
    # The cut includes the multi-mode progress tail, which would hold this script's
    # output pipe open forever.
    echo 'if [ -n "${RS_TAIL_PID:-}" ]; then kill "$RS_TAIL_PID" 2>/dev/null || true; fi'
    echo 'echo "RESUME_BLOCK_SENTINEL"'
    echo 'echo "RESUME_SESSION_ID_RESULT:${RESUME_SESSION_ID}"'
  }
}

run_bundle_resume() {
  BR_HOME="$TESTDIR/bundle_resume_$1"
  BR_PROJ="$BR_HOME/.claude/projects"
  build_bundle_resume_harness "$@" > "$TESTDIR/bundle_resume_$1.sh"
  : > "$BR_HOME/calls.log"
  set +e
  BR_OUT=$(bash "$TESTDIR/bundle_resume_$1.sh" 2>&1)
  BR_RC=$?
  set -e
  BR_CALLS=$(cat "$BR_HOME/calls.log")
}

TGZ_PATH="acme/runs/r1/e1/session/sess-root.tar.gz"
run_bundle_resume restore_bundle "$GOOD_BUNDLE" "$TGZ_PATH" "$RS_REPOS_JSON"
if [ "$BR_RC" -eq 0 ] && grep -qx 'RESUME_SESSION_ID_RESULT:sess-root' <<< "$BR_OUT" \
    && grep -qF '"root"' "$BR_PROJ/-workspace-repo/sess-root.jsonl" 2>/dev/null \
    && grep -qF '"alpha"' "$BR_PROJ/-workspace-repo-alpha/sid-alpha.jsonl" 2>/dev/null \
    && grep -qF '"beta"' "$BR_PROJ/-workspace-repo-beta/sid-beta.jsonl" 2>/dev/null \
    && jq -e '.repos.alpha.sessionId == "sid-alpha"' "$BR_HOME/rs/state.json" >/dev/null 2>&1; then
  ok "bundle restore puts transcripts under their encoded project dirs"
else
  fail "bundle restore puts transcripts under their encoded project dirs (rc=$BR_RC, got: $BR_OUT, files: $(cd "$BR_HOME" && find . -type f | tr '\n' ' '))"
fi
if grep -qxF "artifact put /tmp/empty_session $TGZ_PATH" <<< "$BR_CALLS" && grep -qx 'SIZE:0' <<< "$BR_CALLS"; then
  ok "bundle restore clears the parked object once"
else
  fail "bundle restore clears the parked object once (calls: $BR_CALLS)"
fi
[ -z "$(ls -A "$BR_HOME/tmp" 2>/dev/null)" ] && [ ! -e "$BR_HOME/session_restore.tar.gz" ] \
  && ok "bundle restore leaves no temp files or downloaded bundle behind" \
  || fail "bundle restore leaves no temp files or downloaded bundle behind ($(ls -A "$BR_HOME/tmp" "$BR_HOME"))"

run_bundle_resume unknown_repo "$GOOD_BUNDLE" "$TGZ_PATH" '[{"name":"alpha","local_path":"/workspace/repo/alpha"}]'
if [ "$BR_RC" -eq 0 ] && grep -qx 'RESUME_SESSION_ID_RESULT:sess-root' <<< "$BR_OUT" \
    && [ -f "$BR_PROJ/-workspace-repo-alpha/sid-alpha.jsonl" ] \
    && [ ! -e "$BR_PROJ/-workspace-repo-beta" ] \
    && grep -q 'WARNING:.*beta' <<< "$BR_OUT"; then
  ok "bundle restore skips a repo this run does not have"
else
  fail "bundle restore skips a repo this run does not have (rc=$BR_RC, got: $BR_OUT)"
fi

# Each of these was fetched but cannot be restored. Nothing will read the object again, and it
# may hold what redaction missed, so it is cleared like a restored one. Nothing of it is
# restored either, the repo sessions and state.json included.
for BR_CASE in "bad_member:$BAD_BUNDLE" "no_root:$NOROOT_BUNDLE" "wrong_root:$WRONGROOT_BUNDLE" \
    "link:$LINK_BUNDLE" "repo_link:$REPOLINK_BUNDLE" "corrupt:$CORRUPT_BUNDLE"; do
  run_bundle_resume "${BR_CASE%%:*}" "${BR_CASE#*:}" "$TGZ_PATH" "$RS_REPOS_JSON"
  if [ "$BR_RC" -eq 0 ] && grep -q 'RESUME_BLOCK_SENTINEL' <<< "$BR_OUT" \
      && grep -qx 'RESUME_SESSION_ID_RESULT:' <<< "$BR_OUT" \
      && grep -qF 'could not restore the parked session; starting fresh' <<< "$BR_OUT" \
      && [ "$(grep -c '^artifact put' <<< "$BR_CALLS")" = 1 ] \
      && grep -qxF "artifact put /tmp/empty_session $TGZ_PATH" <<< "$BR_CALLS" && grep -qx 'SIZE:0' <<< "$BR_CALLS" \
      && [ -z "$(find "$BR_HOME/.claude" -type f 2>/dev/null)" ] \
      && [ ! -e "$BR_HOME/rs/state.json" ] \
      && [ ! -e "$BR_HOME/session_restore.tar.gz" ] \
      && [ -z "$(ls -A "$BR_HOME/tmp" 2>/dev/null)" ]; then
    ok "bundle restore falls back to a fresh run and clears the object: ${BR_CASE%%:*}"
  else
    fail "bundle restore falls back to a fresh run and clears the object: ${BR_CASE%%:*} (rc=$BR_RC, got: $BR_OUT, calls: $BR_CALLS, files: $(cd "$BR_HOME" && find . -type f | tr '\n' ' '))"
  fi
done

# A bundle that never arrived was never read, so there is nothing to clear.
build_bundle_resume_harness get_fails "$GOOD_BUNDLE" "$TGZ_PATH" "$RS_REPOS_JSON" \
  | sed 's#if \[ "\$1" = get \]; then cp "\$FIXTURE" "\$3"; return 0; fi#if [ "$1" = get ]; then echo "presign refused" >\&2; return 1; fi#' \
  > "$TESTDIR/bundle_resume_get_fails.sh"
: > "$TESTDIR/bundle_resume_get_fails/calls.log"
BR_RC=0
BR_OUT=$(bash "$TESTDIR/bundle_resume_get_fails.sh" 2>&1) || BR_RC=$?
if [ "$BR_RC" -eq 0 ] && grep -qx 'RESUME_SESSION_ID_RESULT:' <<< "$BR_OUT" \
    && grep -qF 'starting fresh (presign refused)' <<< "$BR_OUT" \
    && grep -q '^artifact get' "$TESTDIR/bundle_resume_get_fails/calls.log" \
    && ! grep -q '^artifact put' "$TESTDIR/bundle_resume_get_fails/calls.log"; then
  ok "a bundle that could not be fetched is not cleared"
else
  fail "a bundle that could not be fetched is not cleared (rc=$BR_RC, got: $BR_OUT, calls: $(cat "$TESTDIR/bundle_resume_get_fails/calls.log"))"
fi

# Names tar would refuse to create, so the member check is exercised directly.
MEMBER_OK=yes
for M in state.json root/ root/sess.jsonl repos/ repos/alpha/ repos/alpha/sid.jsonl; do
  _repo_sessions_bundle_member_ok "$M" 2>/dev/null || { MEMBER_OK="no ($M refused)"; break; }
done
for M in /etc/passwd ../x root/../x root/.. root/sub/x repos/../x repos/alpha/../../x repos/alpha \
    repos/a/b/c ./root/x other/x .. ''; do
  if _repo_sessions_bundle_member_ok "$M" 2>/dev/null; then MEMBER_OK="no ($M accepted)"; break; fi
done
[ "$MEMBER_OK" = yes ] \
  && ok "bundle member check admits only root/, repos/<name>/ and state.json" \
  || fail "bundle member check admits only root/, repos/<name>/ and state.json: $MEMBER_OK"

# --- Test 47: a legacy .jsonl park still restores in repo-sessions mode ---
run_bundle_resume legacy "$LEGACY_JSONL" "acme/runs/r1/e1/session/sess-root.jsonl" "$RS_REPOS_JSON"
if [ "$BR_RC" -eq 0 ] && grep -qx 'RESUME_SESSION_ID_RESULT:sess-root' <<< "$BR_OUT" \
    && grep -qF '"legacy"' "$BR_PROJ/-workspace-repo/sess-root.jsonl" 2>/dev/null \
    && [ ! -e "$BR_HOME/rs/state.json" ] \
    && grep -qxF "artifact put /tmp/empty_session acme/runs/r1/e1/session/sess-root.jsonl" <<< "$BR_CALLS"; then
  ok "legacy jsonl park restores in repo-sessions mode"
else
  fail "legacy jsonl park restores in repo-sessions mode (rc=$BR_RC, got: $BR_OUT, calls: $BR_CALLS)"
fi

# --- Test 48: a run with no repo restores its parked session where claude runs ---
# Step 3b, the AI path's cd and the resume block, cut by marker and run in order with
# /workspace standing in a temp dir: claude keys its transcripts on the folder it runs
# in, so the restore must land under that folder's project directory.
NR_WS="$(cd "$TESTDIR" && pwd -P)/norepo_ws"
# The lib names /workspace/repo too: left as it is, a real /workspace/repo (any agent pod) would
# stand in for the clone this run doesn't have.
sed "s#/workspace#$NR_WS#g" "$RS_LIB" > "$TESTDIR/norepo-lib.sh"
build_norepo_resume_harness() {
  # $1 = REPO_SESSIONS, $2 = HOME, $3 = call log
  echo 'set -euo pipefail'
  printf 'source %q\n' "$TESTDIR/norepo-lib.sh"
  printf 'export HOME=%q\n' "$2"
  printf 'CALL_LOG=%q\n' "$3"
  printf 'REPO_SESSIONS=%q\n' "$1"
  echo 'REPOS_JSON=""'
  echo 'RESUME_SESSION_ID=sess-norepo'
  echo 'RESUME_SESSION_PATH=acme/runs/r1/e1/session/sess-norepo.jsonl'
  echo 'fail_node_before_run() { echo "FAIL_NODE:$1"; exit 1; }'
  echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = get ]; then printf stub > "$3"; fi; return 0; }'
  # The image's WORKDIR, which a run with no repo never leaves.
  printf 'cd %q\n' "$NR_WS"
  {
    awk '/^# --- Step 3b:/{f=1} /^export HEARTBEAT_URL=/{f=0} f' "$ENTRYPOINT"
    awk '/^  # CLAUDE_CWD \(Step 3b\)/{f=1} /^  # Refresh GitHub token/{f=0} f' "$ENTRYPOINT"
    awk '/^  # --- Quota resume:/{f=1} /^  # Attempt 1:/{f=0} f' "$ENTRYPOINT"
  } | sed "s#/workspace#$NR_WS#g"
  echo 'echo "CLAUDE_RUNS_IN:$(pwd -P)"'
  echo 'echo "RESUME_SESSION_ID_RESULT:${RESUME_SESSION_ID}"'
}
for NR_FLAG in false true; do
  NR_HOME="$TESTDIR/norepo_home_$NR_FLAG"
  rm -rf "$NR_WS"
  mkdir -p "$NR_WS" "$NR_HOME"
  : > "$TESTDIR/norepo_calls.log"
  build_norepo_resume_harness "$NR_FLAG" "$NR_HOME" "$TESTDIR/norepo_calls.log" > "$TESTDIR/norepo_resume.sh"
  NR_RC=0
  NR_OUT=$(bash "$TESTDIR/norepo_resume.sh" 2>&1) || NR_RC=$?
  NR_RUNS_IN=$(sed -n 's/^CLAUDE_RUNS_IN://p' <<< "$NR_OUT")
  NR_EXPECT="$(HOME="$NR_HOME" repo_sessions_project_dir "$NR_WS")/sess-norepo.jsonl"
  if [ "$NR_RC" -eq 0 ] && [ "$NR_RUNS_IN" = "$NR_WS" ] && [ -f "$NR_EXPECT" ] \
      && grep -qx 'RESUME_SESSION_ID_RESULT:sess-norepo' <<< "$NR_OUT"; then
    ok "a run with no repo restores its session where claude runs (repo_sessions=$NR_FLAG)"
  else
    fail "a run with no repo restores its session where claude runs (repo_sessions=$NR_FLAG; rc=$NR_RC, want $NR_EXPECT, got: $NR_OUT, files: $(cd "$NR_HOME" && find . -type f | tr '\n' ' '))"
  fi
done

# --- Test 49: the adapter's export-session and import-session ---
# The adapter halves of Tests 26-27, 31, 45-48: run as the driver runs them, through the
# subcommands, with the request that prepare saved.
ADAPTER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/agent-runtime-claude-code"

ad_setup() {
  # $1 = tag, $2 = repo_sessions flag, $3 = repos JSON. Sets AD_H (HOME), AD_ST (state), AD_WS, AD_OUT.
  AD_H="$TESTDIR/ad_$1/home"; AD_ST="$TESTDIR/ad_$1/state"; AD_WS="$TESTDIR/ad_$1/ws"; AD_OUT="$(cd "$TESTDIR" && pwd -P)/ad_$1/park"
  rm -rf "$TESTDIR/ad_$1"
  mkdir -p "$AD_H" "$AD_ST" "$AD_WS" "$AD_H/tmp"
  jq -n --arg ws "$AD_WS" --arg rs "$TESTDIR/ad_$1/run" --argjson flag "$2" --argjson repos "$3" '{
    prompt: "p", system_prompt_file: "/tmp/sp.md", tier: "deep", effort: "", max_turns: 10,
    workdir: $ws, extra_dirs: [], repos: $repos, resume_session: null, repo_sessions: $flag,
    result_file: ($rs + "/result.json"), progress_file: ($rs + "/progress.jsonl")}' > "$AD_ST/node-request.json"
  AD_BIN="$TESTDIR/ad_$1/bin"; mkdir -p "$AD_BIN"
  printf '#!/bin/bash\necho gh-token\n' > "$AD_BIN/fetch-github-token"; chmod +x "$AD_BIN/fetch-github-token"
}
ad_failing_token() {
  printf '#!/bin/bash\necho "token endpoint unreachable" >&2\nexit 1\n' > "$AD_BIN/fetch-github-token"
}
ad_run() { # subcommand args...; sets AD_RC AD_STDOUT AD_STDERR, never fails the script
  AD_RC=0
  AD_STDOUT=$(cd "${AD_CD:-$PWD}" && env -u CLAUDE_CODE_OAUTH_TOKEN HOME="$AD_H" TMPDIR="$AD_H/tmp" PATH="$AD_BIN:$PATH" CLAUDE_RT_STATE="$AD_ST" \
    ${AD_ENV:+$AD_ENV} bash "$ADAPTER" "$@" 2>"$TESTDIR/ad_stderr") || AD_RC=$?
  AD_STDERR=$(cat "$TESTDIR/ad_stderr")
}
ad_check() { # name, condition-exit-status
  if [ "$2" -eq 0 ]; then ok "$1"; else fail "$1 (rc=$AD_RC, stdout: $AD_STDOUT, stderr: $AD_STDERR)"; fi
}
AD_ENV=""
AD_CD=""

# Flag off: the dir is discovered (a decoy sorts first and holds nothing) and only the redacted copy is written.
ad_setup off false null
mkdir -p "$AD_H/.claude/projects/-a-decoy" "$AD_H/.claude/projects/proj1"
printf '{"t":"%s %s"}\n' "ghs_FAKEFAKEFAKEFAKEFAKEFAKE0000" "gh-token" > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_run export-session --session s1 --out-dir "$AD_OUT"
# The decoy is the first directory, so a run that found no transcript there parks nothing; proj1 holds it.
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -q 'no transcript at' <<< "$AD_STDERR" && grep -q 'project directories found' <<< "$AD_STDERR" \
  && grep -qF -- 'proj1' <<< "$AD_STDERR" && grep -qF -- '-a-decoy' <<< "$AD_STDERR"
ad_check "export: the first of several project dirs is the one used, and the warning names the others" $?
rmdir "$AD_H/.claude/projects/-a-decoy"
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$AD_OUT/s1.jsonl" ] && [ -f "$AD_OUT/s1.jsonl" ] \
  && ! grep -qF 'ghs_FAKE' "$AD_OUT/s1.jsonl" && ! grep -qF 'gh-token' "$AD_OUT/s1.jsonl" \
  && grep -qF '[redacted-github-token]' "$AD_OUT/s1.jsonl" && [ -z "$AD_STDERR" ] \
  && [ "$(ls "$AD_OUT")" = "s1.jsonl" ]
ad_check "export: discovers the dir, writes only the redacted copy, prints only its path" $?

# Two project dirs where the transcript is in the first: the park still succeeds and the second is named.
ad_setup two false null
mkdir -p "$AD_H/.claude/projects/proj1" "$AD_H/.claude/projects/proj2"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$AD_OUT/s1.jsonl" ] && [ -f "$AD_OUT/s1.jsonl" ] \
  && grep -q '2 Claude project directories found' <<< "$AD_STDERR" && grep -qF -- 'proj2' <<< "$AD_STDERR"
ad_check "export: several project dirs still park, with the second named in a warning" $?

# The out dir does not exist yet, and a failed mkdir exits 1 with nothing on stdout.
ad_setup mkd false null
mkdir -p "$AD_H/.claude/projects/proj1"; echo '{}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
: > "$TESTDIR/ad_mkd/blocker"
printf '#!/bin/bash\ntouch %q\necho gh-token\n' "$TESTDIR/ad_mkd/token_fetched" > "$AD_BIN/fetch-github-token"
ad_run export-session --session s1 --out-dir "$TESTDIR/ad_mkd/blocker/park"
# The token fetch never ran and no pack was tried, so the mkdir is what failed.
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && [ ! -e "$TESTDIR/ad_mkd/token_fetched" ] \
  && ! grep -q 'could not pack\|GitHub token' <<< "$AD_STDERR"
ad_check "export: an out dir that cannot be created exits 1 with empty stdout" $?

# Failure modes: each exits 1 (or continues, for the token) with an empty or path-only stdout.
ad_setup nosess false null
mkdir -p "$AD_H/.claude/projects/proj1"
ad_run export-session --session "" --out-dir "$AD_OUT"
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -qF 'the quota hit carries no Claude session id; parking without one, the retry will start fresh' <<< "$AD_STDERR"
ad_check "export: no session id exits 1 with today's warning" $?
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -q 'WARNING: no transcript at .*s1.jsonl; the retry will start fresh' <<< "$AD_STDERR"
ad_check "export: no transcript exits 1 with a warning" $?
rm -rf "$AD_H/.claude"
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -q 'no transcript' <<< "$AD_STDERR"
ad_check "export: no projects dir at all exits 1 without aborting" $?

ad_setup tokfail false null
mkdir -p "$AD_H/.claude/projects/proj1"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_failing_token
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$AD_OUT/s1.jsonl" ] \
  && grep -qF 'WARNING: could not fetch a GitHub token for redaction, continuing without it (token endpoint unreachable' <<< "$AD_STDERR"
ad_check "export: a failed token fetch warns with the excerpt and still parks" $?

# redact_transcript failing (sourced, stubbed): exit 1, nothing on stdout, no partial file left.
ad_setup redfail false null
mkdir -p "$AD_H/.claude/projects/proj1"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
AD_RC=0
AD_STDOUT=$(
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH"
  # shellcheck source=/dev/null
  source "$ADAPTER"
  redact_transcript() { echo partial > "$2"; return 1; }
  claude_rt_export_session s1 "$AD_OUT" 2>"$TESTDIR/ad_stderr"
) || AD_RC=$?
AD_STDERR=$(cat "$TESTDIR/ad_stderr")
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -qF 'could not pack the session transcript' <<< "$AD_STDERR" && [ -z "$(ls -A "$AD_OUT")" ]
ad_check "export: a failed redaction exits 1, prints nothing and leaves no file" $?

# Flag on with no repo: the mode is off and claude ran in /workspace, but the adapter's cwd is the workdir.
ad_setup noRepos true '[]'
mkdir -p "$AD_H/.claude/projects/proj1"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_run export-session --session s1 --out-dir "$AD_OUT"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$AD_OUT/s1.jsonl" ]
ad_check "export: flag on without repos parks the plain jsonl" $?

# token_scope: the function sees the token, a child does not. Sourced, with redact_transcript stubbed.
ad_setup scope false null
mkdir -p "$AD_H/.claude/projects/proj1"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
SCOPE_OUT=$(
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH"
  # shellcheck source=/dev/null
  source "$ADAPTER"
  redact_transcript() {
    echo "FUNC_SEES:${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"
    echo "CHILD_SEES:$(bash -c 'printf %s "${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"')"
    cp "$1" "$2"
  }
  claude_rt_export_session s1 "$AD_OUT"
  echo "AFTER:${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"
) || true
if grep -qx 'FUNC_SEES:gh-token' <<< "$SCOPE_OUT" && grep -qx 'CHILD_SEES:<unset>' <<< "$SCOPE_OUT" \
    && grep -qx 'AFTER:<unset>' <<< "$SCOPE_OUT"; then
  ok "export: the redaction token reaches the function, not its children, and is gone after"
else
  fail "export: the redaction token reaches the function, not its children, and is gone after (got: $SCOPE_OUT)"
fi

# The name already in the caller's environment: a plain local would keep the export attribute.
ENVSCOPE_OUT=$(
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH" GITHUB_TOKEN_FOR_REDACTION=from-env
  # shellcheck source=/dev/null
  source "$ADAPTER"
  redact_transcript() {
    echo "FUNC_SEES:${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"
    echo "CHILD_SEES:$(bash -c 'printf %s "${GITHUB_TOKEN_FOR_REDACTION:-<unset>}"')"
    cp "$1" "$2"
  }
  claude_rt_export_session s1 "$AD_OUT"
) || true
if grep -qx 'FUNC_SEES:gh-token' <<< "$ENVSCOPE_OUT" && ! grep -qx 'CHILD_SEES:gh-token' <<< "$ENVSCOPE_OUT"; then
  ok "export: a token name already in the environment does not carry the fetched token to children"
else
  fail "export: a token name already in the environment does not carry the fetched token to children (got: $ENVSCOPE_OUT)"
fi

# The neutral env: only JOB_SECRET reaches the adapter, and it still never reaches the parked copy.
ad_setup neutral false null
mkdir -p "$AD_H/.claude/projects/proj1"
printf '{"type":"x","t":"js-secret-123 ghp_%s"}\n' "$(printf 'A%.0s' {1..20})" > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_failing_token
AD_ENV="JOB_SECRET=js-secret-123 CHORUSKUBE_MODEL_BASE_URL=http://w/n"
ad_run export-session --session s1 --out-dir "$AD_OUT"
AD_ENV=""
[ "$AD_RC" -eq 0 ] && ! grep -F js-secret-123 "$AD_STDOUT" >/dev/null 2>&1 \
  && ! grep -qF js-secret-123 "$AD_OUT/s1.jsonl" && ! grep -qF ghp_AAAA "$AD_OUT/s1.jsonl" \
  && ! grep -qF js-secret-123 <<< "$AD_STDERR"
ad_check "export: with the neutral env the stand-in and token shapes are redacted" $?

# A relative --out-dir comes back as an absolute path.
ad_setup rel false null
mkdir -p "$AD_H/.claude/projects/proj1" "$TESTDIR/ad_rel/cwd"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
AD_CD="$TESTDIR/ad_rel/cwd" ad_run export-session --session s1 --out-dir rel/park
AD_CD=""
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$(cd "$TESTDIR/ad_rel/cwd" && pwd -P)/rel/park/s1.jsonl" ] && [ -f "$AD_STDOUT" ]
ad_check "export: a relative --out-dir prints an absolute path" $?

# Repo-sessions mode: one bundle carrying every session, redacted, in place of a jsonl.
ad_repos_two() { jq -cn --arg a "$TESTDIR/ad_$1/ws/alpha" --arg b "$TESTDIR/ad_$1/ws/beta" '[{name:"alpha",local_path:$a},{name:"beta",local_path:$b}]'; }
ad_setup bun true "$(ad_repos_two bun)"
mkdir -p "$TESTDIR/ad_bun/ws/alpha" "$TESTDIR/ad_bun/ws/beta" "$TESTDIR/ad_bun/run/repo-sessions"
BUN_PROJ() { HOME="$AD_H" repo_sessions_project_dir "$1"; }
mkdir -p "$(BUN_PROJ "$AD_WS")" "$(BUN_PROJ "$AD_WS/alpha")" "$(BUN_PROJ "$AD_WS/beta")"
# Sorts first: an export that still discovered one directory would pick this one.
mkdir -p "$AD_H/.claude/projects/-a-decoy"
write_secret_transcript "$(BUN_PROJ "$AD_WS")/sess-root.jsonl" root
write_secret_transcript "$(BUN_PROJ "$AD_WS/alpha")/sid-alpha.jsonl" alpha
write_secret_transcript "$(BUN_PROJ "$AD_WS/beta")/sid-beta.jsonl" beta
printf '{"repos":{"alpha":{"sessionId":"sid-alpha","calls":[]},"beta":{"sessionId":"sid-beta","calls":[]}},"active":{"alpha":4242}}' \
  > "$TESTDIR/ad_bun/run/repo-sessions/state.json"
# Multi mode runs claude in the request's workdir, which is also where the bundle is cut from.
ad_bundle_run() { AD_ENV="CLAUDE_CODE_OAUTH_TOKEN=$FAKE_OAUTH" ad_run "$@"; AD_ENV=""; }
ad_bundle_run export-session --session sess-root --out-dir "$AD_OUT"
BUN_MEMBERS=$(tar -tzf "$AD_OUT/sess-root.tar.gz" 2>/dev/null | grep -v '/$' | sort | tr '\n' ' ' || true)
mkdir -p "$TESTDIR/ad_bun/x"; tar -xzf "$AD_OUT/sess-root.tar.gz" -C "$TESTDIR/ad_bun/x" 2>/dev/null || true
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$AD_OUT/sess-root.tar.gz" ] \
  && [ "$BUN_MEMBERS" = "repos/alpha/sid-alpha.jsonl repos/beta/sid-beta.jsonl root/sess-root.jsonl state.json " ] \
  && ! grep -rqF 'ghs_' "$TESTDIR/ad_bun/x" && ! grep -rqF 'ghp_' "$TESTDIR/ad_bun/x" && ! grep -rqF "$FAKE_OAUTH" "$TESTDIR/ad_bun/x" \
  && grep -qF '[redacted-github-token]' "$TESTDIR/ad_bun/x/root/sess-root.jsonl" \
  && grep -qF '[redacted-github-token]' "$TESTDIR/ad_bun/x/repos/alpha/sid-alpha.jsonl" \
  && grep -qF '[redacted-oauth-token]' "$TESTDIR/ad_bun/x/repos/beta/sid-beta.jsonl" \
  && jq -e '.active == {} and .repos.alpha.sessionId == "sid-alpha" and .repos.beta.sessionId == "sid-beta"' "$TESTDIR/ad_bun/x/state.json" >/dev/null \
  && ! grep -q 'project directories found' <<< "$AD_STDERR" && [ -z "$(ls -A "$AD_H/tmp")" ] \
  && [ "$(ls "$AD_OUT")" = "sess-root.tar.gz" ]
ad_check "export: repo-sessions mode writes one redacted bundle, with no discovery and no temp files" $?

# A repo whose transcript is missing is left out with a warning, and its session id goes too.
rm -f "$(BUN_PROJ "$AD_WS/beta")/sid-beta.jsonl"
rm -rf "$AD_OUT"
ad_bundle_run export-session --session sess-root --out-dir "$AD_OUT"
rm -rf "$TESTDIR/ad_bun/y"; mkdir -p "$TESTDIR/ad_bun/y"; tar -xzf "$AD_OUT/sess-root.tar.gz" -C "$TESTDIR/ad_bun/y" 2>/dev/null || true
[ "$AD_RC" -eq 0 ] && grep -q 'WARNING:.*beta' <<< "$AD_STDERR" && [ ! -e "$TESTDIR/ad_bun/y/repos/beta" ] \
  && jq -e '.repos.beta.sessionId == null and .repos.alpha.sessionId == "sid-alpha"' "$TESTDIR/ad_bun/y/state.json" >/dev/null
ad_check "export: a repo with no transcript is skipped with a warning" $?

# No root transcript: nothing to park.
rm -f "$(BUN_PROJ "$AD_WS")/sess-root.jsonl"
rm -rf "$AD_OUT"
ad_bundle_run export-session --session sess-root --out-dir "$AD_OUT"
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -q 'WARNING:' <<< "$AD_STDERR" && [ -z "$(find "$AD_OUT" -type f)" ] \
  && [ -z "$(ls -A "$AD_H/tmp")" ]
ad_check "export: repo-sessions mode without a root transcript exits 1 and writes nothing" $?

# Import: a bundle restores under each encoded project dir; the stdout is exactly the resume prompt.
RESUME_PROMPT="Your previous session was paused because the Claude usage quota was exhausted. Quota has now reset. Continue exactly where you left off and finish the task."
ad_setup imp true "$(ad_repos_two imp)"
mkdir -p "$TESTDIR/ad_imp/ws/alpha" "$TESTDIR/ad_imp/ws/beta" "$TESTDIR/ad_imp/run"
ad_bundle_run import-session --session sess-root --in "$GOOD_BUNDLE"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$RESUME_PROMPT" ] \
  && grep -qF '"root"' "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS")/sess-root.jsonl" \
  && grep -qF '"alpha"' "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS/alpha")/sid-alpha.jsonl" \
  && grep -qF '"beta"' "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS/beta")/sid-beta.jsonl" \
  && jq -e '.repos.alpha.sessionId == "sid-alpha"' "$TESTDIR/ad_imp/run/repo-sessions/state.json" >/dev/null \
  && [ -z "$(ls -A "$AD_H/tmp")" ]
ad_check "import: a bundle restores each transcript and prints exactly the resume prompt" $?

# A bundle naming a repo this run does not have: that repo is skipped, the rest restores.
ad_setup imp_unknown true "$(jq -cn --arg a "$TESTDIR/ad_imp_unknown/ws/alpha" '[{name:"alpha",local_path:$a}]')"
mkdir -p "$TESTDIR/ad_imp_unknown/ws/alpha"
ad_bundle_run import-session --session sess-root --in "$GOOD_BUNDLE"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$RESUME_PROMPT" ] && grep -qF 'which this run does not have' <<< "$AD_STDERR" \
  && [ -f "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS/alpha")/sid-alpha.jsonl" ] \
  && [ ! -e "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS/beta")" ]
ad_check "import: a bundle naming a repo this run does not have skips it with a warning" $?

for IMP_CASE in "bad_member:$BAD_BUNDLE" "no_root:$NOROOT_BUNDLE" "wrong_root:$WRONGROOT_BUNDLE" \
    "link:$LINK_BUNDLE" "repo_link:$REPOLINK_BUNDLE" "corrupt:$CORRUPT_BUNDLE"; do
  ad_setup "imp_${IMP_CASE%%:*}" true "$(ad_repos_two "imp_${IMP_CASE%%:*}")"
  ad_bundle_run import-session --session sess-root --in "${IMP_CASE#*:}"
  [ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && [ -z "$(find "$AD_H/.claude" -type f 2>/dev/null)" ] && [ -z "$(ls -A "$AD_H/tmp")" ] \
    && [ ! -e "$TESTDIR/ad_imp_${IMP_CASE%%:*}/run/repo-sessions/state.json" ]
  ad_check "import: an unusable bundle exits 1 with empty stdout and restores nothing: ${IMP_CASE%%:*}" $?
done

# A legacy .jsonl park still restores in repo-sessions mode; state.json is left alone.
ad_setup legacy true "$(ad_repos_two legacy)"
ad_bundle_run import-session --session sess-root --in "$LEGACY_JSONL"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$RESUME_PROMPT" ] \
  && grep -qF '"legacy"' "$(HOME="$AD_H" repo_sessions_project_dir "$AD_WS")/sess-root.jsonl" \
  && [ ! -e "$TESTDIR/ad_legacy/run/repo-sessions/state.json" ]
ad_check "import: a legacy jsonl restores in repo-sessions mode" $?

# A run with no repo restores where claude_rt_run's cwd points, flag false and true.
for AD_FLAG in false true; do
  ad_setup "norepo_$AD_FLAG" "$AD_FLAG" null
  ad_run import-session --session sess-norepo --in "$LEGACY_JSONL"
  # What claude_rt_run would cd into: the cwd the sourced adapter derives from the same saved request.
  AD_RUNS_IN=$(CLAUDE_RT_STATE="$AD_ST" bash -c 'source "$0"; claude_rt_load_saved_request; claude_rt_cwd' "$ADAPTER")
  [ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$RESUME_PROMPT" ] && [ "$AD_RUNS_IN" = "$AD_WS" ] \
    && [ -f "$(HOME="$AD_H" repo_sessions_project_dir "$AD_RUNS_IN")/sess-norepo.jsonl" ]
  ad_check "import: a run with no repo restores where claude runs (repo_sessions=$AD_FLAG)" $?
done

# Argument checks and an unsafe session id.
ad_setup args false null
ad_run import-session --session ../x --in "$LEGACY_JSONL"
[ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ]
ad_check "import: a session id that is not one path component is refused" $?
ad_run export-session --session s1
[ "$AD_RC" -eq 64 ] && [ -z "$AD_STDOUT" ]
ad_check "export: missing --out-dir exits 64" $?
ad_run import-session --session s1
[ "$AD_RC" -eq 64 ] && [ -z "$AD_STDOUT" ]
ad_check "import: missing --in exits 64" $?

echo
echo "PASS: $PASS  FAIL: $FAIL"
[ "$FAIL" -eq 0 ]
