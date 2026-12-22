#!/bin/bash
# Unit tests for entrypoint.sh logic fragments (no live container needed)
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

# --- Test 1: jq config field parsing ---
CONFIG="$TESTDIR/config.json"
cat > "$CONFIG" <<'EOF'
{
  "run_id": "abc-123",
  "node_execution_id": "node-456",
  "prompt": "do the thing",
  "executor_type": "ai",
  "need_decision": false
}
EOF
RUN_ID=$(jq -r '.run_id' "$CONFIG")
[ "$RUN_ID" = "abc-123" ] && ok "run_id parsed" || fail "run_id parsed"

EXECUTOR=$(jq -r '.executor_type // "ai"' "$CONFIG")
[ "$EXECUTOR" = "ai" ] && ok "executor_type parsed" || fail "executor_type parsed"

# --- Test 2: the budget block holds both defaults ---
# The runtime's prepare runs long before the agent branch and is handed the turn cap, so a
# default applied anywhere later would reach it unset.
ENTRYPOINT="$(dirname "${BASH_SOURCE[0]}")/../entrypoint.sh"
BUDGET_BLOCK=$(awk '/^# --- Per-node turn\/retry budget/{f=1} /^# Build system prompt/{f=0} f' "$ENTRYPOINT")
grep -qxF 'MAX_TURNS="${MAX_TURNS:-100}"' <<< "$BUDGET_BLOCK" \
  && ok "MAX_TURNS defaults to 100 in the budget block" || fail "MAX_TURNS defaults to 100 in the budget block"
grep -qxF 'MAX_RETRIES="${MAX_RETRIES:-3}"' <<< "$BUDGET_BLOCK" \
  && ok "MAX_RETRIES defaults to 3 in the budget block" || fail "MAX_RETRIES defaults to 3 in the budget block"
[ ! -f "$(dirname "${BASH_SOURCE[0]}")/../settings.json" ] \
  && ok "no settings.json shipping an unsupported key" || fail "no settings.json shipping an unsupported key"

# --- Test 3: // empty pattern returns blank for absent optional fields ---
# entrypoint.sh uses `.field // empty` for repo_url, working_branch, etc.
# Verify this produces an empty string (not "null") when the field is absent.
cat > "$CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test","executor_type":"ai","need_decision":false}
EOF
REPO_URL=$(jq -r '.repo_url // empty' "$CONFIG")
[ -z "$REPO_URL" ] && ok "missing field // empty returns blank" || fail "missing field // empty returns blank"

# --- Test 4: Run ID in user message, not system prompt ---
PROMPT="do the task"
RUN_ID="run-xyz"
FULL_PROMPT="Run ID: ${RUN_ID}

${PROMPT}"
grep -q "Run ID: run-xyz" <<< "$FULL_PROMPT" && ok "Run ID in full_prompt" || fail "Run ID in full_prompt"
# System prompt should NOT contain the run ID
SYSTEM_PROMPT="## Autonomous Operation"
grep -qv "Run ID:" <<< "$SYSTEM_PROMPT" && ok "Run ID absent from system_prompt" || fail "Run ID absent from system_prompt"

# --- Test 5: Single-repo CLAUDE.md loading ---
REPO="$TESTDIR/repo"
mkdir -p "$REPO"
echo "# Project Conventions" > "$REPO/CLAUDE.md"
SYSTEM_PROMPT="initial content"
if [ -f "$REPO/CLAUDE.md" ]; then
  SYSTEM_PROMPT="${SYSTEM_PROMPT}

$(cat "$REPO/CLAUDE.md")"
fi
grep -q "Project Conventions" <<< "$SYSTEM_PROMPT" && ok "single-repo CLAUDE.md loaded" || fail "single-repo CLAUDE.md loaded"

# --- Test 6: Single-repo CLAUDE.md absent — no error ---
REPO2="$TESTDIR/repo2"
mkdir -p "$REPO2"
SYSTEM_PROMPT2="initial"
if [ -f "$REPO2/CLAUDE.md" ]; then
  SYSTEM_PROMPT2="${SYSTEM_PROMPT2}

$(cat "$REPO2/CLAUDE.md")"
fi
[ "$SYSTEM_PROMPT2" = "initial" ] && ok "no CLAUDE.md — prompt unchanged" || fail "no CLAUDE.md — prompt unchanged"

# --- Test 7: SYSTEM_PROMPT export survives subprocess ---
export SYSTEM_PROMPT="exported-value"
CHILD_RESULT=$(bash -c 'echo "${SYSTEM_PROMPT:-NOT_EXPORTED}"')
[ "$CHILD_RESULT" = "exported-value" ] && ok "SYSTEM_PROMPT visible in subprocess" || fail "SYSTEM_PROMPT visible in subprocess"

# --- Test 8: Parallel clone PID collection (structural) ---
PIDS=()
for i in 1 2 3; do
  (sleep 0.01; exit 0) &
  PIDS+=($!)
done
CLONE_FAILED=0
for pid in "${PIDS[@]}"; do
  wait "$pid" || CLONE_FAILED=1
done
[ "$CLONE_FAILED" = "0" ] && ok "parallel PIDs all succeed" || fail "parallel PIDs all succeed"

# --- Test 9: Parallel clone failure detection ---
PIDS2=()
(exit 0) & PIDS2+=($!)
(exit 1) & PIDS2+=($!)
(exit 0) & PIDS2+=($!)
CLONE_FAILED2=0
for pid in "${PIDS2[@]}"; do
  wait "$pid" || CLONE_FAILED2=1
done
[ "$CLONE_FAILED2" = "1" ] && ok "parallel failure detected" || fail "parallel failure detected"

# --- Test 10: need_decision false — no decision required ---
cat > "$CONFIG" <<'EOF'
{"run_id":"x","node_execution_id":"y","prompt":"z","need_decision":false}
EOF
NEED_DECISION=$(jq -r '.need_decision // false' "$CONFIG")
[ "$NEED_DECISION" = "false" ] && ok "need_decision=false parsed" || fail "need_decision=false parsed"

# --- Test 11: open_blockers parsing — two entries ---
cat > "$CONFIG" <<'EOF'
{
  "run_id": "abc-123",
  "node_execution_id": "node-456",
  "prompt": "do the thing",
  "task_context": {
    "task_id": "task-1",
    "task_title": "Blocked task",
    "open_blockers": [
      {"item_type": "task", "item_id": "b1", "title": "Prereq A", "status": "in_progress"},
      {"item_type": "story", "item_id": "b2", "title": "Prereq B", "status": "backlog"}
    ]
  }
}
EOF
OPEN_BLOCKERS_JSON=$(jq -c '.task_context.open_blockers // []' "$CONFIG")
BLOCKER_COUNT=$(echo "$OPEN_BLOCKERS_JSON" | jq 'length')
[ "$BLOCKER_COUNT" -eq 2 ] && ok "open_blockers parsed to 2-element array" || fail "open_blockers parsed to 2-element array"

# --- Test 12: entrypoint.sh narrates an "## Open Blockers" section ---
# No existing test covers the "Triggering Task" narration block to mirror — that
# block is untested today, so this establishes the pattern (grep-on-script-content,
# matching this file's existing `--max-turns` flag assertion) rather than copying one.
grep -q "## Open Blockers" "$ENTRYPOINT" \
  && ok "entrypoint narrates Open Blockers section" || fail "entrypoint narrates Open Blockers section"
grep -q "Factor the change into your remaining work" "$ENTRYPOINT" \
  && ok "Open Blockers narration states it's informational only" || fail "Open Blockers narration states it's informational only"

# --- Test 13: open_blockers absent (older API server) — defaults to empty, no crash ---
cat > "$CONFIG" <<'EOF'
{
  "run_id": "abc-123",
  "node_execution_id": "node-456",
  "prompt": "do the thing",
  "task_context": {
    "task_id": "task-1",
    "task_title": "Task from an older API server"
  }
}
EOF
OPEN_BLOCKERS_JSON=$(jq -c '.task_context.open_blockers // []' "$CONFIG")
[ "$OPEN_BLOCKERS_JSON" = "[]" ] && ok "missing open_blockers defaults to empty array" || fail "missing open_blockers defaults to empty array"
BLOCKER_COUNT=$(echo "$OPEN_BLOCKERS_JSON" | jq 'length')
[ "$BLOCKER_COUNT" -eq 0 ] && ok "missing open_blockers yields zero-length count, no crash" || fail "missing open_blockers yields zero-length count, no crash"

# --- Test 14: task_context entirely absent (true ad-hoc run, not started from a Task) ---
# Distinct from Test 13 (task_context present but its open_blockers key missing): here the
# whole task_context object is absent, as it always was pre-epic and still is for any run
# not triggered from a roadmap Task. Confirms the no-context path stays byte-for-byte
# unchanged: every derived field falls back to empty via `// empty` / `// []`, no crash.
cat > "$CONFIG" <<'EOF'
{
  "run_id": "abc-123",
  "node_execution_id": "node-456",
  "prompt": "do the thing"
}
EOF
TASK_ID=$(jq -r '.task_context.task_id // empty' "$CONFIG")
STORY_ID=$(jq -r '.task_context.story_id // empty' "$CONFIG")
EPIC_ID=$(jq -r '.task_context.epic_id // empty' "$CONFIG")
[ -z "$TASK_ID" ] && ok "task_context absent — TASK_ID empty" || fail "task_context absent — TASK_ID empty"
[ -z "$STORY_ID" ] && ok "task_context absent — STORY_ID empty" || fail "task_context absent — STORY_ID empty"
[ -z "$EPIC_ID" ] && ok "task_context absent — EPIC_ID empty" || fail "task_context absent — EPIC_ID empty"
OPEN_BLOCKERS_JSON=$(jq -c '.task_context.open_blockers // []' "$CONFIG")
[ "$OPEN_BLOCKERS_JSON" = "[]" ] && ok "task_context absent — OPEN_BLOCKERS_JSON defaults to empty array" || fail "task_context absent — OPEN_BLOCKERS_JSON defaults to empty array"
BLOCKER_COUNT=$(echo "$OPEN_BLOCKERS_JSON" | jq 'length')
[ "$BLOCKER_COUNT" -eq 0 ] && ok "task_context absent — zero-length blocker count, no crash" || fail "task_context absent — zero-length blocker count, no crash"
# Companion structural assertion (mirrors Test 2/12's grep-on-script-content style): both
# narration blocks are guarded behind the same TASK_ID check, so an ad-hoc run's prompt gets
# neither section, not a templated placeholder.
grep -q '## Triggering Task' "$ENTRYPOINT" \
  && ok "entrypoint narrates a Triggering Task section" || fail "entrypoint narrates a Triggering Task section"
grep -qE 'if \[ -n "\$TASK_ID" \]' "$ENTRYPOINT" \
  && ok "Triggering Task / Open Blockers narration guarded by TASK_ID check" || fail "Triggering Task / Open Blockers narration guarded by TASK_ID check"

# --- Test 14b: Triggering Task narration encourages discovering parent/dependency/metadata context ---
# Mirrors Test 12/14's grep-on-script-content style. Guards against the discovery
# guidance regressing or drifting back out of the TASK_ID-guarded block.
grep -q "authoritative starting context" "$ENTRYPOINT" \
  && ok "Triggering Task narration encourages discovery via get-roadmap-graph" || fail "Triggering Task narration encourages discovery via get-roadmap-graph"

# --- Test 14c: Triggering Task narration includes ids and a propose-roadmap pointer ---
# Mirrors Test 12/14/14b's grep-on-script-content style. The ids line lets the model
# quote a Task/Story/Epic id verbatim instead of paraphrasing a title back at a tool
# that expects a UUID; the propose-roadmap pointer is what stops deferred work from
# becoming a direct, unreviewed roadmap write.
grep -q 'Task id: \${TASK_ID}' "$ENTRYPOINT" \
  && ok "Triggering Task narration includes Task/Story/Epic ids" || fail "Triggering Task narration includes Task/Story/Epic ids"
grep -q "propose-roadmap" "$ENTRYPOINT" \
  && ok "Triggering Task narration points at propose-roadmap" || fail "Triggering Task narration points at propose-roadmap"
# Companion structural assertion: the ids/propose-roadmap addition landed inside the
# same TASK_ID-guarded block as the rest of the Triggering Task narration, not after it.
TASK_BLOCK=$(awk '/if \[ -n "\$TASK_ID" \]/{flag=1} flag && /^fi$/{print; exit} flag' "$ENTRYPOINT")
grep -q "propose-roadmap" <<< "$TASK_BLOCK" \
  && ok "propose-roadmap pointer stays inside the TASK_ID guard" || fail "propose-roadmap pointer stays inside the TASK_ID guard"
grep -qF 'Story id: ${STORY_ID}' <<< "$TASK_BLOCK" \
  && ok "Triggering Task ids include the Story id" || fail "Triggering Task ids include the Story id"
grep -qF 'Epic id: ${EPIC_ID}' <<< "$TASK_BLOCK" \
  && ok "Triggering Task ids include the Epic id" || fail "Triggering Task ids include the Epic id"

# --- Test 16: effort field parsing — "xhigh" produces EFFORT=xhigh ---
# Same jq parsing logic used for MODEL (`.model // empty`).
cat > "$CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test","effort":"xhigh"}
EOF
EFFORT=$(jq -r '.effort // empty' "$CONFIG")
[ "$EFFORT" = "xhigh" ] && ok "effort=xhigh parsed" || fail "effort=xhigh parsed"

# --- Test 18b: an unknown effort value does not abort the entrypoint ---
# Runs the actual entrypoint.sh text (CONFIG_FILE path swapped to a fixture) rather
# than a hand-copied re-implementation. Nothing between the top of the script and the
# runtime's request inspects the effort value, so an unrecognized one must reach the runtime.
# The anchor is the JOB_SECRET check — the next thing that can halt the script after
# the effort read. Reaching it proves execution passed the read without a gate; an
# allowlist re-introduced above it would exit first and this message would be absent.
EFFORT_CONFIG="$TESTDIR/effort_passthrough_config.json"
ENTRYPOINT_COPY="$TESTDIR/entrypoint_effort_check.sh"
sed "s#/workspace/config.json#$EFFORT_CONFIG#g" "$ENTRYPOINT" > "$ENTRYPOINT_COPY"
chmod +x "$ENTRYPOINT_COPY"
cat > "$EFFORT_CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test","effort":"something-else"}
EOF
# Both streams: the config guards report on stderr, but the JOB_SECRET check is a
# plain echo on stdout.
# Unset JOB_SECRET for this invocation regardless of the ambient environment — this test
# runs inside real agent pods (via :agentScriptTest), which always have JOB_SECRET injected,
# so without this the anchor never fires there even though the assertion is correct.
set +e
EFFORT_OUTPUT=$(env -u JOB_SECRET bash "$ENTRYPOINT_COPY" 2>&1)
set -e
grep -q "JOB_SECRET environment variable not set" <<< "$EFFORT_OUTPUT" \
  && ok "unknown effort value runs past the effort read" \
  || fail "unknown effort value runs past the effort read"

# --- Test 19: input artifact download loop — absent vs failed, required vs optional ---
# Runs the real fail_node_before_run helper and Step 1 block (through its "# --- Step 2"
# marker, which includes the run log fetch) against a
# stub `artifact` and a stub `send-callback`, so the exit-4-is-absent /
# anything-else-fails-the-node branch is exercised without object storage.
IA_CONFIG="$TESTDIR/config_input_artifacts.json"
cat > "$IA_CONFIG" <<'EOF'
{
  "input_artifacts": {
    "spec_review/spec_and_plan.md": "org/runs/r/e/out/spec_and_plan.md",
    "spec_review/spec_review.md": "org/runs/r/e/out/spec_review.md"
  },
  "required_input_artifacts": ["spec_review/spec_and_plan.md"]
}
EOF
CALLBACK_CAPTURE="$TESTDIR/ia_callback_capture.json"

build_step1_harness() {
  # $1 = object path the stub should fail on (an input key or the run log path;
  #      "" never fails), $2 = exit code the stub returns for that path,
  # $3 = stderr line the stub writes when it fails ("" = none),
  # $4 = workspace-in dir, $5 = RUN_LOG_PATH ("" skips the run log fetch, same as
  # entrypoint.sh's own guard).
  local fail_path="$1" fail_code="$2" stderr_msg="$3" ws_in="$4" run_log_path="$5"
  {
    echo 'set -euo pipefail'
    printf 'CONFIG_FILE=%q\n' "$IA_CONFIG"
    printf 'WORKSPACE_IN=%q\n' "$ws_in"
    printf 'RUN_LOG_PATH=%q\n' "$run_log_path"
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RUN_ID=run-1'
    printf 'CALLBACK_CAPTURE=%q\n' "$CALLBACK_CAPTURE"
    echo 'send-callback() { printf %s "$1" > "$CALLBACK_CAPTURE"; }'
    printf 'artifact() {\n'
    printf '  if [ "$2" = %q ]; then\n' "$fail_path"
    if [ -n "$stderr_msg" ]; then
      printf '    echo %q >&2\n' "$stderr_msg"
    fi
    printf '    return %q\n' "$fail_code"
    printf '  fi\n'
    printf '  printf stub > "$3"\n'
    printf '  return 0\n'
    printf '}\n'
    awk '/^# --- Failing a node before the agent runs/{f=1} /^# --- Agent runtime: selection/{f=0} /^# --- Step 1: Pull input artifacts/{f=1} /^# --- Step 2: Configure/{f=0} f' "$ENTRYPOINT"
  }
}

run_step1_harness() {
  # $1..$5 = build_step1_harness args, $6 = script path to write
  rm -f "$CALLBACK_CAPTURE"
  build_step1_harness "$1" "$2" "$3" "$4" "$5" > "$6"
  set +e
  IA_OUT=$(bash "$6" 2>&1)
  IA_RC=$?
  set -e
}

# 19a: an absent OPTIONAL artifact (exit 4) is skipped, the rest still land, exit 0,
# no callback sent.
IA_IN_A="$TESTDIR/in_optional"
run_step1_harness "org/runs/r/e/out/spec_review.md" 4 "" "$IA_IN_A" "" "$TESTDIR/step1_19a.sh"
[ "$IA_RC" -eq 0 ] && ok "19a: absent optional input artifact does not fail the pod" \
  || fail "19a: absent optional input artifact does not fail the pod ($IA_OUT)"
[ -f "$IA_IN_A/spec_review/spec_and_plan.md" ] \
  && ok "19a: nested input artifact key creates its parent directory" \
  || fail "19a: nested input artifact key creates its parent directory"
grep -q "Optional input artifact absent" <<< "$IA_OUT" \
  && ok "19a: absent optional input artifact is logged" || fail "19a: absent optional input artifact is logged"
[ ! -f "$CALLBACK_CAPTURE" ] && ok "19a: no callback sent" || fail "19a: no callback sent ($(cat "$CALLBACK_CAPTURE"))"

# 19b: an absent REQUIRED artifact (exit 4) stops the pod with a clear error and a
# failed callback.
IA_IN_B="$TESTDIR/in_required"
run_step1_harness "org/runs/r/e/out/spec_and_plan.md" 4 "" "$IA_IN_B" "" "$TESTDIR/step1_19b.sh"
[ "$IA_RC" -ne 0 ] && ok "19b: absent required input artifact exits non-zero" \
  || fail "19b: absent required input artifact exits non-zero"
grep -q "required input artifact missing" <<< "$IA_OUT" \
  && ok "19b: absent required input artifact logs a clear error" \
  || fail "19b: absent required input artifact logs a clear error"
jq -e '.status == "failed"' "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
  && ok "19b: callback reports status failed" \
  || fail "19b: callback reports status failed ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

# 19c: an OPTIONAL artifact that fails outright (exit 1, not 4) still fails the
# node — absence is the only outcome that gets a pass — and the failed callback
# names the key and carries the stub's stderr line.
IA_IN_C="$TESTDIR/in_optional_failed"
run_step1_harness "org/runs/r/e/out/spec_review.md" 1 "stub: transfer refused" "$IA_IN_C" "" "$TESTDIR/step1_19c.sh"
[ "$IA_RC" -ne 0 ] && ok "19c: a failed (not absent) optional input artifact fails the pod" \
  || fail "19c: a failed (not absent) optional input artifact fails the pod ($IA_OUT)"
grep -q "input artifact could not be fetched: spec_review/spec_review.md" <<< "$IA_OUT" \
  && ok "19c: the failure names the key" || fail "19c: the failure names the key ($IA_OUT)"
jq -e '.status == "failed" and (.error_message | contains("spec_review/spec_review.md")) and (.error_message | contains("stub: transfer refused"))' \
  "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
  && ok "19c: callback names the key and carries the stub's stderr" \
  || fail "19c: callback names the key and carries the stub's stderr ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

# 19d: a REQUIRED artifact that fails outright (exit 1) gets the generic failure
# message, not the "required ... missing" wording reserved for exit 4.
IA_IN_D="$TESTDIR/in_required_failed"
run_step1_harness "org/runs/r/e/out/spec_and_plan.md" 1 "stub: connection reset" "$IA_IN_D" "" "$TESTDIR/step1_19d.sh"
[ "$IA_RC" -ne 0 ] && ok "19d: a failed (not absent) required input artifact fails the pod" \
  || fail "19d: a failed (not absent) required input artifact fails the pod ($IA_OUT)"
grep -q "input artifact could not be fetched: spec_review/spec_and_plan.md" <<< "$IA_OUT" \
  && ok "19d: the failure uses the generic (not 'missing') wording" \
  || fail "19d: the failure uses the generic (not 'missing') wording ($IA_OUT)"
jq -e '.status == "failed" and (.error_message | contains("spec_review/spec_and_plan.md")) and (.error_message | contains("stub: connection reset"))' \
  "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
  && ok "19d: callback names the key and carries the stub's stderr" \
  || fail "19d: callback names the key and carries the stub's stderr ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

# 19e: the run log is absent (exit 4) and is skipped with no callback; a run log
# that fails outright (exit 1) fails the node with a failed callback.
RUN_LOG_PATH_T="org/runs/r/run_log.md"
run_step1_harness "$RUN_LOG_PATH_T" 4 "" "$TESTDIR/in_runlog_absent" "$RUN_LOG_PATH_T" "$TESTDIR/step1_19e_absent.sh"
[ "$IA_RC" -eq 0 ] && ok "19e: an absent run log does not fail the pod" \
  || fail "19e: an absent run log does not fail the pod ($IA_OUT)"
grep -q "Run log absent, skipping" <<< "$IA_OUT" \
  && ok "19e: an absent run log is logged" || fail "19e: an absent run log is logged ($IA_OUT)"
[ ! -f "$CALLBACK_CAPTURE" ] && ok "19e: an absent run log sends no callback" \
  || fail "19e: an absent run log sends no callback ($(cat "$CALLBACK_CAPTURE"))"

run_step1_harness "$RUN_LOG_PATH_T" 1 "stub: 500 from the store" "$TESTDIR/in_runlog_failed" "$RUN_LOG_PATH_T" "$TESTDIR/step1_19e_failed.sh"
[ "$IA_RC" -ne 0 ] && ok "19e: a run log that fails outright fails the pod" \
  || fail "19e: a run log that fails outright fails the pod ($IA_OUT)"
jq -e '.status == "failed" and (.error_message | contains("org/runs/r/run_log.md")) and (.error_message | contains("stub: 500 from the store"))' \
  "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
  && ok "19e: the failed run log's callback names it and carries the stub's stderr" \
  || fail "19e: the failed run log's callback names it and carries the stub's stderr ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

# 19g: the excerpt keeps the end of the CLI's stderr, where its verdict is: a
# retried failure prints one line per attempt first, which a 200-byte head would
# fill before the final cause.
IA_LONG_ERR=""
for n in 1 2 3; do
  IA_LONG_ERR+="artifact: GET org/runs/0123456789abcdef0123456789abcdef/0123456789abcdef/out/spec_review.md (attempt $n/5): HTTP 503"$'\n'
done
IA_LONG_ERR+="ERROR: transfer failed (HTTP 403)"
run_step1_harness "org/runs/r/e/out/spec_review.md" 1 "$IA_LONG_ERR" "$TESTDIR/in_long_err" "" "$TESTDIR/step1_19g.sh"
jq -e '(.error_message | contains("ERROR: transfer failed (HTTP 403)")) and (.error_message | contains("attempt 1/5") | not)' \
  "$CALLBACK_CAPTURE" >/dev/null 2>&1 \
  && ok "19g: the callback excerpts the CLI's final verdict, not its first attempts" \
  || fail "19g: the callback excerpts the CLI's final verdict, not its first attempts ($(cat "$CALLBACK_CAPTURE" 2>/dev/null))"

# 19f: the stub's stderr is excerpted, not discarded to /dev/null — a structural
# check on the extracted fragment itself, so it can't pass by coincidence of what
# a particular scenario's stub happened to print.
STEP1_FRAGMENT=$(awk '/^# --- Step 1: Pull input artifacts/{f=1} /^# --- Step 2: Configure/{f=0} f' "$ENTRYPOINT")
grep -qF 'INPUT_ERR_FILE' <<< "$STEP1_FRAGMENT" \
  && ok "19f: input artifact fetches capture stderr to a file" \
  || fail "19f: input artifact fetches capture stderr to a file"
grep -F 'artifact get' <<< "$STEP1_FRAGMENT" | grep -qF '2>/dev/null' \
  && fail "19f: Step 1 still suppresses artifact stderr to /dev/null" \
  || ok "19f: Step 1 no longer suppresses artifact stderr to /dev/null"

# --- Test 20: absent required_input_artifacts key — every input is best-effort ---
IA_LEGACY="$TESTDIR/config_legacy_inputs.json"
cat > "$IA_LEGACY" <<'EOF'
{"input_artifacts": {"run_input/notes.md": "org/runs/r/run_input/notes.md"}}
EOF
LEGACY_REQUIRED=$(jq -r '.required_input_artifacts // [] | .[]' "$IA_LEGACY")
[ -z "$LEGACY_REQUIRED" ] && ok "absent required_input_artifacts parses to empty" \
  || fail "absent required_input_artifacts parses to empty"

# --- Test 21: failure safety net — in-progress work is pushed before reporting ---
# Runs the real safety-net block against real git repos (a bare repo standing in for
# origin) rather than a hand-copied re-implementation, so the commit/push decisions
# under test are the ones that ship. Same extract-the-fragment style as Test 19.
SN_BRANCH="choruskube-run-test"

sn_setup_repo() {
  # $1 = repo name, $2 = run branch to check out ("" leaves it on main)
  local name="$1" branch="$2"
  local remote="$TESTDIR/$name.git" work="$TESTDIR/$name"
  git init -q --bare "$remote"
  git init -q "$work"
  git -C "$work" config user.email "agent@choruskube.local"
  git -C "$work" config user.name "ChorusKube Agent"
  git -C "$work" config commit.gpgsign false
  echo seed > "$work/seed.txt"
  git -C "$work" add -A
  git -C "$work" commit -q -m seed
  git -C "$work" branch -M main
  git -C "$work" remote add origin "$remote"
  git -C "$work" push -q -u origin main
  [ -n "$branch" ] && git -C "$work" checkout -q -b "$branch"
  return 0
}

sn_build_harness() {
  # $1 = REPOS_JSON, $2 = REPO_URL, $3 = WORKING_BRANCH. A failed AI node with no
  # result text is the production case: is_error set, .result absent, last assistant
  # message empty because the cut-off landed mid-tool-call.
  {
    echo 'set -euo pipefail'
    echo 'RUN_ID=run-1'
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RESULT_STATUS=failed'
    echo 'ERROR_MESSAGE="Claude reported is_error after 3 attempts (subtype=error_max_turns)"'
    echo 'RESULT=""'
    printf 'REPOS_JSON=%q\n' "$1"
    printf 'REPO_URL=%q\n' "$2"
    printf 'WORKING_BRANCH=%q\n' "$3"
    awk '/^# --- Failure safety net/{f=1} /^# --- Quota park:/{f=0} f' "$ENTRYPOINT"
    echo 'echo "FINAL_STATUS:$RESULT_STATUS"'
    echo 'echo "$RESULT"'
  }
}

# 21a: multi-repo — a dirty repo is committed and pushed, a clean one is not
sn_setup_repo repo-a "$SN_BRANCH"
sn_setup_repo repo-b "$SN_BRANCH"
echo "new work" > "$TESTDIR/repo-a/feature.txt"
SN_REPOS_JSON=$(jq -nc --arg pa "$TESTDIR/repo-a" --arg pb "$TESTDIR/repo-b" --arg br "$SN_BRANCH" \
  '[{name:"repo-a",local_path:$pa,working_branch:$br},{name:"repo-b",local_path:$pb,working_branch:$br}]')
sn_build_harness "$SN_REPOS_JSON" "" "" > "$TESTDIR/safety_multi.sh"
set +e
SN_OUT_A=$(bash "$TESTDIR/safety_multi.sh" 2>&1)
SN_RC_A=$?
set -e
[ "$SN_RC_A" -eq 0 ] && ok "safety net exits clean on a failed node" \
  || fail "safety net exits clean on a failed node ($SN_OUT_A)"
[ "$(git -C "$TESTDIR/repo-a" rev-list --count HEAD)" = "2" ] \
  && ok "dirty repo gets a commit" || fail "dirty repo gets a commit"
[ "$(git -C "$TESTDIR/repo-a.git" rev-parse "$SN_BRANCH")" = "$(git -C "$TESTDIR/repo-a" rev-parse HEAD)" ] \
  && ok "dirty repo's commit reaches origin" || fail "dirty repo's commit reaches origin"
[ "$(git -C "$TESTDIR/repo-b" rev-list --count HEAD)" = "1" ] \
  && ok "clean repo gets no empty commit" || fail "clean repo gets no empty commit"
grep -q "repo-a: pushed $SN_BRANCH @ $(git -C "$TESTDIR/repo-a" rev-parse --short HEAD)" <<< "$SN_OUT_A" \
  && ok "result names the branch and short SHA pushed per repo" \
  || fail "result names the branch and short SHA pushed per repo"
grep -q "repo-b:" <<< "$SN_OUT_A" \
  && ok "every repo in a multi-repo run is reported" || fail "every repo in a multi-repo run is reported"
grep -q "error_max_turns" <<< "$SN_OUT_A" \
  && ok "failure result carries the original error message" \
  || fail "failure result carries the original error message"
grep -q "FINAL_STATUS:failed" <<< "$SN_OUT_A" \
  && ok "safety net leaves RESULT_STATUS failed" || fail "safety net leaves RESULT_STATUS failed"

# 21b: a second failure on the same branch pushes nothing new
# Retries reuse the run branch, so the safety net has to be idempotent — re-running
# it over an already-pushed branch must not manufacture a commit or a push.
set +e
SN_OUT_B=$(bash "$TESTDIR/safety_multi.sh" 2>&1)
SN_RC_B=$?
set -e
[ "$SN_RC_B" -eq 0 ] && ok "safety net is re-runnable on an already-pushed branch" \
  || fail "safety net is re-runnable on an already-pushed branch ($SN_OUT_B)"
[ "$(git -C "$TESTDIR/repo-a" rev-list --count HEAD)" = "2" ] \
  && ok "re-run adds no further commit" || fail "re-run adds no further commit"
grep -q "repo-a: nothing new to push" <<< "$SN_OUT_B" \
  && ok "re-run reports nothing new to push" || fail "re-run reports nothing new to push"

# 21c: a push that fails must neither crash the pod nor mask the original error
sn_setup_repo repo-c "$SN_BRANCH"
echo "new work" > "$TESTDIR/repo-c/feature.txt"
git -C "$TESTDIR/repo-c" remote set-url origin "$TESTDIR/does-not-exist.git"
SN_REPOS_C=$(jq -nc --arg p "$TESTDIR/repo-c" --arg br "$SN_BRANCH" \
  '[{name:"repo-c",local_path:$p,working_branch:$br}]')
sn_build_harness "$SN_REPOS_C" "" "" > "$TESTDIR/safety_pushfail.sh"
set +e
SN_OUT_C=$(bash "$TESTDIR/safety_pushfail.sh" 2>&1)
SN_RC_C=$?
set -e
[ "$SN_RC_C" -eq 0 ] && ok "unreachable origin does not crash the safety net" \
  || fail "unreachable origin does not crash the safety net ($SN_OUT_C)"
grep -q "error_max_turns" <<< "$SN_OUT_C" \
  && ok "push failure does not mask the original error" || fail "push failure does not mask the original error"
grep -q "FINAL_STATUS:failed" <<< "$SN_OUT_C" \
  && ok "push failure leaves RESULT_STATUS failed" || fail "push failure leaves RESULT_STATUS failed"
[ "$(git -C "$TESTDIR/repo-c" rev-list --count HEAD)" = "2" ] \
  && ok "work is still committed locally when the push fails" \
  || fail "work is still committed locally when the push fails"
grep -q "push failed" <<< "$SN_OUT_C" \
  && ok "failed push is reported in the result" || fail "failed push is reported in the result"

# 21d: a node with no run branch is left alone — its HEAD is the default branch
sn_setup_repo repo-d ""
echo "new work" > "$TESTDIR/repo-d/feature.txt"
SN_MAIN_BEFORE=$(git -C "$TESTDIR/repo-d.git" rev-parse main)
SN_REPOS_D=$(jq -nc --arg p "$TESTDIR/repo-d" '[{name:"repo-d",local_path:$p}]')
sn_build_harness "$SN_REPOS_D" "" "" > "$TESTDIR/safety_nobranch.sh"
set +e
SN_OUT_D=$(bash "$TESTDIR/safety_nobranch.sh" 2>&1)
SN_RC_D=$?
set -e
[ "$SN_RC_D" -eq 0 ] && ok "repo without a run branch does not crash the safety net" \
  || fail "repo without a run branch does not crash the safety net ($SN_OUT_D)"
[ "$(git -C "$TESTDIR/repo-d" rev-list --count HEAD)" = "1" ] \
  && ok "no run branch — nothing committed to the default branch" \
  || fail "no run branch — nothing committed to the default branch"
[ "$(git -C "$TESTDIR/repo-d.git" rev-parse main)" = "$SN_MAIN_BEFORE" ] \
  && ok "no run branch — origin's default branch is untouched" \
  || fail "no run branch — origin's default branch is untouched"
grep -q "no repository work to preserve" <<< "$SN_OUT_D" \
  && ok "empty preserve summary reported explicitly" || fail "empty preserve summary reported explicitly"

# 21e: single-repo mode uses the /workspace/repo clone and $WORKING_BRANCH
sn_setup_repo single-repo "$SN_BRANCH"
echo "new work" > "$TESTDIR/single-repo/feature.txt"
sn_build_harness "" "https://example.invalid/single-repo.git" "$SN_BRANCH" \
  | sed "s#\"/workspace/repo\"#\"$TESTDIR/single-repo\"#" > "$TESTDIR/safety_single.sh"
set +e
SN_OUT_E=$(bash "$TESTDIR/safety_single.sh" 2>&1)
SN_RC_E=$?
set -e
[ "$SN_RC_E" -eq 0 ] && ok "single-repo mode safety net exits clean" \
  || fail "single-repo mode safety net exits clean ($SN_OUT_E)"
[ "$(git -C "$TESTDIR/single-repo.git" rev-parse "$SN_BRANCH")" = "$(git -C "$TESTDIR/single-repo" rev-parse HEAD)" ] \
  && ok "single-repo mode pushes the working branch" || fail "single-repo mode pushes the working branch"

# 21f: a branch the clone rebased no longer fast-forwards origin's copy, and must still be
# pushed — a plain push is rejected, so the retry would lose the work.
sn_setup_repo repo-f "$SN_BRANCH"
echo "first" > "$TESTDIR/repo-f/feature.txt"
git -C "$TESTDIR/repo-f" add -A
git -C "$TESTDIR/repo-f" commit -q -m first
git -C "$TESTDIR/repo-f" push -q origin "HEAD:$SN_BRANCH"
git -C "$TESTDIR/repo-f" commit -q --amend -m "first, rewritten as a rebase would"
echo "more work" > "$TESTDIR/repo-f/more.txt"
SN_REPOS_F=$(jq -nc --arg p "$TESTDIR/repo-f" --arg br "$SN_BRANCH" \
  '[{name:"repo-f",local_path:$p,working_branch:$br}]')
sn_build_harness "$SN_REPOS_F" "" "" > "$TESTDIR/safety_diverged.sh"
set +e
SN_OUT_F=$(bash "$TESTDIR/safety_diverged.sh" 2>&1)
SN_RC_F=$?
set -e
[ "$SN_RC_F" -eq 0 ] && ok "diverged branch: safety net exits clean" \
  || fail "diverged branch: safety net exits clean ($SN_OUT_F)"
[ "$(git -C "$TESTDIR/repo-f.git" rev-parse "$SN_BRANCH")" = "$(git -C "$TESTDIR/repo-f" rev-parse HEAD)" ] \
  && ok "diverged branch: the rewritten branch reaches origin" \
  || fail "diverged branch: the rewritten branch reaches origin ($SN_OUT_F)"

# --- Test 22: per-node turn/retry budget — configured values win, absent keeps 100/3 ---
# The read, its validation and the defaults all sit in the budget block. Extracted alone it must
# yield the values the runtime is handed: a default applied later would leave prepare without one.
build_budget_harness() {
  # $1 = config.json fixture path
  {
    echo 'set -euo pipefail'
    printf 'CONFIG_FILE=%q\n' "$1"
    awk '/^# --- Per-node turn\/retry budget/{f=1} /^# Build system prompt/{f=0} f' "$ENTRYPOINT"
    echo 'echo "MAX_TURNS=$MAX_TURNS MAX_RETRIES=$MAX_RETRIES"'
  }
}

# 22a: both configured — the config values reach the budget variables
BUDGET_CONFIG="$TESTDIR/config_budget.json"
cat > "$BUDGET_CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test","max_turns":"250","max_retries":"5"}
EOF
build_budget_harness "$BUDGET_CONFIG" > "$TESTDIR/budget_set.sh"
BUDGET_OUT_A=$(bash "$TESTDIR/budget_set.sh")
[ "$BUDGET_OUT_A" = "MAX_TURNS=250 MAX_RETRIES=5" ] \
  && ok "configured max_turns/max_retries win over the defaults" \
  || fail "configured max_turns/max_retries win over the defaults ($BUDGET_OUT_A)"

# 22b: neither configured — today's budget, unchanged
cat > "$BUDGET_CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test"}
EOF
build_budget_harness "$BUDGET_CONFIG" > "$TESTDIR/budget_unset.sh"
BUDGET_OUT_B=$(bash "$TESTDIR/budget_unset.sh")
[ "$BUDGET_OUT_B" = "MAX_TURNS=100 MAX_RETRIES=3" ] \
  && ok "absent budget config keeps the 100-turn / 3-attempt defaults" \
  || fail "absent budget config keeps the 100-turn / 3-attempt defaults ($BUDGET_OUT_B)"

# 22c: one configured, one not — they default independently
cat > "$BUDGET_CONFIG" <<'EOF'
{"run_id":"abc","node_execution_id":"xyz","prompt":"test","max_turns":300}
EOF
build_budget_harness "$BUDGET_CONFIG" > "$TESTDIR/budget_partial.sh"
BUDGET_OUT_C=$(bash "$TESTDIR/budget_partial.sh")
[ "$BUDGET_OUT_C" = "MAX_TURNS=300 MAX_RETRIES=3" ] \
  && ok "max_turns configured alone leaves max_retries at its default" \
  || fail "max_turns configured alone leaves max_retries at its default ($BUDGET_OUT_C)"

# --- Test 23: malformed budget values fail loudly before the agent runtime is reached ---
# The whole driver, run in the golden suite's sandbox with a recording agent-runtime-claude-code
# first on PATH. A value that trips the guard must stop the driver before that runtime is called;
# the valid control proves the same run does reach it.
SANDBOX_LIB="$(dirname "${BASH_SOURCE[0]}")/../../claude-code/test/lib/agent-run-sandbox.sh"
# shellcheck source=/dev/null
source "$SANDBOX_LIB"
run_budget_guard() {
  # $1 = tag, $2 = config.json keys merged over a minimal AI node. Sets BUDGET_ERR (the run's
  # output), BUDGET_RC and BUDGET_RT_CALLS (the runtime subcommands called, one per line).
  local sb="$TESTDIR/budget-sb-$1" scn="$TESTDIR/budget-scn-$1"
  mkdir -p "$sb" "$scn"
  jq -n --argjson extra "$2" '{run_id: "r", node_execution_id: "e", prompt: "p", output_path: "acme/runs/r/e/out/", runtime: "claude-code",
    callback_url: "http://api.invalid/internal/runs/r/node-executions/e/callback"} + $extra' > "$scn/config.json"
  printf 'JOB_SECRET=fake-job-secret-0123456789\n' > "$scn/env"
  BUDGET_RC=setup BUDGET_ERR="" BUDGET_RT_CALLS=""
  sandbox_init "$sb" && sandbox_install "$sb" || return 0
  printf '#!/bin/bash\necho "$1" >> %q\n' "$sb/calls/runtime.log" > "$sb/fakebin/agent-runtime-claude-code"
  chmod +x "$sb/fakebin/agent-runtime-claude-code"
  sandbox_run "$sb" "$scn" || true
  BUDGET_RC=$(cat "$sb/calls/exit-code" 2>/dev/null || echo missing)
  BUDGET_ERR=$(cat "$sb/run.log" 2>/dev/null || true)
  BUDGET_RT_CALLS=$(cat "$sb/calls/runtime.log" 2>/dev/null || true)
}

assert_budget_rejected() {
  # $1 = label, $2 = config.json keys, $3 = substring the error must name
  run_budget_guard "$(printf '%s' "$1" | tr -c 'A-Za-z0-9' -)" "$2"
  [ "$BUDGET_RC" != 0 ] && [ "$BUDGET_RC" != setup ] && [ "$BUDGET_RC" != missing ] \
    && ok "$1 exits non-zero" || fail "$1 exits non-zero (rc=$BUDGET_RC)"
  grep -qF "$3" <<< "$BUDGET_ERR" \
    && ok "$1 logs a clear error" || fail "$1 logs a clear error ($BUDGET_ERR)"
  [ -z "$BUDGET_RT_CALLS" ] \
    && ok "$1 fires before the agent runtime is called" || fail "$1 reached the agent runtime ($BUDGET_RT_CALLS)"
}

assert_budget_rejected "non-numeric max_turns" \
  '{"max_turns":"many"}' \
  "unsupported max_turns value 'many'"
assert_budget_rejected "zero max_turns" \
  '{"max_turns":0}' \
  "unsupported max_turns value '0'"
assert_budget_rejected "negative max_retries" \
  '{"max_retries":-1}' \
  "unsupported max_retries value '-1'"
assert_budget_rejected "whitespace-only max_retries" \
  '{"max_retries":"  "}' \
  "must be a positive integer"
run_budget_guard valid-control '{"max_turns":5,"max_retries":2}'
grep -qx prepare <<< "$BUDGET_RT_CALLS" \
  && ok "a valid budget runs on into the agent runtime's prepare (control)" \
  || fail "a valid budget runs on into the agent runtime's prepare (control: rc=$BUDGET_RC calls='$BUDGET_RT_CALLS')"

# --- Test 24: MAX_RETRIES bounds every attempt loop, and they share one counter ---
# The main retry, artifact-enforcement, decision-verification, PR-verification and
# escalation-artifact-enforcement loops deliberately share $ATTEMPT so the budget caps total
# attempts across all phases, not per phase (each phase only gets whatever budget the
# earlier ones didn't already spend, and the escalation gate — which runs last, see Test 25 —
# may get none). A per-node max_retries is only meaningful if that stays true.
ATTEMPT_LOOPS=$(grep -cF '[ $ATTEMPT -lt $MAX_RETRIES ]' "$ENTRYPOINT")
[ "$ATTEMPT_LOOPS" -eq 5 ] \
  && ok "all five attempt loops are bounded by the shared \$ATTEMPT/\$MAX_RETRIES pair" \
  || fail "all five attempt loops are bounded by the shared \$ATTEMPT/\$MAX_RETRIES pair (found $ATTEMPT_LOOPS)"

# --- Test 25: the escalation gate runs after every phase that can resume the session ---
# The gate reads the decision the agent submitted, but each verification phase can resume
# the agent, and a resumed agent can call report-result. A gate placed before any of them
# reads a decision that isn't final yet: an agent that escalates while answering the
# PR-verification retry prompt sails past a gate that already ran, and the completion is
# then rejected server-side for a missing escalation.md. The gate must therefore sit after
# the last session-resuming phase (PR verification) and still before the upload, which is
# the point after which no repair can reach object storage.
ESC_LINE=$(grep -nF -- '# --- Escalation artifact enforcement ---' "$ENTRYPOINT" | cut -d: -f1)
PR_LINE=$(grep -nF -- 'PR_CHECK_OUTPUT=$(check-prs 2>&1)' "$ENTRYPOINT" | head -1 | cut -d: -f1)
UPLOAD_LINE=$(grep -nF -- '# --- Step 5: Push output artifacts via presigned URLs ---' "$ENTRYPOINT" | cut -d: -f1)
[ -n "$ESC_LINE" ] && [ -n "$PR_LINE" ] && [ -n "$UPLOAD_LINE" ] \
  && ok "escalation gate, PR verification and the upload are all locatable" \
  || fail "escalation gate, PR verification and the upload are all locatable (esc=$ESC_LINE pr=$PR_LINE upload=$UPLOAD_LINE)"
[ "$ESC_LINE" -gt "$PR_LINE" ] \
  && ok "escalation gate runs after PR verification, the last phase that can resume the session" \
  || fail "escalation gate runs after PR verification (esc at $ESC_LINE, PR verification at $PR_LINE)"
[ "$ESC_LINE" -lt "$UPLOAD_LINE" ] \
  && ok "escalation gate still runs before the artifact upload" \
  || fail "escalation gate still runs before the artifact upload (esc at $ESC_LINE, upload at $UPLOAD_LINE)"

# --- Test 26: the escalation repair prompt offers withdrawal as well as escalation.md ---
# By the time the gate runs, the blocker that prompted the escalation may already be
# resolved — that is exactly how a stale decision arises. Telling the agent only to write
# escalation.md forces it to document an escalation it no longer means; it needs the second
# exit too.
grep -qF -- 'report-result --withdraw' "$ENTRYPOINT" \
  && ok "entrypoint.sh tells the agent how to withdraw a decision" \
  || fail "entrypoint.sh tells the agent how to withdraw a decision"

# --- Test 27: the last verification phase preserves an earlier phase's diagnosis ---
# Whichever phase runs last owns the risk of clobbering ERROR_MESSAGE: every phase sets it
# on failure, and the persisted message should name the more fundamental problem rather than
# only the last thing checked. PR verification carried this append-don't-overwrite rule while
# it was last; the escalation gate inherited the position, so it has to inherit the rule.
ESC_BLOCK=$(awk '/# --- Escalation artifact enforcement ---/,/^fi$/' "$ENTRYPOINT")
grep -qF 'additionally' <<< "$ESC_BLOCK" \
  && ok "the escalation gate appends to an earlier phase's ERROR_MESSAGE instead of overwriting it" \
  || fail "the escalation gate appends to an earlier phase's ERROR_MESSAGE instead of overwriting it"

# --- Test: the runtime finishes inline, after the last phase that can resume it ---
# Whatever the runtime left running must stop before the safety net commits the work it may
# still be editing; an early exit ends the container, so the EXIT trap need stop only the heartbeat.
# || true: a missing marker must fail this test by name, not end the suite.
FINISH_LINE=$(grep -nxF -- '# --- Agent runtime: finish ---' "$ENTRYPOINT" | cut -d: -f1 || true)
NET_LINE=$(grep -nF -- '# --- Failure safety net' "$ENTRYPOINT" | cut -d: -f1 || true)
FINISH_BLOCK=$(awk '/^# --- Agent runtime: finish ---/{f=1} /^# --- Failure safety net/{f=0} f' "$ENTRYPOINT")
[ -n "$FINISH_LINE" ] && [ -n "$NET_LINE" ] && [ -n "$ESC_LINE" ] \
  && [ "$FINISH_LINE" -gt "$ESC_LINE" ] && [ "$FINISH_LINE" -lt "$NET_LINE" ] \
  && grep -qx 'runtime_finish' <<< "$FINISH_BLOCK" \
  && ok "runtime_finish runs inline between the last verification phase and the safety net" \
  || fail "runtime_finish runs inline between the last verification phase and the safety net (finish=$FINISH_LINE esc=$ESC_LINE net=$NET_LINE)"
TRAP_FN=$(awk '/^cleanup_heartbeat\(\) \{/{f=1} f{print} f && /^}/{exit}' "$ENTRYPOINT")
[ "$TRAP_FN" = "$(printf '%s\n' 'cleanup_heartbeat() {' '    kill $HEARTBEAT_PID 2>/dev/null || true' '}')" ] \
  && grep -qx 'trap cleanup_heartbeat EXIT' "$ENTRYPOINT" \
  && ok "the EXIT trap stops only the heartbeat" || fail "the EXIT trap stops only the heartbeat ($TRAP_FN)"

# --- Test 19: needs_pr field parsing (mirrors Test 10's need_decision coverage) ---
# A regression here (e.g. a typo turning .needs_pr into .need_pr) would silently disable
# the entire PR-completion gate feature with nothing else in this suite to catch it: the
# Go-side orchestrator tests only prove config.json gets written correctly, not that
# entrypoint.sh reads it back, and the E2E/mock-agent path never exercises this field
# either (NEED_PR is gated on EXECUTOR_TYPE != script, same as NEED_DECISION).
#
# The two jq assertions below exercise the `// false` idiom against sample JSON in
# isolation — they'd pass identically even if entrypoint.sh's own extraction line used
# a different field name entirely, so on their own they don't actually guard against the
# typo they're introduced to catch. The third assertion closes that gap by asserting on
# entrypoint.sh's own literal extraction line, the same way Test 20 below already does
# for the PR-verification block — confirmed by empirically reintroducing the exact
# `.needs_pr` -> `.need_pr` typo into entrypoint.sh and re-running this suite: without
# this third assertion, all tests still passed.
cat > "$CONFIG" <<'EOF'
{"run_id":"x","node_execution_id":"y","prompt":"z","needs_pr":true}
EOF
NEED_PR=$(jq -r '.needs_pr // false' "$CONFIG")
[ "$NEED_PR" = "true" ] && ok "needs_pr=true parsed" || fail "needs_pr=true parsed"

cat > "$CONFIG" <<'EOF'
{"run_id":"x","node_execution_id":"y","prompt":"z"}
EOF
NEED_PR=$(jq -r '.needs_pr // false' "$CONFIG")
[ "$NEED_PR" = "false" ] && ok "needs_pr absent defaults to false" || fail "needs_pr absent defaults to false"

grep -q "jq -r '\.needs_pr // false'" "$ENTRYPOINT" \
  && ok "entrypoint.sh itself extracts NEED_PR via .needs_pr (not just this test's own jq idiom)" \
  || fail "entrypoint.sh itself extracts NEED_PR via .needs_pr (not just this test's own jq idiom)"

# --- Test: repo_sessions field parsing — absent reads as false, the single-session path ---
cat > "$CONFIG" <<'EOF'
{"run_id":"x","node_execution_id":"y","prompt":"z","repo_sessions":true}
EOF
REPO_SESSIONS=$(jq -r '.repo_sessions // false' "$CONFIG")
[ "$REPO_SESSIONS" = "true" ] && ok "repo_sessions=true parsed" || fail "repo_sessions=true parsed"

cat > "$CONFIG" <<'EOF'
{"run_id":"x","node_execution_id":"y","prompt":"z"}
EOF
REPO_SESSIONS=$(jq -r '.repo_sessions // false' "$CONFIG")
[ "$REPO_SESSIONS" = "false" ] && ok "repo_sessions absent defaults to false" || fail "repo_sessions absent defaults to false"

grep -qF "REPO_SESSIONS=\$(jq -r '.repo_sessions // false' \"\$CONFIG_FILE\")" "$ENTRYPOINT" \
  && ok "entrypoint.sh itself extracts REPO_SESSIONS via .repo_sessions // false" \
  || fail "entrypoint.sh itself extracts REPO_SESSIONS via .repo_sessions // false"

# --- Test: Step 3's extraction still spans the whole clone step ---
# Image tests cut Step 3 at its first unindented `fi`; an unindented `fi` added inside it
# would silently cut the multi-repo clone, or the legacy branch after it, out of them.
STEP3_BLOCK=$(awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT")
grep -qF 'git clone --depth 1 --no-single-branch "$repo_url" "$repo_path"' <<< "$STEP3_BLOCK" \
  && grep -qF "done < <(echo \"\$REPOS_JSON\" | jq -c '.[]')" <<< "$STEP3_BLOCK" \
  && ok "Step 3 extraction contains the multi-repo clone loop" \
  || fail "Step 3 extraction contains the multi-repo clone loop"
grep -qF 'elif [ -n "$REPO_URL" ]; then' <<< "$STEP3_BLOCK" \
  && ok "Step 3 extraction runs on into the legacy single-repo branch" \
  || fail "Step 3 extraction runs on into the legacy single-repo branch"
# The runtime's section exists only once its prepare ran, which follows the clones.
WS_SECTION_BLOCK=$(awk '/^# --- Workspace section of the system prompt ---/{f=1} /^# Narrate the Task identity/{f=0} f' "$ENTRYPOINT")
grep -qF '${RUNTIME_PROMPT_SECTION}' <<< "$WS_SECTION_BLOCK" \
  && grep -qF '## Multi-Repository Workspace' <<< "$WS_SECTION_BLOCK" \
  && ! grep -qF '## Multi-Repository Workspace' <<< "$STEP3_BLOCK" \
  && ok "both system-prompt sections live in the workspace-section block, not in Step 3" \
  || fail "both system-prompt sections live in the workspace-section block, not in Step 3"

# --- Test 20: entrypoint.sh's PR-verification block branches on check-prs's exit
# status (not stdout text, unlike DECISION's "(none)" string-equality idiom), and
# captures check-prs's stderr diagnostics too so a loud failure actually
# reaches the retry prompt / final error message instead of being silently dropped ---
grep -q "PR verification" "$ENTRYPOINT" \
  && ok "entrypoint narrates a PR verification block" || fail "entrypoint narrates a PR verification block"
grep -q 'PR_CHECK_STATUS=\$?' "$ENTRYPOINT" \
  && ok "PR verification branches on check-prs's exit status" || fail "PR verification branches on check-prs's exit status"
grep -q 'check-prs 2>&1' "$ENTRYPOINT" \
  && ok "PR verification captures check-prs's stderr, not just stdout" || fail "PR verification captures check-prs's stderr, not just stdout"

# --- Test: script-path RESULT points at the index only when one exists ---
# Not every script node runs run-all-tests (E2eTestDataSeeder wires ~10 script nodes to
# mock-agent.sh scenarios that write no test_report.md), so the index wording can't be
# unconditional — it has to be guarded by the file actually existing, with the original
# raw-output wording surviving as the fallback for everyone else.
ENTRY="$(dirname "${BASH_SOURCE[0]}")/../entrypoint.sh"
grep -qF 'RESULT="Read test_report.md' "$ENTRY" \
    && ok "script RESULT points at test_report.md" \
    || fail "script RESULT points at test_report.md"
grep -qF 'if [ -f /workspace/out/test_report.md ]; then' "$ENTRY" \
    && ok "index RESULT is guarded by a test_report.md existence check" \
    || fail "index RESULT is guarded by a test_report.md existence check"
grep -qF 'RESULT="Read test_output.txt for full script output"' "$ENTRY" \
    && ok "raw-output RESULT fallback is present for script nodes with no index" \
    || fail "raw-output RESULT fallback is present for script nodes with no index"

# --- Test: script-path RESULT behaves correctly for both branches (behavioral) ---
# Extracts the real fragment (SCRIPT_OUTPUT capture through the RESULT if/else) rather
# than a hand-copied reimplementation, same technique as Tests 19/21/22. Matched by exact
# line text, not a regex, so "set +e"'s literal `+` needs no escaping. API_SERVER_URL is
# left empty so the decision-submission curl call is skipped, the same guard the real
# script relies on. /workspace/out is swapped for a temp dir via sed (that path isn't
# writable outside a pod), mirroring Test 21e's swap of /workspace/repo.
build_script_result_harness() {
  # $1 = temp dir standing in for /workspace/out, $2 = COMMAND to eval, $3 = config.json (default {}),
  # $4 = API_SERVER_URL (default none: no decision is submitted)
  local config="$1.config.json" config_json='{}'
  [ $# -lt 3 ] || config_json="$3"
  printf '%s\n' "$config_json" > "$config"
  {
    echo 'set -euo pipefail'
    printf 'API_SERVER_URL=%q\n' "${4:-}"
    echo 'export API_SERVER_URL'
    echo 'RUN_ID=r-1; NODE_EXECUTION_ID=e-1; JOB_SECRET=test-job-secret'
    printf 'CONFIG_FILE=%q\n' "$config"
    printf 'COMMAND=%q\n' "$2"
    awk '$0=="  set +e"{f=1} $0=="else"{f=0} f' "$ENTRY" | sed "s#/workspace/out#$1#g"
    echo 'echo "RESULT_IS:$RESULT"'
    echo 'echo "DECISION_IS:$SCRIPT_DECISION"'
  }
}

# with-index: the command writes test_report.md itself, same as run-all-tests would
SR_DIR_A="$TESTDIR/script_result_index"
build_script_result_harness "$SR_DIR_A" \
  "mkdir -p \"$SR_DIR_A\" && printf 'verdict: pass' > \"$SR_DIR_A/test_report.md\"" \
  > "$TESTDIR/script_result_index.sh"
SR_OUT_A=$(bash "$TESTDIR/script_result_index.sh")
grep -qF 'RESULT_IS:Read test_report.md first' <<< "$SR_OUT_A" \
  && ok "RESULT points at the index when the command writes one" \
  || fail "RESULT points at the index when the command writes one ($SR_OUT_A)"
[ -f "$SR_DIR_A/test_output.txt" ] \
  && ok "test_output.txt still written when an index exists" \
  || fail "test_output.txt still written when an index exists"

# without-index: a plain script node (e.g. a mock-agent.sh scenario) writes no report
SR_DIR_B="$TESTDIR/script_result_noindex"
build_script_result_harness "$SR_DIR_B" "printf 'plain command output'" \
  > "$TESTDIR/script_result_noindex.sh"
SR_OUT_B=$(bash "$TESTDIR/script_result_noindex.sh")
grep -qF 'RESULT_IS:Read test_output.txt for full script output' <<< "$SR_OUT_B" \
  && ok "RESULT falls back to raw output when no index was written" \
  || fail "RESULT falls back to raw output when no index was written ($SR_OUT_B)"
[ -f "$SR_DIR_B/test_output.txt" ] \
  && ok "test_output.txt still written when no index exists" \
  || fail "test_output.txt still written when no index exists"

# --- Test: the story commit check runs after a passing script and can fail it ---
# A stub story-commit-check on PATH prints a miss and exits STUB_COMMIT_CHECK_EXIT, and records
# each call so a case can tell a skipped check from a passing one.
CC_BIN="$TESTDIR/commit_check_bin"
mkdir -p "$CC_BIN"
export CC_CALLS="$TESTDIR/commit_check_calls"
cat > "$CC_BIN/story-commit-check" <<'STUB'
#!/bin/bash
echo called >> "$CC_CALLS"
echo "Task 'Wire the API' (t-2): no commit for it on mock-repo's tested branch"
exit "${STUB_COMMIT_CHECK_EXIT:-1}"
STUB
chmod +x "$CC_BIN/story-commit-check"

# A stub curl answers the decision submission with STUB_DECISION_BODY and STUB_DECISION_HTTP, and
# keeps the body it was sent.
export CC_SENT="$TESTDIR/commit_check_sent"
cat > "$CC_BIN/curl" <<'STUB'
#!/bin/bash
while [ $# -gt 0 ]; do
  [ "$1" != "-d" ] || printf '%s' "$2" > "$CC_SENT"
  shift
done
BODY='{"decision":"ok"}'
[ -z "${STUB_DECISION_BODY:-}" ] || BODY="$STUB_DECISION_BODY"
printf '%s\n%s\n' "$BODY" "${STUB_DECISION_HTTP:-200}"
STUB
chmod +x "$CC_BIN/curl"

run_commit_check_case() {
  # $1 = case dir, $2 = COMMAND, $3 = config.json, $4 = API_SERVER_URL; sets CC_OUT and CC_DIR
  CC_DIR="$TESTDIR/$1"
  : > "$CC_CALLS"
  : > "$CC_SENT"
  build_script_result_harness "$CC_DIR" "$2" "$3" "${4:-}" > "$CC_DIR.sh"
  CC_OUT=$(PATH="$CC_BIN:$PATH" bash "$CC_DIR.sh")
}

run_commit_check_case cc_fails "printf 'all tests passed'" '{"story_commit_check":true}'
grep -qx 'DECISION_IS:failed' <<< "$CC_OUT" \
  && ok "story_commit_check: a failing check fails a passing script" \
  || fail "story_commit_check: a failing check fails a passing script ($CC_OUT)"
grep -qF "Task 'Wire the API' (t-2)" "$CC_DIR/test_output.txt" && grep -qF 'all tests passed' "$CC_DIR/test_output.txt" \
  && ok "story_commit_check: its output follows the script's in test_output.txt" \
  || fail "story_commit_check: its output follows the script's in test_output.txt ($(cat "$CC_DIR/test_output.txt"))"

# The script's own index says every test passed, so the miss has to be in it too.
run_commit_check_case cc_fails_index \
  "mkdir -p \"$TESTDIR/cc_fails_index\" && printf '# Test Report\n' > \"$TESTDIR/cc_fails_index/test_report.md\"" \
  '{"story_commit_check":true}'
grep -qx 'DECISION_IS:failed' <<< "$CC_OUT" && grep -qF "Task 'Wire the API' (t-2)" "$CC_DIR/test_report.md" \
  && grep -qx '## Story commit check' "$CC_DIR/test_report.md" \
  && ok "story_commit_check: a miss is appended to test_report.md when the script wrote one" \
  || fail "story_commit_check: a miss is appended to test_report.md ($CC_OUT / $(cat "$CC_DIR/test_report.md" 2>&1))"

STUB_COMMIT_CHECK_EXIT=0 run_commit_check_case cc_passes "printf 'all tests passed'" '{"story_commit_check":true}'
grep -qx 'DECISION_IS:passed' <<< "$CC_OUT" && [ -s "$CC_CALLS" ] \
  && ok "story_commit_check: a passing check keeps the pass" \
  || fail "story_commit_check: a passing check keeps the pass ($CC_OUT)"

run_commit_check_case cc_absent "printf 'all tests passed'" '{}'
grep -qx 'DECISION_IS:passed' <<< "$CC_OUT" && [ ! -s "$CC_CALLS" ] \
  && ok "story_commit_check: absent from config.json, the check does not run" \
  || fail "story_commit_check: absent from config.json, the check does not run ($CC_OUT)"

run_commit_check_case cc_script_failed "exit 3" '{"story_commit_check":true}'
grep -qx 'DECISION_IS:failed' <<< "$CC_OUT" && [ ! -s "$CC_CALLS" ] \
  && ok "story_commit_check: a failing script is not checked" \
  || fail "story_commit_check: a failing script is not checked ($CC_OUT)"

# The api-server refuses Test's passed without the check's pass, so the pass travels with the decision.
STUB_COMMIT_CHECK_EXIT=0 run_commit_check_case cc_sends_pass "printf 'all tests passed'" \
  '{"story_commit_check":true}' http://api.test
[ "$(jq -c . "$CC_SENT")" = '{"decision":"passed","storyCommitCheck":"passed"}' ] \
  && ok "story_commit_check: a passing check is reported with the decision" \
  || fail "story_commit_check: a passing check is reported with the decision ($(cat "$CC_SENT"))"

run_commit_check_case cc_sends_failure "printf 'all tests passed'" '{"story_commit_check":true}' http://api.test
[ "$(jq -c . "$CC_SENT")" = '{"decision":"failed"}' ] \
  && ok "story_commit_check: a failed check reports no pass" \
  || fail "story_commit_check: a failed check reports no pass ($(cat "$CC_SENT"))"

run_commit_check_case cc_sends_plain "printf 'all tests passed'" '{}' http://api.test
[ "$(jq -c . "$CC_SENT")" = '{"decision":"passed"}' ] \
  && ok "story_commit_check: a node without the check reports no pass of it" \
  || fail "story_commit_check: a node without the check reports no pass of it ($(cat "$CC_SENT"))"

# A refusal says why: an older api-server answer would otherwise leave only the status code.
STUB_DECISION_HTTP=409 STUB_DECISION_BODY='{"message":"Cannot finish with passed: upgrade"}' \
  run_commit_check_case cc_refused "printf 'all tests passed'" '{}' http://api.test
grep -qF 'WARNING: Decision submission returned HTTP 409 (non-fatal): {"message":"Cannot finish with passed: upgrade"}' \
  <<< "$CC_OUT" \
  && ok "a refused decision prints the api-server's reason" \
  || fail "a refused decision prints the api-server's reason ($CC_OUT)"

# --- The AI path's result branches, run for real with run_agent stubbed ---
# Attempt 1 through the result branches, with the real quota helper. Each run_agent call takes
# the next line of a queue: outcome|session_id|final_text|partial_text|error|resume_at.
build_branch_harness() {
  # $1 = queue file, $2 = call log (one "<first prompt line>|<resume session>" per call)
  {
    echo 'set -euo pipefail'
    printf 'QUEUE=%q\nCALL_LOG=%q\n' "$1" "$2"
    echo 'MAX_RETRIES=3; ATTEMPT=1; RESUME_SESSION_ID=""; RESUME_PROMPT="resume"; FULL_PROMPT="the full prompt"'
    echo 'QUOTA_RESET_AT=""; RESULT="completed"; RESULT_STATUS=completed; ERROR_MESSAGE=""'
    echo 'RUNTIME_CAPS="effort quota_park repo_sessions resume skills"; ATTEMPT_PROMPT=""'
    awk '/^runtime_has\(\) \{/{f=1} f{print} f && /^}/{f=0}' "$ENTRYPOINT"
    awk '/^run_followup\(\) \{/{f=1} f{print} f && /^}/{f=0}' "$ENTRYPOINT"
    cat <<'STUB'
run_agent() {
  local n line
  n=$(( $(wc -l < "$CALL_LOG" | tr -d ' ') + 1 ))
  printf '%s|%s\n' "${1%%$'\n'*}" "${2:-}" >> "$CALL_LOG"
  line=$(sed -n "${n}p" "$QUEUE")
  IFS='|' read -r AGENT_OUTCOME AGENT_SESSION_ID AGENT_RESULT AGENT_PARTIAL_TEXT AGENT_ERROR AGENT_RESUME_AT <<< "$line"
  AGENT_IS_ERROR=true
  [ "$AGENT_OUTCOME" != completed ] || AGENT_IS_ERROR=false
  AGENT_TURNS=1
}
STUB
    awk '/^  # Helper: \(re-\)decide/{f=1} /^  # Prepend Run ID/{f=0} f' "$ENTRYPOINT"
    awk '/^  # Attempt 1:/{f=1} /^  # \$ATTEMPT is shared/{f=0} f' "$ENTRYPOINT"
    echo 'printf "STATUS:%s\nERROR:%s\nRESULT:%s\nATTEMPTS:%s\nQUOTA:%s\n" "$RESULT_STATUS" "$ERROR_MESSAGE" "$RESULT" "$ATTEMPT" "$QUOTA_RESET_AT"'
  }
}
BR_N=0
run_branches() {
  # $@ = queue lines. Sets BR_OUT, BR_RC and BR_CALLS.
  BR_N=$((BR_N + 1))
  local q="$TESTDIR/branch_$BR_N.queue" log="$TESTDIR/branch_$BR_N.calls"
  printf '%s\n' "$@" > "$q"
  : > "$log"
  build_branch_harness "$q" "$log" > "$TESTDIR/branch_$BR_N.sh"
  BR_RC=0
  BR_OUT=$(bash "$TESTDIR/branch_$BR_N.sh" 2>&1) || BR_RC=$?
  BR_CALLS=$(cat "$log")
}
br_has() { grep -qxF "$1" <<< "$BR_OUT"; }

# An error outcome reports the runtime's own error, then the attempts it took.
MAXT_ERR='Claude reported is_error (subtype=error_max_turns, terminal_reason=max_turns): Reached maximum number of turns (100)'
run_branches "max_turns|s1||half|$MAXT_ERR|" "max_turns|s1||half|$MAXT_ERR|" "max_turns|s1||half|$MAXT_ERR|"
if [ "$BR_RC" = 0 ] && br_has "ERROR:$MAXT_ERR (after 3 attempts)" && br_has 'STATUS:failed' && br_has 'RESULT:half' \
    && br_has 'ATTEMPTS:3'; then
  ok "an error outcome's message is the runtime's error, then (after N attempts)"
else
  fail "an error outcome's message is the runtime's error, then (after N attempts) (rc=$BR_RC: $BR_OUT)"
fi
[ "$BR_CALLS" = "$(printf '%s\n' 'the full prompt|' 'Your previous session was interrupted before producing a final result. Either you were cut off mid-task and should continue where you left off, or you completed the work but forgot to write your result as a final message. Please complete the task and provide your result as your final response.|s1' 'Your previous session was interrupted before producing a final result. Either you were cut off mid-task and should continue where you left off, or you completed the work but forgot to write your result as a final message. Please complete the task and provide your result as your final response.|s1')" ] \
  && ok "the retry loop resumes the session with today's retry prompt" \
  || fail "the retry loop resumes the session with today's retry prompt ($BR_CALLS)"

NORES_ERR='Claude produced no result (last subtype=none, exit=1)'
run_branches "error|s1||cut|$NORES_ERR|" "error|s1||cut|$NORES_ERR|" "error|s1||cut|$NORES_ERR|"
br_has "ERROR:$NORES_ERR (after 3 attempts)" && br_has 'RESULT:cut' \
  && ok "a stream with no result reads as the runtime's error, then (after N attempts)" \
  || fail "a stream with no result reads as the runtime's error, then (after N attempts) ($BR_OUT)"

run_branches "completed|s1||partial||" "completed|s1||partial||" "completed|s1||partial||"
br_has 'ERROR:the agent produced no result after 3 attempts' && br_has 'STATUS:failed' && br_has 'RESULT:partial' \
  && ok "a completed run with no final text reports that the agent produced no result" \
  || fail "a completed run with no final text reports that the agent produced no result ($BR_OUT)"

# The retry is keyed on the final text, never on the outcome: an error with text is not resumed.
run_branches "error|s1|API Error: 500||Claude reported is_error (subtype=error_during_execution)|"
br_has 'ATTEMPTS:1' && br_has 'ERROR:Claude reported is_error (subtype=error_during_execution) (after 1 attempts)' \
  && br_has 'RESULT:API Error: 500' && [ "$(grep -c . <<< "$BR_CALLS")" = 1 ] \
  && ok "an error outcome with final text is not retried" || fail "an error outcome with final text is not retried ($BR_OUT / $BR_CALLS)"
run_branches "completed|s1||||" "completed|s1|done|||"
br_has 'ATTEMPTS:2' && br_has 'STATUS:completed' && br_has 'RESULT:done' && br_has 'ERROR:' \
  && ok "a completed run with no final text is resumed until one arrives" \
  || fail "a completed run with no final text is resumed until one arrives ($BR_OUT)"
run_branches "error||||agent runtime claude-code failed without a result (exit 3)|"
br_has 'ATTEMPTS:1' && br_has 'ERROR:agent runtime claude-code failed without a result (exit 3) (after 1 attempts)' \
  && ok "a run with no session id is not resumed" || fail "a run with no session id is not resumed ($BR_OUT)"

# A quota stop parks: status failed until the park block, the reason the runtime gave, no retry.
run_branches "quota_exhausted|s1|You've hit your limit||Claude quota exhausted|1787230680"
br_has 'QUOTA:1787230680' && br_has 'STATUS:failed' && br_has 'ATTEMPTS:1' && br_has "RESULT:You've hit your limit" \
  && grep -q '^ERROR:Claude quota exhausted; resuming at ' <<< "$BR_OUT" \
  && ok "a quota outcome arms the park with the runtime's reason" || fail "a quota outcome arms the park with the runtime's reason ($BR_OUT)"
run_branches "quota_exhausted|s1|limit text|||1787230680"
grep -q '^ERROR:quota exhausted; resuming at ' <<< "$BR_OUT" && br_has 'RESULT:limit text' && br_has 'ATTEMPTS:1' \
  && ok "a quota outcome without an error text still names the quota" \
  || fail "a quota outcome without an error text still names the quota ($BR_OUT)"

# --- Test: a warm pod's later node reads the config CHORUSKUBE_CONFIG names ---
# The anchor is the JOB_SECRET check, reached only once the config was found and read.
WARM_CONFIG="$TESTDIR/warm-node/config.json"
mkdir -p "$(dirname "$WARM_CONFIG")"
echo '{"run_id":"r","node_execution_id":"n","prompt":"p"}' > "$WARM_CONFIG"
set +e
WARM_OUT=$(env -u JOB_SECRET CHORUSKUBE_CONFIG="$WARM_CONFIG" bash "$ENTRYPOINT" 2>&1)
set -e
grep -q "JOB_SECRET environment variable not set" <<< "$WARM_OUT" && ! grep -q "not found" <<< "$WARM_OUT" \
  && ok "CHORUSKUBE_CONFIG names the config the driver reads" \
  || fail "CHORUSKUBE_CONFIG names the config the driver reads ($WARM_OUT)"

# The agent is told where its node's config is, so the prompt must name the copy the driver read.
prompt_for_config() {
  # $1 = CONFIG_FILE; prints the composed SYSTEM_PROMPT.
  {
    grep '^MOUNTED_CONFIG_FILE=' "$ENTRYPOINT"
    printf 'CONFIG_FILE=%q\n' "$1"
    awk '/^# Build system prompt/{f=1} /^RUN_LOG_PATH=/{f=0} f' "$ENTRYPOINT" \
      | sed "s#/usr/local/share/choruskube/system_prompt.md#$TESTDIR/warm-prompt.md#g"
    echo 'printf "%s" "$SYSTEM_PROMPT"'
  } > "$TESTDIR/warm-prompt.sh"
  bash "$TESTDIR/warm-prompt.sh"
}
printf 'Read /workspace/config.json first.\nThen /workspace/config.json again.\n' > "$TESTDIR/warm-prompt.md"
[ "$(prompt_for_config "$WARM_CONFIG")" = "$(printf 'Read %s first.\nThen %s again.' "$WARM_CONFIG" "$WARM_CONFIG")" ] \
  && ok "the system prompt names the config the driver read" \
  || fail "the system prompt names the config the driver read ($(prompt_for_config "$WARM_CONFIG"))"
[ "$(prompt_for_config /workspace/config.json)" = "$(printf 'Read /workspace/config.json first.\nThen /workspace/config.json again.')" ] \
  && ok "without CHORUSKUBE_CONFIG the system prompt is the template's" \
  || fail "without CHORUSKUBE_CONFIG the system prompt is the template's"

# --- Test: a pulled node's own prompt names its config, not the pod's first node's mount ---
# Seeded prompts tell the agent to read iteration, repos[] and working_branch from the mounted
# path. The whole driver runs in the golden suite's sandbox, where that mount is
# <sandbox>/workspace/config.json, against a runtime that records each request's prompt.
run_warm_node_prompt() {
  # $1 = tag, $2 = "pulled" to run the node from a copy named by CHORUSKUBE_CONFIG, else the mount.
  # Prints the prompts the runtime was handed, one request per line.
  local sb="$TESTDIR/warm-node-sb-$1" scn="$TESTDIR/warm-node-scn-$1" node
  mkdir -p "$sb" "$scn"
  sandbox_init "$sb" && sandbox_install "$sb" || return 0
  node=$(jq -n --arg mount "$sb/workspace/config.json" '{run_id: "r", node_execution_id: "e", runtime: "claude-code",
    prompt: ("Read iteration from " + $mount + ", then repos[] from " + $mount + "."), max_retries: 1,
    output_path: "acme/runs/r/e/out/", callback_url: "http://api.invalid/internal/runs/r/node-executions/e/callback"}')
  printf 'JOB_SECRET=fake-job-secret-0123456789\n' > "$scn/env"
  if [ "$2" = pulled ]; then
    jq -n '{run_id: "r", node_execution_id: "first", runtime: "claude-code", prompt: "the first node"}' > "$scn/config.json"
    printf '%s' "$node" > "$scn/node.json"
    printf 'CHORUSKUBE_CONFIG=%s\n' "$sb/scenario/node.json" >> "$scn/env"
  else
    printf '%s' "$node" > "$scn/config.json"
  fi
  printf '#!/bin/bash\n[ "$1" != run ] || jq -c .prompt "$3" >> %q\n' "$sb/calls/prompts" > "$sb/fakebin/agent-runtime-claude-code"
  chmod +x "$sb/fakebin/agent-runtime-claude-code"
  sandbox_run "$sb" "$scn" || true
  cat "$sb/calls/prompts" 2>/dev/null || true
}
WARM_PROMPTS=$(run_warm_node_prompt pulled pulled)
WARM_SB="$TESTDIR/warm-node-sb-pulled"
[ -n "$WARM_PROMPTS" ] \
  && ! grep -q -F "$WARM_SB/workspace/config.json" <<< "$WARM_PROMPTS" \
  && [ "$(grep -c -F "Read iteration from $WARM_SB/scenario/node.json, then repos[] from $WARM_SB/scenario/node.json." <<< "$WARM_PROMPTS")" \
    = "$(grep -c . <<< "$WARM_PROMPTS")" ] \
  && ok "a pulled node's prompt names the config the driver read, not the first node's mount" \
  || fail "a pulled node's prompt names the config the driver read, not the first node's mount ($WARM_PROMPTS)"
MOUNT_PROMPTS=$(run_warm_node_prompt mounted mounted)
MOUNT_SB="$TESTDIR/warm-node-sb-mounted"
[ -n "$MOUNT_PROMPTS" ] \
  && grep -q -F "Read iteration from $MOUNT_SB/workspace/config.json, then repos[] from $MOUNT_SB/workspace/config.json." <<< "$MOUNT_PROMPTS" \
  && ok "a node run from the mount keeps its prompt's path (control)" \
  || fail "a node run from the mount keeps its prompt's path (control: $MOUNT_PROMPTS)"

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
