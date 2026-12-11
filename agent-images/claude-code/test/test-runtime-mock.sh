#!/bin/bash
# Tests for agent-runtime-mock: the e2e mock behind the runtime contract.
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

CC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ ! -f "$CC_DIR/agent-runtime-mock" ]; then
  echo "FAIL: agent-runtime-mock exists"
  exit 1
fi

# The adapter finds mock-agent.sh beside itself; the copy's /workspace paths are redirected.
BIN="$TESTDIR/bin"
WS="$TESTDIR/ws"
STUBS="$TESTDIR/stubs"
mkdir -p "$BIN" "$WS/in" "$WS/out" "$STUBS"
cp "$CC_DIR/agent-runtime-mock" "$BIN/agent-runtime-mock"
sed -e "s#/workspace/config.json#$WS/config.json#g" -e "s#/workspace/out#$WS/out#g" \
  "$CC_DIR/mock-agent.sh" > "$BIN/mock-agent.sh"
ADAPTER="$BIN/agent-runtime-mock"

cat > "$STUBS/report-result" <<STUB
#!/bin/bash
set -euo pipefail
printf '%s\n' "\$1" > "$TESTDIR/decision"
STUB
chmod +x "$STUBS/report-result"

RESULT="$TESTDIR/result.json"
PROGRESS="$TESTDIR/progress/progress.jsonl"
mkdir -p "$TESTDIR/progress"

# write_req <prompt> [iteration] [resume_session-json]
write_req() {
  jq -n --arg prompt "$1" --argjson it "${2:-1}" --argjson rs "${3:-null}" \
    --arg result "$RESULT" --arg progress "$PROGRESS" --arg ws "$WS" '{
      prompt: $prompt, system_prompt_file: null, tier: "fast", effort: null, max_turns: 10,
      workdir: $ws, extra_dirs: [], repos: null, resume_session: $rs, repo_sessions: false,
      iteration: $it, result_file: $result, progress_file: $progress}' > "$TESTDIR/request.json"
}
run_rt() {
  rm -f "$RESULT"
  PATH="$STUBS:$PATH" MOCK_RT_STATE="$TESTDIR/state" WORKSPACE_IN="$WS/in" NODE_EXECUTION_ID=exec-1 RUN_ID=run-1 \
    "$@" bash "$ADAPTER" run --request "$TESTDIR/request.json" >"$TESTDIR/stdout" 2>"$TESTDIR/stderr"
}
r() { jq -r "$1" "$RESULT"; }

# describe
[ "$(bash "$ADAPTER" describe | jq -cS .)" = '{"capabilities":["quota_park","repo_sessions","reset","resume"],"name":"mock","tiers":{"deep":"mock-deep","fast":"mock-fast"}}' ] \
  && ok "describe prints the exact JSON" || fail "describe prints the exact JSON"

# usage
bad=0
bash "$ADAPTER" >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
bash "$ADAPTER" bogus >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
bash "$ADAPTER" run >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
bash "$ADAPTER" export-session >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
bash "$ADAPTER" import-session >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
[ "$bad" = 0 ] && ok "usage errors exit 64" || fail "usage errors exit 64"

# prepare / finish
write_req "x"
[ -z "$(bash "$ADAPTER" prepare --request "$TESTDIR/request.json")" ] && ok "prepare prints nothing and exits 0" || fail "prepare"
bash "$ADAPTER" finish --request "$TESTDIR/request.json" && ok "finish exits 0" || fail "finish"

# no directive
write_req "just do the thing"
run_rt env
[ "$(r .outcome)" = error ] \
  && [ "$(r .error)" = "mock runtime: the prompt names no scenario (a line 'mock-runtime: <scenario> [args]')" ] \
  && ok "run without a directive writes an error result" || fail "run without a directive ($(cat "$RESULT" 2>/dev/null))"

# story_spec_draft
rm -rf "$WS/out"/*
write_req $'Some preamble\nmock-runtime: story_spec_draft\nmore'
run_rt env
[ "$(r .outcome)" = completed ] && [ "$(r .final_text)" = "mock story_spec_draft done" ] \
  && [ "$(r .session_id)" = "mock-session-exec-1" ] && [ "$(r .turns)" = 1 ] && [ "$(r .cost_usd)" = 0 ] \
  && [ "$(r .error)" = null ] && [ -s "$WS/out/story_spec.md" ] \
  && ok "run story_spec_draft writes out/story_spec.md and completes" || fail "story_spec_draft ($(cat "$RESULT" 2>/dev/null) $(cat "$TESTDIR/stderr"))"

# analyze, iteration 2
mkdir -p "$WS/in/run_input"
printf '## Context\n\nx\n\n## Requirements\n\ny\n' > "$WS/in/run_input/story_spec.md"
rm -f "$TESTDIR/decision"
write_req $'mock-runtime: analyze\n[e2e-analyze:needs_spec]' 2
run_rt env
[ "$(r .outcome)" = completed ] && [ "$(cat "$TESTDIR/decision")" = planned ] \
  && ok "run analyze with iteration 2 decides planned" || fail "analyze iteration 2 ($(cat "$TESTDIR/decision" 2>/dev/null) $(cat "$TESTDIR/stderr"))"

# analyze, marker from TASK_TITLE
rm -f "$TESTDIR/decision"
write_req "mock-runtime: analyze" 1
run_rt env TASK_TITLE='Do it [e2e-analyze:needs_spec]'
[ "$(r .outcome)" = completed ] && [ "$(cat "$TESTDIR/decision")" = needs_spec ] \
  && ok "run analyze reads [e2e-analyze:needs_spec] from TASK_TITLE on iteration 1" || fail "analyze TASK_TITLE ($(cat "$TESTDIR/decision" 2>/dev/null) $(cat "$TESTDIR/stderr"))"

# never reads config.json
jq -n '{iteration: 9, prompt: "[e2e-analyze:story_conflict]", task_context: {task_title: "[e2e-analyze:story_conflict]"}}' > "$WS/config.json"
rm -f "$TESTDIR/decision"
write_req "mock-runtime: analyze" 1
run_rt env TASK_TITLE=''
[ "$(r .outcome)" = completed ] && [ "$(cat "$TESTDIR/decision")" = planned ] \
  && ok "run never reads /workspace/config.json" || fail "config.json read ($(cat "$TESTDIR/decision" 2>/dev/null) $(r .error))"
rm -f "$WS/config.json"

# quota_park
write_req "mock-runtime: quota_park"
before=$(date +%s)
run_rt env MOCK_RESUME_SECONDS=7
ra=$(r .resume_at)
case "$ra" in '' | *[!0-9]*) ra=bad ;; esac
[ "$(r .outcome)" = quota_exhausted ] && [ "$ra" != bad ] && [ "$ra" -ge $((before + 7)) ] && [ "$ra" -le $(( $(date +%s) + 7 )) ] \
  && [ "$(r .session_id)" = mock-session-exec-1 ] && [ "$(r .error)" = "mock quota exhausted" ] && [ -n "$(r .final_text)" ] \
  && ok "run quota_park writes quota_exhausted with an integer resume_at" || fail "quota_park ($(cat "$RESULT" 2>/dev/null))"

# quota_park on a later iteration with no session to resume is a broken round trip
write_req "mock-runtime: quota_park" 2
run_rt env MOCK_RESUME_SECONDS=7
[ "$(r .outcome)" = error ] && [ "$(r .error)" = "quota_park resumed without its session" ] \
  && ok "quota_park at iteration 2 without resume_session errors" || fail "quota_park iteration 2 ($(cat "$RESULT" 2>/dev/null))"

# export/import
OUTD="$(cd "$TESTDIR" && pwd -P)/exp"
P=$(bash "$ADAPTER" export-session --session abc --out-dir "$OUTD")
[ "$P" = "$OUTD/abc.jsonl" ] && [ "$(jq -r .mock_session "$P")" = abc ] \
  && [ "$(bash "$ADAPTER" import-session --session abc --in "$P")" = "Resume mock session abc." ] \
  && ok_imp=1 || ok_imp=0
echo '{"mock_session":"other"}' > "$TESTDIR/foreign.jsonl"
bash "$ADAPTER" import-session --session abc --in "$TESTDIR/foreign.jsonl" >/dev/null 2>&1 && RC=0 || RC=$?
[ "$ok_imp" = 1 ] && [ "$RC" = 1 ] && ok "export then import round-trips; import of a foreign file fails" \
  || fail "export/import ($ok_imp $RC)"

# session ids that are not one safe path component
bad=0
mkdir -p "$TESTDIR/esc/out"
for sid in ../x ../../x a/b .hidden '' 'a b'; do
  bash "$ADAPTER" export-session --session "$sid" --out-dir "$TESTDIR/esc/out" >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
  bash "$ADAPTER" import-session --session "$sid" --in "$TESTDIR/foreign.jsonl" >/dev/null 2>&1 && bad=1 || [ $? = 64 ] || bad=1
done
[ -z "$(find "$TESTDIR/esc" -type f)" ] && [ ! -e "$TESTDIR/x.jsonl" ] && [ ! -e "$TESTDIR/esc/x.jsonl" ] \
  && [ "$bad" = 0 ] && ok "export and import refuse a session id that is not one safe component (exit 64, nothing written)" \
  || fail "unsafe session ids (bad=$bad)"

# resume
write_req "mock-runtime: failure" 1 '"sess-9"'
run_rt env
[ "$(r .outcome)" = completed ] && [ "$(r .final_text)" = "Resumed mock session sess-9" ] && [ "$(r .session_id)" = sess-9 ] \
  && ok "run with resume_session completes without running a scenario" || fail "resume ($(cat "$RESULT" 2>/dev/null))"

# progress
write_req "mock-runtime: success"
printf 'stale\nstale\nstale\n' > "$PROGRESS"
run_rt env
n=$(wc -l < "$PROGRESS" | tr -d ' ')
[ "$n" = 3 ] && ! grep -q stale "$PROGRESS" && jq -e . "$PROGRESS" >/dev/null \
  && ok "progress file gets lines" || fail "progress file ($n: $(cat "$PROGRESS"))"

# failing scenario
write_req "mock-runtime: failure"
run_rt env
[ "$(r .outcome)" = error ] && [ -n "$(r .error)" ] \
  && [ "$(r .error)" = "$(grep -v '^[[:space:]]*$' "$TESTDIR/stderr" | tail -n 1 | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')" ] \
  && ok "failing scenario: error carries its last stderr line" || fail "failure ($(cat "$RESULT" 2>/dev/null) / $(cat "$TESTDIR/stderr"))"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
