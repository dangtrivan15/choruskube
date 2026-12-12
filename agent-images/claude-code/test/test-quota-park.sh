#!/bin/bash
# Unit tests for quota-lib.sh, the adapter's park and resume, and the driver's quota handling.
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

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
ADAPTER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/agent-runtime-claude-code"

# --- Test 17: the adapter sources the library; the driver sources neither library ---
grep -q '^source "\$RT_DIR/quota-lib.sh"$' "$ADAPTER" \
  && ok "the adapter sources quota-lib.sh" || fail "the adapter sources quota-lib.sh"
grep -qE '(source|\.) .*(quota-lib|repo-session-lib)\.sh' "$ENTRYPOINT" \
  && fail "the driver sources neither library" || ok "the driver sources neither library"

# --- Test 18: a quota hit is detected off the result text ---
grep -qF 'reset=$(quota_reset_at "$CLAUDE_RESULT")' "$ADAPTER" \
  && ok "the adapter detects a quota hit off the result text" || fail "the adapter detects a quota hit off the result text"

# --- Test 19: every post-main retry loop is guarded on QUOTA_RESET_AT ---
# The reference failure spent all three attempts in 28 seconds because the
# artifact loop re-entered run_claude after the limit was already known.
GUARDED=$(grep -c 'z "\$QUOTA_RESET_AT" \] && \[ \$ATTEMPT -lt \$MAX_RETRIES' "$ENTRYPOINT" || true)
[ "$GUARDED" -eq 4 ] \
  && ok "all four retry loops guarded" || fail "all four retry loops guarded (found $GUARDED of 4)"

# --- Test 20: the quota reason is not overwritten by a later branch ---
# The runtime names the reason; the driver adds when the park resumes.
grep -qF 'RT_ERROR="Claude quota exhausted"' "$ADAPTER" \
  && ok "the adapter names the quota as the reason" || fail "the adapter names the quota as the reason"
grep -qF 'ERROR_MESSAGE="${AGENT_ERROR:-quota exhausted}; resuming at' "$ENTRYPOINT" \
  && ok "the driver composes the runtime's reason with the resume time" || fail "the driver composes the runtime's reason with the resume time"
grep -q 'if \[ -z "\$QUOTA_RESET_AT" \] && \[ -n "\$MISSING_FILES" \]' "$ENTRYPOINT" \
  && ok "artifact branch cannot overwrite the quota reason" \
  || fail "artifact branch cannot overwrite the quota reason"

# --- Test 21: the library ships in the image ---
grep -q '^COPY --chmod=0755 quota-lib.sh /usr/local/bin/quota-lib.sh$' "$(dirname "${BASH_SOURCE[0]}")/../Dockerfile" \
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
# Structural counterpart to Tests 23/24: Test 18 only greps the call's prefix, so it would
# still pass with the adapter's trailing `|| reset=""` deleted.
grep -qF 'reset=$(quota_reset_at "$CLAUDE_RESULT") || reset=""' "$ADAPTER" \
  && ok "quota_reset_at call site keeps its errexit fallback" \
  || fail "quota_reset_at call site keeps its errexit fallback"

# --- Test 26: the transcript directory is discovered, not reconstructed ---
grep -qF 'dirs=$(ls -d "$HOME"/.claude/projects/*/' "$ADAPTER" \
  && ok "transcript directory is discovered" || fail "transcript directory is discovered"

# --- Test 27: the uploaded copy is the redacted one, never the original ---
# The adapter redacts into the file it exports; the driver uploads exactly that file.
grep -qF 'redact_transcript "$src" "$out"' "$ADAPTER" \
  && ok "transcript is redacted into the exported file" || fail "transcript is redacted into the exported file"
grep -qF 'artifact put "$SESSION_FILE" "$SESSION_ARTIFACT_PATH"' "$ENTRYPOINT" \
  && ok "the exported (redacted) copy is what is uploaded" || fail "the exported (redacted) copy is what is uploaded"
grep -q 'artifact put' "$ADAPTER" \
  && fail "the adapter never uploads, so the raw transcript cannot be" || ok "the adapter never uploads, so the raw transcript cannot be"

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
  # $1 = QUOTA_RESET_AT, $2 = SESSION_ARTIFACT_PATH, $3 = AGENT_SESSION_ID,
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
    printf 'AGENT_SESSION_ID=%q\n' "$3"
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

# --- Test 31: the driver's park block survives every named failure mode, for real ---
# An unguarded failing command in the park block would abort the pod under `set -euo
# pipefail` before the callback is sent. The real `# --- Quota park:` block, cut by marker,
# runs against a stub runtime_export_session and artifact, once per mode; the adapter's own
# failure modes are Test 49's.
build_park_harness() {
  # $1 = scenario: ok (a .jsonl), ok_bundle (a .tar.gz), export_fails, export_silent,
  # no_session, upload_fails. $2 = the harness's dir.
  local scenario="$1" dir="$2" sess="sess-$1"
  [ "$scenario" = no_session ] && sess=""
  local ext=jsonl
  [ "$scenario" = ok_bundle ] && ext=tar.gz
  mkdir -p "$dir/rt"
  {
    echo 'set -euo pipefail'
    printf 'QUOTA_RESET_AT=%q\n' "1787230680"
    printf 'AGENT_SESSION_ID=%q\n' "$sess"
    printf 'AGENT_RUNTIME_DIR=%q\n' "$dir/rt"
    printf 'OUTPUT_PATH=%q\n' "acme/runs/run-1/exec-1/out/"
    printf 'CALL_LOG=%q\n' "$dir/calls.log"
    echo 'RESULT_STATUS=failed'
    echo 'RUNTIME=fake'
    case "$scenario" in
      export_fails) echo 'runtime_export_session() { echo "export $*" >> "$CALL_LOG"; echo "WARNING: no transcript" >&2; return 1; }' ;;
      export_silent) echo 'runtime_export_session() { echo "export $*" >> "$CALL_LOG"; return 0; }' ;;
      *) printf 'runtime_export_session() { echo "export $*" >> "$CALL_LOG"; mkdir -p "$2" && echo redacted > "$2/$1.%s" && echo "$2/$1.%s"; }\n' "$ext" "$ext" ;;
    esac
    if [ "$scenario" = upload_fails ]; then
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; echo "presign failed" >&2; return 1; }'
    else
      echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; [ "$1" = put ] && cp "$2" "$CALL_LOG.uploaded"; return 0; }'
    fi
    awk '/^# --- Quota park:/{f=1} /^# --- Step 5:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "PARK_BLOCK_SENTINEL"'
    echo 'echo "SESSION_ARTIFACT_PATH_RESULT:${SESSION_ARTIFACT_PATH}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
    echo '[ -e "$AGENT_RUNTIME_DIR/park" ] && echo "PARK_DIR_LEFT" || true'
  }
}

run_park_scenario() {
  local scenario="$1" expect_session="$2" dir="$TESTDIR/park_$1"
  rm -rf "$dir"; mkdir -p "$dir"; : > "$dir/calls.log"
  build_park_harness "$scenario" "$dir" > "$dir/park.sh"
  local out rc
  set +e
  out=$(bash "$dir/park.sh" 2>&1)
  rc=$?
  set -e
  PARK_SCENARIO_OUT="$out"
  PARK_CALLS=$(cat "$dir/calls.log")
  PARK_DIR="$dir"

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
    [ "$got_path" = "$expect_session" ] \
      && ok "SESSION_ARTIFACT_PATH names the exported file's object: $scenario" \
      || fail "SESSION_ARTIFACT_PATH names the exported file's object: $scenario (got '$got_path')"
  fi
  # Losing the session costs the resume, never the park.
  local got_status
  got_status=$(printf '%s\n' "$out" | sed -n 's/^RESULT_STATUS_RESULT://p')
  [ "$got_status" = "rate_limited" ] \
    && ok "the node still parks: $scenario" \
    || fail "the node still parks: $scenario (RESULT_STATUS='$got_status')"
  ! grep -qx 'PARK_DIR_LEFT' <<< "$out" \
    && ok "nothing exported is left behind: $scenario" || fail "nothing exported is left behind: $scenario"
}
PARK_SCENARIO_OUT=""

run_park_scenario ok "acme/runs/run-1/exec-1/session/sess-ok.jsonl"
if grep -qxF "export sess-ok $TESTDIR/park_ok/rt/park" <<< "$PARK_CALLS" \
    && grep -qxF "artifact put $TESTDIR/park_ok/rt/park/sess-ok.jsonl acme/runs/run-1/exec-1/session/sess-ok.jsonl" <<< "$PARK_CALLS" \
    && [ "$(cat "$TESTDIR/park_ok/calls.log.uploaded" 2>/dev/null)" = redacted ]; then
  ok "the park exports into the runtime dir and uploads exactly the exported file"
else
  fail "the park exports into the runtime dir and uploads exactly the exported file (calls: $PARK_CALLS)"
fi
grep -qF 'QUOTA: parked session sess-ok at acme/runs/run-1/exec-1/session/sess-ok.jsonl' <<< "$PARK_SCENARIO_OUT" \
  && ok "a park names the session and the object" || fail "a park names the session and the object ($PARK_SCENARIO_OUT)"
# The object keeps the exported file's extension, which a later import reads the format from.
run_park_scenario ok_bundle "acme/runs/run-1/exec-1/session/sess-ok_bundle.tar.gz"
run_park_scenario export_fails empty
! grep -q '^artifact ' <<< "$PARK_CALLS" \
  && ok "a failed export uploads nothing" || fail "a failed export uploads nothing ($PARK_CALLS)"
run_park_scenario export_silent empty
! grep -q '^artifact ' <<< "$PARK_CALLS" \
  && ok "an export that names no file uploads nothing" || fail "an export that names no file uploads nothing ($PARK_CALLS)"
# A quota hit that lands before the runtime reported a session has no id to park.
run_park_scenario no_session empty
[ -z "$PARK_CALLS" ] && grep -qF 'the quota hit carries no session id; parking without one' <<< "$PARK_SCENARIO_OUT" \
  && ok "no session id: the runtime is not asked to export, and the warning says so" \
  || fail "no session id: the runtime is not asked to export, and the warning says so (calls: $PARK_CALLS, out: $PARK_SCENARIO_OUT)"
run_park_scenario upload_fails empty
grep -qF 'the retry will start fresh (presign failed)' <<< "$PARK_SCENARIO_OUT" \
  && ok "a failed upload warns with artifact's own diagnostic" \
  || fail "a failed upload warns with artifact's own diagnostic ($PARK_SCENARIO_OUT)"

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
grep -qF 'run_agent "$RESUME_PROMPT" "$RESUME_SESSION_ID"' "$ENTRYPOINT" \
  && ok "restored session is resumed" || fail "restored session is resumed"

# --- Test 35: the parked object is consumed exactly once ---
# Overwrite, not delete: the presign endpoint allows only GET and PUT.
grep -q 'artifact put /tmp/empty_session "\$RESUME_SESSION_PATH"' "$ENTRYPOINT" \
  && ok "parked object is cleared after restore" || fail "parked object is cleared after restore"

# --- Test 36: a failed restore falls back to a fresh run ---
grep -q 'RESUME_SESSION_ID=""  # restore failed' "$ENTRYPOINT" \
  && ok "failed restore falls back to a fresh run" || fail "failed restore falls back to a fresh run"

# --- Test 37: Attempt 1 actually branches on RESUME_SESSION_ID, exercised for real (behavioral) ---
# The real "Attempt 1" block, cut by marker, with run_agent stubbed to capture its arguments:
# a resumed run passes the session and the resume prompt, a fresh one the full prompt alone.
# The adapter half (--resume, no --system-prompt) is the adapter suite's "resume argv".
build_attempt1_harness() {
  # $1 = RESUME_SESSION_ID, $2 = RESUME_PROMPT, $3 = FULL_PROMPT, $4 = call-log path
  {
    echo 'set -euo pipefail'
    printf 'RESUME_SESSION_ID=%q\n' "$1"
    printf 'RESUME_PROMPT=%q\n' "$2"
    printf 'FULL_PROMPT=%q\n' "$3"
    printf 'CALL_LOG=%q\n' "$4"
    echo 'MAX_RETRIES=3'
    echo 'ATTEMPT=1'
    echo 'run_agent() { { printf "ARGC:%s\n" "$#"; printf "ARG1:%s\n" "$1"; printf "ARG2:%s\n" "${2:-}"; } >> "$CALL_LOG"; AGENT_OUTCOME=completed AGENT_TURNS=1 AGENT_RESULT=""; }'
    awk '/^  # Attempt 1:/{f=1} /^  # Retry loop:/{f=0} f' "$ENTRYPOINT"
  }
}

ATTEMPT1_LOG_RESUME="$TESTDIR/attempt1_resume.log"
build_attempt1_harness "sess-resume-1" "the runtime's resume prompt" "Run ID: r1

do the thing" "$ATTEMPT1_LOG_RESUME" > "$TESTDIR/attempt1_resume.sh"
set +e
bash "$TESTDIR/attempt1_resume.sh" >/dev/null 2>"$TESTDIR/attempt1_resume.err"
set -e
if [ -f "$ATTEMPT1_LOG_RESUME" ] \
    && [ "$(cat "$ATTEMPT1_LOG_RESUME")" = "$(printf 'ARGC:2\nARG1:%s\nARG2:%s' "the runtime's resume prompt" sess-resume-1)" ]; then
  ok "resume branch calls run_agent with the resume prompt and the session (behavioral)"
else
  fail "resume branch calls run_agent with the resume prompt and the session (behavioral) (log: $(cat "$ATTEMPT1_LOG_RESUME" 2>/dev/null))"
fi

ATTEMPT1_LOG_FRESH="$TESTDIR/attempt1_fresh.log"
build_attempt1_harness "" "unused" "Run ID: r1

do the thing" "$ATTEMPT1_LOG_FRESH" > "$TESTDIR/attempt1_fresh.sh"
set +e
bash "$TESTDIR/attempt1_fresh.sh" >/dev/null 2>"$TESTDIR/attempt1_fresh.err"
set -e
if [ -f "$ATTEMPT1_LOG_FRESH" ] \
    && [ "$(cat "$ATTEMPT1_LOG_FRESH")" = "$(printf 'ARGC:1\nARG1:Run ID: r1\n\ndo the thing\nARG2:')" ]; then
  ok "fresh path calls run_agent with FULL_PROMPT alone (behavioral)"
else
  fail "fresh path calls run_agent with FULL_PROMPT alone (behavioral) (log: $(cat "$ATTEMPT1_LOG_FRESH" 2>/dev/null))"
fi

# --- Test 38: the quota-resume restore block, exercised for real (behavioral) ---
# The real "# --- Quota resume:" block, cut by marker, with `artifact` and
# runtime_import_session stubbed, once per scenario. The driver fetches the parked object under
# the runtime dir with its basename, hands it to the runtime, and clears the object once it was
# fetched; where the runtime restores it is Test 49's.
NEUTRAL_RESUME_PROMPT="Your previous session was paused. Continue exactly where you left off and finish the task."
build_resume_harness() {
  # $1 = scenario, $2 = runtime dir, $3 = call-log path
  local scenario="$1" rt="$2" call_log="$3"
  {
    echo 'set -euo pipefail'
    printf 'AGENT_RUNTIME_DIR=%q\n' "$rt"
    printf 'CALL_LOG=%q\n' "$call_log"
    if [ "$scenario" = "not_configured" ]; then
      printf 'RESUME_SESSION_ID=%q\n' ""
      printf 'RESUME_SESSION_PATH=%q\n' ""
    else
      printf 'RESUME_SESSION_ID=%q\n' "sess-resume-2"
      printf 'RESUME_SESSION_PATH=%q\n' "acme/runs/r1/e1/session/sess-resume-2.jsonl"
    fi
    case "$scenario" in
      get_fails)
        # `artifact` prints the presign endpoint's error body on stderr, never the signed URL.
        echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then echo "Access denied: path outside allowed scope" >&2; return 1; fi; return 0; }' ;;
      get_absent)
        # Exit 4: the store answered 404, the one status `artifact` reserves for "no such object".
        echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then echo "artifact: GET (attempt 1/5): HTTP 404" >&2; return 4; fi; return 0; }' ;;
      put_fails)
        echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then printf stub > "$3"; return 0; fi; [ "$1" = "put" ] && { echo "SIZE:$(wc -c < "$2" | tr -d " ")" >> "$CALL_LOG"; return 1; }; return 0; }' ;;
      *)
        echo 'artifact() { echo "artifact $*" >> "$CALL_LOG"; if [ "$1" = "get" ]; then printf stub > "$3"; return 0; fi; if [ "$1" = "put" ]; then echo "SIZE:$(wc -c < "$2" | tr -d " ")" >> "$CALL_LOG"; return 0; fi; return 0; }' ;;
    esac
    case "$scenario" in
      import_fails)
        echo 'runtime_import_session() { echo "import $1 $2 $(cat "$2")" >> "$CALL_LOG"; echo "WARNING: the parked session bundle is unreadable" >&2; return 1; }' ;;
      import_silent)
        echo 'runtime_import_session() { echo "import $1 $2 $(cat "$2")" >> "$CALL_LOG"; return 0; }' ;;
      *)
        echo 'runtime_import_session() { echo "import $1 $2 $(cat "$2")" >> "$CALL_LOG"; printf "the runtime resume prompt\n"; }' ;;
    esac
    awk '/^  # --- Quota resume:/{f=1} /^  # Attempt 1:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "RESUME_BLOCK_SENTINEL"'
    echo 'echo "RESUME_SESSION_ID_RESULT:${RESUME_SESSION_ID}"'
    echo 'echo "RESUME_PROMPT_RESULT:${RESUME_PROMPT}"'
    echo '[ -e "$AGENT_RUNTIME_DIR/restore" ] && echo "RESTORE_DIR_LEFT" || true'
  }
}

run_resume_scenario() {
  # $1 = scenario. Echoes the block's output, its status and the call log.
  local scenario="$1" rt="$TESTDIR/resume_rt_$1"
  rm -rf "$rt"; mkdir -p "$rt"
  if [ "$scenario" = "mkdir_fails" ]; then
    # A regular file where the restore dir goes makes `mkdir -p` fail deterministically.
    : > "$rt/restore"
  fi
  local call_log="$TESTDIR/resume_calls_$1.log"
  : > "$call_log"
  build_resume_harness "$scenario" "$rt" "$call_log" > "$TESTDIR/resume_$1.sh"
  local out rc
  set +e
  out=$(bash "$TESTDIR/resume_$1.sh" 2>&1)
  rc=$?
  set -e
  # Newline-separated: the block's own output can end mid-word.
  printf '%s\n---RC:%s---\n%s\n' "$out" "$rc" "$(cat "$call_log" 2>/dev/null)"
}

# 38a: no session parked for this run -- the block must be a complete no-op.
OUT_NOT_CONFIGURED=$(run_resume_scenario not_configured)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_NOT_CONFIGURED" \
    && ! grep -q "^artifact " <<< "$OUT_NOT_CONFIGURED" && ! grep -q "^import " <<< "$OUT_NOT_CONFIGURED"; then
  ok "resume block: no-op when nothing is parked"
else
  fail "resume block: no-op when nothing is parked (got: $OUT_NOT_CONFIGURED)"
fi

# 38b: a successful restore fetches under the runtime dir with the object's basename, hands that
# file to the runtime, takes its prompt, clears the object with zero bytes and keeps the session.
OUT_SUCCESS=$(run_resume_scenario restore_success)
RESTORE_AT="$TESTDIR/resume_rt_restore_success/restore/sess-resume-2.jsonl"
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_SUCCESS" \
    && grep -qxF "artifact get acme/runs/r1/e1/session/sess-resume-2.jsonl $RESTORE_AT" <<< "$OUT_SUCCESS" \
    && grep -qxF "import sess-resume-2 $RESTORE_AT stub" <<< "$OUT_SUCCESS" \
    && grep -qxF "artifact put /tmp/empty_session acme/runs/r1/e1/session/sess-resume-2.jsonl" <<< "$OUT_SUCCESS" \
    && grep -qxF "SIZE:0" <<< "$OUT_SUCCESS" \
    && grep -qx 'RESUME_SESSION_ID_RESULT:sess-resume-2' <<< "$OUT_SUCCESS" \
    && grep -qx 'RESUME_PROMPT_RESULT:the runtime resume prompt' <<< "$OUT_SUCCESS"; then
  ok "resume block: the object is fetched for the runtime, imported, and cleared with zero bytes"
else
  fail "resume block: the object is fetched for the runtime, imported, and cleared with zero bytes (got: $OUT_SUCCESS)"
fi
# The fetch precedes the import, which precedes the clear: an object cleared first is lost.
[ "$(grep -E '^(artifact|import) ' <<< "$OUT_SUCCESS" | cut -d' ' -f1-2 | tr '\n' ' ')" = "artifact get import sess-resume-2 artifact put " ] \
  && ok "resume block: fetch, import, then clear" \
  || fail "resume block: fetch, import, then clear (got: $OUT_SUCCESS)"
grep -qF "Restored parked session sess-resume-2" <<< "$OUT_SUCCESS" && ! grep -qx RESTORE_DIR_LEFT <<< "$OUT_SUCCESS" \
  && ok "resume block: the restore is logged and the fetched file removed" \
  || fail "resume block: the restore is logged and the fetched file removed (got: $OUT_SUCCESS)"

# 38b2: an import that succeeds but names no prompt resumes with the neutral one.
OUT_SILENT=$(run_resume_scenario import_silent)
grep -qx 'RESUME_SESSION_ID_RESULT:sess-resume-2' <<< "$OUT_SILENT" \
    && grep -qxF "RESUME_PROMPT_RESULT:$NEUTRAL_RESUME_PROMPT" <<< "$OUT_SILENT" \
  && ok "resume block: an import with no prompt resumes with the neutral prompt" \
  || fail "resume block: an import with no prompt resumes with the neutral prompt (got: $OUT_SILENT)"

# 38c: the fetch fails -- fresh run, nothing imported, nothing to clear, the cause in the warning.
OUT_GET_FAILS=$(run_resume_scenario get_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_GET_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_GET_FAILS" \
    && ! grep -q "^artifact put" <<< "$OUT_GET_FAILS" && ! grep -q "^import " <<< "$OUT_GET_FAILS"; then
  ok "resume block: failed restore falls back and never attempts to clear the object"
else
  fail "resume block: failed restore falls back and never attempts to clear the object (got: $OUT_GET_FAILS)"
fi
if grep -qF "could not restore the parked session; starting fresh (Access denied: path outside allowed scope)" <<< "$OUT_GET_FAILS"; then
  ok "resume block: the restore warning carries artifact's own diagnostic"
else
  fail "resume block: the restore warning carries artifact's own diagnostic (got: $OUT_GET_FAILS)"
fi

# 38c3: an object that is gone (exit 4) falls back like any other failed fetch.
OUT_GET_ABSENT=$(run_resume_scenario get_absent)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_GET_ABSENT" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_GET_ABSENT" \
    && grep -qF "could not restore the parked session; starting fresh" <<< "$OUT_GET_ABSENT" \
    && ! grep -q "^artifact put" <<< "$OUT_GET_ABSENT"; then
  ok "resume block: a missing parked session (exit 4) also falls back to a fresh run"
else
  fail "resume block: a missing parked session (exit 4) also falls back to a fresh run (got: $OUT_GET_ABSENT)"
fi

# 38d: the clear fails after a good restore -- the node still resumes.
OUT_PUT_FAILS=$(run_resume_scenario put_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_PUT_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:sess-resume-2$' <<< "$OUT_PUT_FAILS" \
    && grep -qF "SIZE:0" <<< "$OUT_PUT_FAILS"; then
  ok "resume block: a failed consume-once clear still lets the node resume"
else
  fail "resume block: a failed consume-once clear still lets the node resume (got: $OUT_PUT_FAILS)"
fi

# 38e: the restore dir cannot be made -- fresh run, and `artifact` is never called.
OUT_MKDIR_FAILS=$(run_resume_scenario mkdir_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_MKDIR_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_MKDIR_FAILS" \
    && ! grep -q "^artifact " <<< "$OUT_MKDIR_FAILS"; then
  ok "resume block: a failed mkdir degrades to a fresh run without calling artifact"
else
  fail "resume block: a failed mkdir degrades to a fresh run without calling artifact (got: $OUT_MKDIR_FAILS)"
fi

# 38f: fetched but the runtime cannot import it -- a bundle that is corrupt, names another root
# session, or holds a link. Nothing reads the object again and it may hold what redaction missed,
# so it is cleared once like a restored one, and the run starts fresh.
OUT_IMPORT_FAILS=$(run_resume_scenario import_fails)
if grep -q "RESUME_BLOCK_SENTINEL" <<< "$OUT_IMPORT_FAILS" \
    && grep -q '^RESUME_SESSION_ID_RESULT:$' <<< "$OUT_IMPORT_FAILS" \
    && grep -qF "could not restore the parked session; starting fresh" <<< "$OUT_IMPORT_FAILS" \
    && [ "$(grep -c '^artifact put' <<< "$OUT_IMPORT_FAILS")" = 1 ] \
    && grep -qxF "artifact put /tmp/empty_session acme/runs/r1/e1/session/sess-resume-2.jsonl" <<< "$OUT_IMPORT_FAILS" \
    && grep -qxF "SIZE:0" <<< "$OUT_IMPORT_FAILS" && ! grep -qx RESTORE_DIR_LEFT <<< "$OUT_IMPORT_FAILS"; then
  ok "resume block: an import that fails after the fetch starts fresh and clears the object once"
else
  fail "resume block: an import that fails after the fetch starts fresh and clears the object once (got: $OUT_IMPORT_FAILS)"
fi

# The runtime's import reads the request its prepare saved and restores into the state prepare
# set up, so the driver prepares before it ever imports.
# || true: a missing call must fail this test by name, not end the suite.
PREPARE_CALL_LINE=$(grep -n '^  runtime_prepare$' "$ENTRYPOINT" | head -1 | cut -d: -f1 || true)
IMPORT_CALL_LINE=$(grep -n 'runtime_import_session "\$RESUME_SESSION_ID"' "$ENTRYPOINT" | head -1 | cut -d: -f1 || true)
[ -n "$PREPARE_CALL_LINE" ] && [ -n "$IMPORT_CALL_LINE" ] && [ "$PREPARE_CALL_LINE" -lt "$IMPORT_CALL_LINE" ] \
  && ok "the driver calls runtime_prepare before runtime_import_session" \
  || fail "the driver calls runtime_prepare before runtime_import_session (prepare at '$PREPARE_CALL_LINE', import at '$IMPORT_CALL_LINE')"

# --- Test 39: a node that never enters the AI branch still reaches the callback ---
# Every park test above pre-seeds QUOTA_RESET_AT and AGENT_SESSION_ID into its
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
# Quota is fleet-wide and resets on a wall clock, so a hit can land on any later attempt. An
# artifact/decision/escalation/PR retry that met one must stop and report the quota, not spend
# the rest of the budget and report its own diagnostic.
#
# The real artifact-enforcement block and refresh_quota_reset_at, cut by marker, with run_agent
# stubbed to report the runtime's quota_exhausted outcome on its first in-loop call.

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
LOOP_RESET=$(quota_reset_at "$LOOP_QUOTA_MSG") \
  && ok "the in-loop quota fixture is one the library actually parses" \
  || fail "the in-loop quota fixture is one the library actually parses ($LOOP_QUOTA_MSG)"

build_artifact_loop_harness() {
  # $1 = call log, $2 = WORKSPACE_OUT, $3 = config file, $4 = the quota message and $5 the
  # reset instant the runtime reports on the first in-loop attempt.
  {
    echo 'set -euo pipefail'
    printf 'CALL_LOG=%q\n' "$1"
    printf 'WORKSPACE_OUT=%q\n' "$2"
    printf 'CONFIG_FILE=%q\n' "$3"
    printf 'QUOTA_MESSAGE=%q\nQUOTA_AT=%q\n' "$4" "$5"
    # Attempt 1 succeeded: a result, no error, status still completed. Only the
    # required output file is missing, which is what sends the loop round again.
    echo 'ATTEMPT=1'
    echo 'MAX_RETRIES=3'
    echo 'AGENT_SESSION_ID=sess-loop'
    echo 'AGENT_RESULT="the first attempt finished"'
    echo 'AGENT_PARTIAL_TEXT=""'
    echo 'AGENT_OUTCOME=completed; AGENT_ERROR=""; AGENT_RESUME_AT=""'
    echo 'QUOTA_RESET_AT=""'
    echo 'RESULT="the first attempt finished"'
    echo 'RESULT_STATUS="completed"'
    echo 'ERROR_MESSAGE=""'
    echo 'RUNTIME_CAPS="effort quota_park repo_sessions resume skills"; ATTEMPT_PROMPT=""'
    awk '/^runtime_has\(\) \{/{f=1} f{print} f && /^}/{f=0}' "$ENTRYPOINT"
    awk '/^run_followup\(\) \{/{f=1} f{print} f && /^}/{f=0}' "$ENTRYPOINT"
    echo 'run_agent() { echo "call $2" >> "$CALL_LOG"; AGENT_OUTCOME=quota_exhausted; AGENT_SESSION_ID=sess-loop; AGENT_RESULT="$QUOTA_MESSAGE"; AGENT_PARTIAL_TEXT=""; AGENT_ERROR="Claude quota exhausted"; AGENT_RESUME_AT="$QUOTA_AT"; }'
    awk '/^  # Helper: \(re-\)decide/{f=1} /^  # Prepend Run ID/{f=0} f' "$ENTRYPOINT"
    awk '/^  # --- Artifact enforcement:/{f=1} /^  # Decision verification:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "LOOP_SENTINEL"'
    echo 'echo "QUOTA_RESET_AT_RESULT:${QUOTA_RESET_AT}"'
    echo 'echo "RESULT_STATUS_RESULT:${RESULT_STATUS}"'
    echo 'echo "ERROR_MESSAGE_RESULT:${ERROR_MESSAGE}"'
    echo 'echo "RESULT_RESULT:${RESULT}"'
    echo 'echo "RUN_AGENT_CALLS:$(grep -c . "$CALL_LOG" || true)"'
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
build_artifact_loop_harness "$LOOP_CALL_LOG" "$LOOP_OUT_DIR" "$LOOP_CONFIG" "$LOOP_QUOTA_MSG" "${LOOP_RESET:-}" \
  > "$TESTDIR/artifact_loop.sh"
set +e
LOOP_OUT=$(bash "$TESTDIR/artifact_loop.sh" 2>&1)
LOOP_RC=$?
set -e

# 40a: the loop stops the moment the quota is seen. MAX_RETRIES is 3 and the
# required file never appears, so without the re-evaluation the loop makes two
# calls (attempts 2 and 3); with it, exactly one, resuming the session.
if [ "$LOOP_RC" -eq 0 ] \
    && grep -q '^LOOP_SENTINEL$' <<< "$LOOP_OUT" \
    && grep -q '^RUN_AGENT_CALLS:1$' <<< "$LOOP_OUT" \
    && grep -qx 'call sess-loop' "$LOOP_CALL_LOG"; then
  ok "an in-loop quota hit stops the retry loop after one attempt"
else
  fail "an in-loop quota hit stops the retry loop after one attempt (rc=$LOOP_RC, got: $LOOP_OUT)"
fi

# 40b: the park is armed with the runtime's reset instant, so the park block downstream parks.
if [ -n "${LOOP_RESET:-}" ] && grep -qx "QUOTA_RESET_AT_RESULT:$LOOP_RESET" <<< "$LOOP_OUT"; then
  ok "an in-loop quota hit sets the reset instant"
else
  fail "an in-loop quota hit sets the reset instant (got: $LOOP_OUT)"
fi

# 40c: the reported reason is the quota, not the loop's own diagnostic -- and RESULT_STATUS is
# "failed", which runs the failure safety net before the park block flips it to rate_limited.
if grep -q '^ERROR_MESSAGE_RESULT:Claude quota exhausted; resuming at ' <<< "$LOOP_OUT" \
    && ! grep -q 'Required output files not produced' <<< "$LOOP_OUT" \
    && grep -q '^RESULT_STATUS_RESULT:failed$' <<< "$LOOP_OUT" \
    && grep -qxF "RESULT_RESULT:$LOOP_QUOTA_MSG" <<< "$LOOP_OUT"; then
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
      echo 'AGENT_SESSION_ID=sess-quota-1'
      echo 'SESSION_ARTIFACT_PATH="acme/runs/run-1/exec-1/session/sess-quota-1.jsonl"'
    else
      echo 'RESULT_STATUS=completed'
      echo 'RESULT="all done"'
      echo 'ERROR_MESSAGE=""'
      echo 'QUOTA_RESET_AT=""'
      echo 'AGENT_SESSION_ID=sess-1'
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

# --- Test 45: the bundle library packs only the sessions it has transcripts for ---
FAKE_GH="ghs_FAKEFAKEFAKEFAKEFAKEFAKEFAKEFAKE0000"
FAKE_GH_OTHER="ghp_OTHEROTHEROTHEROTHEROTHER000000"
FAKE_OAUTH="sk-ant-oat01-FAKEFAKEFAKEFAKEFAKE"
RS_REPOS_JSON='[{"name":"alpha","local_path":"/workspace/repo/alpha"},{"name":"beta","local_path":"/workspace/repo/beta"}]'

write_secret_transcript() {
  # $1 = file, $2 = whose transcript
  printf '{"type":"assistant","message":{"content":"%s saw %s, %s and %s"}}\n' \
    "$2" "$FAKE_GH" "$FAKE_GH_OTHER" "$FAKE_OAUTH" > "$1"
}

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

# --- Test 46: bundle fixtures for the adapter's import, and the bundle member check ---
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

# --- Test 49: the adapter's export-session and import-session ---
# Park and resume as the runtime does them, through the subcommands, with the request prepare
# saved: discovery, redaction, the bundle, and where each transcript is restored.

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
# Every agent pod has the neutral env; export-session refuses without it.
AD_NEUTRAL="JOB_SECRET=js-ad CHORUSKUBE_MODEL_BASE_URL=http://w/n"
AD_ENV="$AD_NEUTRAL"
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
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH" JOB_SECRET=js-ad CHORUSKUBE_MODEL_BASE_URL=http://w/n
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
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH" JOB_SECRET=js-ad CHORUSKUBE_MODEL_BASE_URL=http://w/n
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
  export HOME="$AD_H" CLAUDE_RT_STATE="$AD_ST" PATH="$AD_BIN:$PATH" GITHUB_TOKEN_FOR_REDACTION=from-env \
    JOB_SECRET=js-ad CHORUSKUBE_MODEL_BASE_URL=http://w/n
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

# Without the neutral env export-session refuses, naming the variable, before any transcript is read.
for AD_MISSING in CHORUSKUBE_MODEL_BASE_URL JOB_SECRET; do
  ad_setup "no$AD_MISSING" false null
  mkdir -p "$AD_H/.claude/projects/proj1"; echo '{"a":1}' > "$AD_H/.claude/projects/proj1/s1.jsonl"
  printf '#!/bin/bash\ntouch %q\necho gh-token\n' "$TESTDIR/ad_no$AD_MISSING/token_fetched" > "$AD_BIN/fetch-github-token"
  if [ "$AD_MISSING" = JOB_SECRET ]; then AD_ENV="CHORUSKUBE_MODEL_BASE_URL=http://w/n-sekrit"; else AD_ENV="JOB_SECRET=js-sekrit"; fi
  AD_RC=0
  AD_STDOUT=$(env -u JOB_SECRET -u CHORUSKUBE_MODEL_BASE_URL HOME="$AD_H" TMPDIR="$AD_H/tmp" PATH="$AD_BIN:$PATH" \
    CLAUDE_RT_STATE="$AD_ST" $AD_ENV bash "$ADAPTER" export-session --session s1 --out-dir "$AD_OUT" 2>"$TESTDIR/ad_stderr") || AD_RC=$?
  AD_STDERR=$(cat "$TESTDIR/ad_stderr")
  AD_ENV="$AD_NEUTRAL"
  [ "$AD_RC" -eq 1 ] && [ -z "$AD_STDOUT" ] && grep -qF "$AD_MISSING is empty" <<< "$AD_STDERR" \
    && ! grep -qE 'sekrit|http://' <<< "$AD_STDERR" && [ ! -e "$TESTDIR/ad_no$AD_MISSING/token_fetched" ] \
    && [ -z "$(ls -A "$AD_OUT")" ]
  ad_check "export: without $AD_MISSING refuses naming it, before any transcript is read" $?
done

# The neutral env: only JOB_SECRET reaches the adapter, and it still never reaches the parked copy.
ad_setup neutral false null
mkdir -p "$AD_H/.claude/projects/proj1"
printf '{"type":"x","t":"js-secret-123 ghp_%s"}\n' "$(printf 'A%.0s' {1..20})" > "$AD_H/.claude/projects/proj1/s1.jsonl"
ad_failing_token
AD_ENV="JOB_SECRET=js-secret-123 CHORUSKUBE_MODEL_BASE_URL=http://w/n"
ad_run export-session --session s1 --out-dir "$AD_OUT"
AD_ENV="$AD_NEUTRAL"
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
ad_bundle_run() { AD_ENV="JOB_SECRET=$FAKE_OAUTH CHORUSKUBE_MODEL_BASE_URL=http://w/n" ad_run "$@"; AD_ENV="$AD_NEUTRAL"; }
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

# One repo with repo sessions on: claude runs in that repo's root, so the transcript is restored
# under that root's project dir, where Claude encodes every character outside [A-Za-z0-9] as '-'.
ad_setup one true "$(jq -cn --arg p "$TESTDIR/ad_one/ws/my_svc.io" '[{name:"my_svc.io",local_path:$p}]')"
mkdir -p "$AD_WS/my_svc.io"
ad_run import-session --session sess-one --in "$LEGACY_JSONL"
AD_ONE_DIR="$AD_H/.claude/projects/$(printf %s "$AD_WS/my_svc.io" | LC_ALL=C tr -c A-Za-z0-9 -)"
[ "$AD_RC" -eq 0 ] && [ "$AD_STDOUT" = "$RESUME_PROMPT" ] && grep -qF '"legacy"' "$AD_ONE_DIR/sess-one.jsonl" 2>/dev/null
ad_check "import: one repo restores under its root's project dir" $?
# Encoding only '/' would differ here, and alpha alone cannot show it.
[ ! -e "$AD_H/.claude/projects/$(printf %s "$AD_WS/my_svc.io" | tr / -)/sess-one.jsonl" ] && [ -f "$AD_ONE_DIR/sess-one.jsonl" ]
ad_check "import: a repo name with '.' and '_' restores where Claude Code looks" $?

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
