#!/bin/bash
# Tests for the driver's client side of the agent runtime contract: runtime selection, the
# request it writes, the result it reads, and the prepare/finish/export/import calls. The
# block is extracted from entrypoint.sh and run against agent-runtime-fake; the selection
# checks also run through the whole driver in the golden suite's sandbox.
set -euo pipefail

PASS=0
FAIL=0
ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
BASE="$(cd "$HERE/.." && pwd -P)"
DRIVER="$BASE/entrypoint.sh"
FAKE="$HERE/fixtures/agent-runtime-fake"
SANDBOX_LIB="$BASE/../claude-code/test/lib/agent-run-sandbox.sh"

TESTDIR=$(mktemp -d)
TESTDIR=$(cd "$TESTDIR" && pwd -P)
# rm -rf does not stop the sleep the fake leaves running.
cleanup() {
  local p
  if [ -f "$TESTDIR/rt-state/bg.pids" ]; then
    for p in $(cat "$TESTDIR/rt-state/bg.pids"); do kill "$p" 2>/dev/null || true; done
  fi
  rm -rf "$TESTDIR"
}
trap cleanup EXIT

if [ ! -f "$FAKE" ] || [ ! -f "$SANDBOX_LIB" ]; then
  echo "FAIL: the fake runtime and the sandbox library exist"
  exit 1
fi

FAKEBIN="$TESTDIR/fakebin"
mkdir -p "$FAKEBIN"
cp "$FAKE" "$FAKEBIN/agent-runtime-fake"
chmod +x "$FAKEBIN"/agent-runtime-*
export FAKE_RT_DIR="$TESTDIR/rt-state"
export FAKE_RT_LOG="$TESTDIR/rt.log"
CAPTURE="$TESTDIR/callback.json"
RTDIR="$TESTDIR/agent-runtime"

reset_fake() {
  if [ -f "$FAKE_RT_DIR/bg.pids" ]; then
    for p in $(cat "$FAKE_RT_DIR/bg.pids"); do kill "$p" 2>/dev/null || true; done
  fi
  rm -rf "$FAKE_RT_DIR" "$RTDIR" "$CAPTURE"
  mkdir -p "$FAKE_RT_DIR"
  : > "$FAKE_RT_LOG"
}

# The failing-node helper and the runtime block, as they ship, with the run directory moved.
extract_block() {
  awk '/^# --- Failing a node before the agent runs/{f=1} /^# --- Step 1: Pull input artifacts/{f=0} f' "$DRIVER" \
    | sed "s|/tmp/agent-runtime|$RTDIR|g"
}

# harness <config-json> <executor> <body>: runs the block, then the body; sets OUT, ERR and RC.
harness() {
  local cfg="$TESTDIR/config.json" script="$TESTDIR/harness.sh"
  printf '%s' "$1" > "$cfg"
  {
    echo 'set -euo pipefail'
    printf 'export PATH=%q:$PATH\n' "$FAKEBIN"
    printf 'CONFIG_FILE=%q\n' "$cfg"
    printf 'EXECUTOR_TYPE=%q\n' "$2"
    echo 'NODE_EXECUTION_ID=exec-1'
    echo 'RUN_ID=run-1'
    echo 'EFFORT=$(jq -r ".effort // empty" "$CONFIG_FILE")'
    printf 'send-callback() { printf %%s "$1" > %q; }\n' "$CAPTURE"
    extract_block
    printf '%s\n' "$3"
  } > "$script"
  RC=0
  if [ -n "${HARNESS_ALARM:-}" ]; then
    OUT=$(perl -e 'alarm $ARGV[0]; shift; exec @ARGV' "$HARNESS_ALARM" bash "$script" 2> "$TESTDIR/harness.err") || RC=$?
  else
    OUT=$(bash "$script" 2> "$TESTDIR/harness.err") || RC=$?
  fi
  ERR=$(cat "$TESTDIR/harness.err")
}

# --- Runtime selection (the block) ---
for cfg in '{}' '{"runtime":null}' '{"runtime":""}'; do
  reset_fake
  harness "$cfg" ai 'echo reached'
  if [ "$RC" = 1 ] && [ "$OUT" != reached ] \
    && jq -e '.status == "failed" and (.error_message | contains("config.json names no agent runtime"))' "$CAPTURE" >/dev/null 2>&1; then
    ok "selection: $cfg fails an agent node before it runs"
  else
    fail "selection: $cfg fails an agent node before it runs ($RC: $OUT)"
  fi
done
reset_fake
harness '{}' script 'echo reached'
[ "$RC" = 0 ] && [ "$OUT" = reached ] && [ ! -f "$CAPTURE" ] \
  && ok "selection: a script node naming no runtime runs" || fail "selection: a script node naming no runtime ($RC: $OUT)"
reset_fake
harness '{"runtime":"fake"}' ai 'echo "$RUNTIME $RUNTIME_BIN"'
[ "$OUT" = "fake agent-runtime-fake" ] && ok "selection: a named runtime is used" || fail "selection: a named runtime ($OUT)"
for bad in '../x' 'Fake!' 'Fake' '-x' 'a b'; do
  reset_fake
  harness "$(jq -n --arg r "$bad" '{runtime: $r}')" ai 'echo reached'
  if [ "$RC" = 1 ] && [ "$OUT" != reached ] \
    && jq -e '.status == "failed" and (.error_message | contains("unsupported agent runtime name"))' "$CAPTURE" >/dev/null 2>&1; then
    ok "selection: '$bad' fails the node"
  else
    fail "selection: '$bad' fails the node ($RC: $OUT)"
  fi
done
reset_fake
harness '{"runtime":"nosuch"}' ai 'echo reached'
if [ "$RC" = 1 ] && jq -e '.error_message | contains("nosuch") and contains("agent-runtime-nosuch")' "$CAPTURE" >/dev/null 2>&1; then
  ok "selection: a missing executable names the runtime and the binary"
else
  fail "selection: a missing executable ($RC)"
fi
reset_fake
harness '{"runtime":"nosuch"}' script 'echo "$RUNTIME_BIN"'
[ "$RC" = 0 ] && [ "$OUT" = agent-runtime-nosuch ] && [ ! -f "$CAPTURE" ] \
  && ok "selection: a script node needs no runtime installed" || fail "selection: a script node ($RC: $OUT)"

# --- Request shape ---
REQ_BODY='
MODEL=deep; EFFORT=high; MAX_TURNS=7; AGENT_WORKDIR=/workspace/repo/alpha
AGENT_EXTRA_DIRS=("/workspace/repo/b/" "/workspace/repo/a/" "/workspace/dir with space/")
REPOS_JSON=$(printf "%s" "[{\"name\": \"alpha\",  \"local_path\": \"/workspace/repo/alpha/\"}]")
REPO_SESSIONS=true; AGENT_PROGRESS_FILE=/tmp/agent-progress/progress.jsonl
'
reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
write_agent_request "do it" "" "/x/sp.md"
cat "$AGENT_REQUEST_FILE"'
KEYS='["effort","extra_dirs","iteration","max_turns","progress_file","prompt","repo_sessions","repos","result_file","resume_session","system_prompt_file","tier","workdir"]'
if [ "$RC" = 0 ] && jq -e --argjson k "$KEYS" 'keys == $k' <<< "$OUT" >/dev/null 2>&1; then ok "request: exactly the documented keys"; else fail "request: key set ($RC: $OUT $ERR)"; fi
jq -e --arg rf "$RTDIR/result.json" '.prompt == "do it" and .resume_session == null and .system_prompt_file == "/x/sp.md"
  and .tier == "deep" and .effort == "high" and .workdir == "/workspace/repo/alpha" and .repo_sessions == true
  and .result_file == $rf and .progress_file == "/tmp/agent-progress/progress.jsonl"' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: scalar fields" || fail "request: scalar fields"
jq -e '.max_turns == 7 and (.max_turns | type) == "number"' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: max_turns is a number" || fail "request: max_turns is a number"
jq -e '.repos == [{"name":"alpha","local_path":"/workspace/repo/alpha/"}]' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: repos verbatim" || fail "request: repos verbatim"
jq -e '.extra_dirs == ["/workspace/repo/b/","/workspace/repo/a/","/workspace/dir with space/"]' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: extra_dirs keeps order, trailing slashes and spaces" || fail "request: extra_dirs"
reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
write_agent_request "go on" "sess-1" "/x/sp.md"
cat "$AGENT_REQUEST_FILE"'
jq -e '.resume_session == "sess-1" and .system_prompt_file == "/x/sp.md"' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: a resume run carries the session and the system prompt file" || fail "request: resume ($OUT)"
reset_fake
harness '{"runtime":"fake"}' ai 'MODEL=; EFFORT=; MAX_TURNS=100; REPOS_JSON=; REPO_SESSIONS=false; AGENT_PROGRESS_FILE=/p
write_agent_request "x" "" ""
cat "$AGENT_REQUEST_FILE"'
jq -e '.extra_dirs == [] and .repos == null and .tier == null and .effort == null and .repo_sessions == false and .workdir == "/workspace"' <<< "$OUT" >/dev/null 2>&1 \
  && ok "request: empty extra_dirs, repos and tier" || fail "request: empty values ($RC: $OUT $ERR)"
reset_fake
harness '{"runtime":"fake"}' ai 'MAX_TURNS=100; AGENT_PROGRESS_FILE=/p
write_agent_request "x" "" ""
stat_mode() { stat -c %a "$1" 2>/dev/null || stat -f %Lp "$1"; }
stat_mode "$AGENT_RUNTIME_DIR"'
[ "$OUT" = 700 ] && ok "the runtime directory is mode 700" || fail "runtime directory mode ($OUT)"

# --- run_agent ---
DUMP='dump() { jq -nc --arg o "$AGENT_OUTCOME" --arg e "$AGENT_IS_ERROR" --arg s "$AGENT_SESSION_ID" --arg r "$AGENT_RESULT" --arg p "$AGENT_PARTIAL_TEXT" --arg t "$AGENT_TURNS" --arg er "$AGENT_ERROR" --arg a "$AGENT_RESUME_AT" "{o:\$o,e:\$e,s:\$s,r:\$r,p:\$p,t:\$t,er:\$er,a:\$a}"; }'
RUN_BODY="$REQ_BODY"'
SYSTEM_PROMPT=$(printf "line one\n\nline two\n")
'"$DUMP"'
run_agent "hello" "${RESUME:-}"
dump'
fake_result() { # <n> <json>
  printf '%s' "$2" > "$FAKE_RT_DIR/run.$1.result.json"
}
check() { # <label> <jq expr over the dump>
  if [ "$RC" = 0 ] && jq -e "$2" <<< "$OUT" >/dev/null 2>&1; then ok "run_agent: $1"; else fail "run_agent: $1 ($RC: $OUT $ERR)"; fi
}
reset_fake
fake_result 1 '{"outcome":"completed","session_id":"s-1","final_text":"all done\n\n","partial_text":"","turns":4,"error":null,"resume_at":null,"cost_usd":0.5}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "completed" '.o == "completed" and .e == "false" and .s == "s-1" and .r == "all done\n\n" and .t == "4" and .er == "" and .a == ""'
reset_fake
fake_result 1 '{"outcome":"max_turns","session_id":"s-2","final_text":"","partial_text":"half","turns":100,"error":"Reached maximum number of turns","resume_at":null}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "max_turns" '.o == "max_turns" and .e == "true" and .s == "s-2" and .p == "half" and .er == "Reached maximum number of turns"'
reset_fake
fake_result 1 '{"outcome":"error","session_id":null,"final_text":"x","partial_text":"","turns":null,"error":"boom","resume_at":null}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "error" '.o == "error" and .e == "true" and .s == "" and .t == "" and .er == "boom"'
reset_fake
fake_result 1 '{"outcome":"quota_exhausted","session_id":"s-3","final_text":"","partial_text":"p","turns":2,"error":null,"resume_at":1767225600}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "quota_exhausted keeps session and resume_at" '.o == "quota_exhausted" and .e == "true" and .s == "s-3" and .a == "1767225600"'

reset_fake
fake_result 1 '{"outcome":"completed","session_id":"s-9","final_text":"x"}'
printf 3 > "$FAKE_RT_DIR/run.1.rc"
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "adapter exit 3 is an error with no session" '.o == "error" and .e == "true" and .s == "" and .er == "agent runtime fake failed without a result (exit 3)"'
reset_fake
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "no result file is an error" '.o == "error" and .s == "" and (.er | contains("fake") and contains("exit 0"))'
reset_fake
fake_result 1 '{oops'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "a non-JSON result is an error" '.o == "error" and .s == "" and (.er | contains("fake"))'
reset_fake
fake_result 1 '{"outcome":"weird","session_id":"s-4","final_text":"x"}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "an unknown outcome is an error" '.o == "error" and .e == "true" and .s == "" and (.er | contains("fake"))'
reset_fake
fake_result 1 '{"outcome":"quota_exhausted","session_id":"s-5","final_text":"","resume_at":"soon"}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "quota_exhausted without an integer resume_at is downgraded" '.o == "error" and .s == "" and .a == "" and (.er | contains("fake"))'
reset_fake
fake_result 1 '{"outcome":"quota_exhausted","session_id":"s-5","final_text":"","resume_at":null}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "quota_exhausted with a null resume_at is downgraded" '.o == "error" and .s == ""'

# An unwritable system prompt or request file never reaches the adapter.
for target in AGENT_SYSTEM_PROMPT_FILE AGENT_REQUEST_FILE; do
  reset_fake
  harness '{"runtime":"fake"}' ai "$REQ_BODY"'
SYSTEM_PROMPT=x
mkdir -p "$AGENT_RUNTIME_DIR"; mkdir "$'"$target"'"
run_agent "hello"
printf "%s|%s|%s" "$AGENT_OUTCOME" "$AGENT_SESSION_ID" "$AGENT_ERROR"'
  [ "$RC" = 0 ] && [ "$OUT" = "error||agent runtime fake could not write its request" ] && [ ! -s "$FAKE_RT_LOG" ] \
    && ok "run_agent: an unwritable $target skips the adapter" || fail "run_agent: unwritable $target ($RC: $OUT)"
done

# A leftover result must not be read when the adapter writes none.
reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
SYSTEM_PROMPT=$(printf "x")
'"$DUMP"'
mkdir -p "$AGENT_RUNTIME_DIR"; echo "{\"outcome\":\"completed\",\"session_id\":\"stale\"}" > "$AGENT_RESULT_FILE"
run_agent "hello"
dump'
check "a stale result is removed before the run" '.o == "error" and .s == ""'

reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
SYSTEM_PROMPT=$(printf "line one\n\nline two\n\n\n"; printf x); SYSTEM_PROMPT=${SYSTEM_PROMPT%x}
run_agent "hello" "sess-7"
cmp -s "$AGENT_SYSTEM_PROMPT_FILE" <(printf "%s" "$SYSTEM_PROMPT") && echo same || echo differs'
[ "$OUT" = same ] && ok "run_agent: the system prompt file holds \$SYSTEM_PROMPT byte for byte" || fail "run_agent: system prompt file ($RC: $OUT)"
if grep -q '^run --request ' "$FAKE_RT_LOG" && [ "$(sed -n 2p "$FAKE_RT_LOG" | jq -r '.resume_session')" = sess-7 ] \
  && [ "$(sed -n 2p "$FAKE_RT_LOG" | jq -r '.system_prompt_file')" = "$RTDIR/system_prompt.md" ]; then
  ok "run_agent: runs the adapter with the request, resume session and prompt file"
else
  fail "run_agent: adapter call ($(cat "$FAKE_RT_LOG"))"
fi

# An error or max_turns outcome always carries an error; quota keeps the driver's own fallback.
for oc in error max_turns; do
  reset_fake
  fake_result 1 "{\"outcome\":\"$oc\",\"session_id\":null,\"final_text\":\"\",\"error\":\"\"}"
  harness '{"runtime":"fake"}' ai "$RUN_BODY"
  check "$oc with an empty error gets a fallback" ".o == \"$oc\" and .er == \"agent runtime fake reported outcome '$oc' without an error\""
done
reset_fake
fake_result 1 '{"outcome":"quota_exhausted","session_id":"s-3","final_text":"","error":"","resume_at":1767225600}'
harness '{"runtime":"fake"}' ai "$RUN_BODY"
check "quota_exhausted with an empty error is not rewritten" '.o == "quota_exhausted" and .er == ""'

# --- runtime_prepare / runtime_finish ---
reset_fake
printf 'section text\n\n' > "$FAKE_RT_DIR/prepare.1.stdout"
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
printf "%s|%s" "$RUNTIME_PREPARED" "$RUNTIME_PROMPT_SECTION"'
[ "$RC" = 0 ] && [ "$OUT" = "true|section text" ] && ok "prepare: the section is captured as \$(...) captures it" || fail "prepare: section ($RC: $OUT)"
reset_fake
printf 'first\nbad thing\n' > "$FAKE_RT_DIR/prepare.1.stdout"
printf 1 > "$FAKE_RT_DIR/prepare.1.rc"
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
echo reached'
if [ "$RC" = 1 ] && [ "$OUT" != reached ] && jq -e '.status == "failed" and (.error_message | contains("could not prepare this node: bad thing"))' "$CAPTURE" >/dev/null 2>&1; then
  ok "prepare: a failure fails the node with the adapter's last line"
else
  fail "prepare: failure ($RC: $OUT)"
fi
reset_fake
: > "$FAKE_RT_DIR/prepare.1.bg"
printf 'with background\n' > "$FAKE_RT_DIR/prepare.1.stdout"
HARNESS_ALARM=5 harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
echo "$RUNTIME_PROMPT_SECTION"'
[ "$RC" = 0 ] && [ "$OUT" = "with background" ] && ok "prepare: a background process on the adapter's stderr does not hang it" || fail "prepare: background process ($RC: $OUT)"

reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_finish
echo done'
[ "$RC" = 0 ] && [ ! -s "$FAKE_RT_LOG" ] && ok "finish: a no-op before prepare" || fail "finish: no-op ($RC: $(cat "$FAKE_RT_LOG"))"
reset_fake
printf 1 > "$FAKE_RT_DIR/finish.1.rc"
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
runtime_finish
echo done'
[ "$RC" = 0 ] && [ "$OUT" = done ] && grep -q '^finish --request ' "$FAKE_RT_LOG" \
  && ok "finish: runs after prepare and ignores a failure" || fail "finish: after prepare ($RC: $OUT)"

reset_fake
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
SYSTEM_PROMPT=x
run_agent "retry prompt" "sess-9"
runtime_finish'
FIN_REQ=$(awk '/^finish --request /{getline; print; exit}' "$FAKE_RT_LOG")
if [ "$RC" = 0 ] && jq -e '.prompt == "" and .resume_session == null and .system_prompt_file == null' <<< "$FIN_REQ" >/dev/null 2>&1; then
  ok "finish: the request is prepare-shaped, not the last attempt's"
else
  fail "finish: stale request ($RC: $FIN_REQ)"
fi

reset_fake
printf 64 > "$FAKE_RT_DIR/prepare.1.rc"
harness '{"runtime":"fake"}' ai "$REQ_BODY"'
runtime_prepare
echo reached'
if [ "$RC" = 1 ] && jq -e '.error_message | endswith("could not prepare this node: exit 64")' "$CAPTURE" >/dev/null 2>&1; then
  ok "prepare: a failure with no stdout reports the exit status"
else
  fail "prepare: empty failure ($RC: $(cat "$CAPTURE" 2>/dev/null))"
fi

# --- export / import pass-through ---
reset_fake
printf '/out/dir/sess.jsonl.gz\n' > "$FAKE_RT_DIR/export-session.1.stdout"
printf 'resume prompt\n' > "$FAKE_RT_DIR/import-session.1.stdout"
printf 1 > "$FAKE_RT_DIR/export-session.2.rc"
printf 1 > "$FAKE_RT_DIR/import-session.2.rc"
harness '{"runtime":"fake"}' ai '
a=$(runtime_export_session sess-1 /out/dir)
b=$(runtime_import_session sess-1 /in/file)
c=0; runtime_export_session sess-2 /out/dir || c=$?
d=0; runtime_import_session sess-2 /in/file || d=$?
printf "%s|%s|%s|%s" "$a" "$b" "$c" "$d"'
[ "$OUT" = "/out/dir/sess.jsonl.gz|resume prompt|1|1" ] && ok "export and import keep their stdout and status" || fail "export/import ($RC: $OUT)"
grep -qx 'export-session --session sess-1 --out-dir /out/dir' "$FAKE_RT_LOG" \
  && grep -qx 'import-session --session sess-1 --in /in/file' "$FAKE_RT_LOG" \
  && ok "export and import pass the adapter's flags" || fail "export/import flags ($(cat "$FAKE_RT_LOG"))"

# --- describe: capabilities ---
reset_fake
harness '{"runtime":"fake"}' ai 'echo "caps=$RUNTIME_CAPS"; runtime_has quota_park && echo has-quota; runtime_has nope || echo no-nope'
[ "$RC" = 0 ] && [ "$OUT" = "$(printf 'caps=effort quota_park repo_sessions resume skills\nhas-quota\nno-nope')" ] \
  && ok "describe: capabilities load into RUNTIME_CAPS and runtime_has" || fail "describe: capabilities ($RC: $OUT $ERR)"
reset_fake
printf 1 > "$FAKE_RT_DIR/describe.1.rc"
harness '{"runtime":"fake"}' ai 'echo reached'
if [ "$RC" = 1 ] && [ "$OUT" != reached ] \
  && jq -e '.status == "failed" and .error_message == "agent runtime fake could not describe itself"' "$CAPTURE" >/dev/null 2>&1; then
  ok "describe: a failing describe fails the node"
else
  fail "describe: failing describe ($RC: $OUT)"
fi
for bad in '{"name":"fake"}' 'not json' '{"capabilities":"effort"}'; do
  reset_fake
  printf '%s' "$bad" > "$FAKE_RT_DIR/describe.json"
  harness '{"runtime":"fake"}' ai 'echo reached'
  if [ "$RC" = 1 ] && [ "$OUT" != reached ] \
    && jq -e '.error_message == "agent runtime fake could not describe itself"' "$CAPTURE" >/dev/null 2>&1; then
    ok "describe: '$bad' fails the node the same way"
  else
    fail "describe: '$bad' ($RC: $OUT)"
  fi
done
reset_fake
harness '{"runtime":"fake"}' script 'echo "[$RUNTIME_CAPS]"'
[ "$RC" = 0 ] && [ "$OUT" = "[]" ] && [ ! -f "$FAKE_RT_DIR/describe.count" ] \
  && ok "describe: a script node never calls describe" || fail "describe: script node ($RC: $OUT)"
reset_fake
harness '{"runtime":"fake"}' ai 'echo x'
[ "$(cat "$FAKE_RT_DIR/describe.count")" = 1 ] && ok "describe: called once for an agent node" || fail "describe: count"

reset_fake
printf '{"name":"fake","capabilities":["resume","quota_park"]}' > "$FAKE_RT_DIR/describe.json"
harness '{"runtime":"fake","effort":"high"}' ai 'echo "e=[$EFFORT]"'
EFF_LOG="agent runtime fake has no effort capability; the node's effort is not passed"
[ "$RC" = 0 ] && [ "$(grep -cxF "$EFF_LOG" <<< "$OUT")" = 1 ] \
  && ok "capabilities: no effort logs once" || fail "capabilities: no effort log ($RC: $OUT)"
reset_fake
printf '{"name":"fake","capabilities":["resume","quota_park"]}' > "$FAKE_RT_DIR/describe.json"
harness '{"runtime":"fake","effort":"high"}' ai 'MAX_TURNS=5; AGENT_PROGRESS_FILE=/p
write_agent_request "x" "" ""
jq -c "[.effort, .iteration]" "$AGENT_REQUEST_FILE"'
[ "$RC" = 0 ] && [ "$(tail -n 1 <<< "$OUT")" = "[null,1]" ] \
  && ok "capabilities: no effort sends a null effort" || fail "capabilities: null effort ($RC: $OUT)"
reset_fake
harness '{"runtime":"fake","effort":"high"}' ai 'EFFORT=high; MAX_TURNS=5; AGENT_PROGRESS_FILE=/p
write_agent_request "x" "" ""
jq -c .effort "$AGENT_REQUEST_FILE"'
[ "$RC" = 0 ] && [ "$OUT" = '"high"' ] && ok "capabilities: effort passes through" || fail "capabilities: effort ($RC: $OUT)"
reset_fake
printf '{"name":"fake","capabilities":[]}' > "$FAKE_RT_DIR/describe.json"
harness '{"runtime":"fake"}' ai 'echo ok'
[ "$RC" = 0 ] && [ "$(grep -c 'has no ' <<< "$OUT")" = 2 ] && ! grep -q 'no effort' <<< "$OUT" \
  && grep -qxF "agent runtime fake has no resume capability; follow-up turns run fresh with the original prompt" <<< "$OUT" \
  && grep -qxF "agent runtime fake has no quota_park capability; a quota stop fails the node" <<< "$OUT" \
  && ok "capabilities: each missing capability logs once; effort only when the node set one" || fail "capabilities: logs ($RC: $OUT)"

# --- iteration ---
for case_ in '{"runtime":"fake","iteration":3}|3' '{"runtime":"fake"}|1' '{"runtime":"fake","iteration":null}|1'; do
  reset_fake
  harness "${case_%|*}" ai 'MAX_TURNS=5; AGENT_PROGRESS_FILE=/p
write_agent_request "x" "" ""
jq -c .iteration "$AGENT_REQUEST_FILE"'
  [ "$RC" = 0 ] && [ "$OUT" = "${case_#*|}" ] && ok "iteration: ${case_%|*} reaches the request as ${case_#*|}" || fail "iteration: ${case_%|*} ($RC: $OUT)"
done

# --- The whole driver, through the golden suite's sandbox ---
# shellcheck source=/dev/null
source "$SANDBOX_LIB"
GOLD="$BASE/../claude-code/test/golden"
sandbox_case() { # <name> <config-source> <jq filter for the config>; sets SB
  local name="$1" src="$2" filter="$3" scn="$TESTDIR/scn-$1"
  SB="$TESTDIR/sb-$name"
  mkdir -p "$scn" "$SB"
  jq "$filter" "$GOLD/$src/config.json" > "$scn/config.json"
  cp "$GOLD/$src/env" "$scn/env"
  sandbox_init "$SB" && sandbox_install "$SB" && sandbox_run "$SB" "$scn"
}
whole_driver_fails() { # <label> <config-source> <jq filter> <expected substring>
  local cb
  if sandbox_case "$1" "$2" "$3"; then :; fi
  cb="$SB/calls/callback/1.json"
  if jq -e --arg m "$4" '.status == "failed" and (.error_message | contains($m))' "$cb" >/dev/null 2>&1 \
    && [ ! -f "$SB/calls/artifact.log" ] && [ ! -s "$SB/calls/unexpected" ] && [ "$(cat "$SB/calls/exit-code")" = 1 ]; then
    ok "driver: $1"
  else
    fail "driver: $1 ($(cat "$cb" 2>/dev/null | head -c 300))"
  fi
}
whole_driver_fails "a path-like runtime name fails before any artifact call" single-fresh-success '.runtime = "../x"' "unsupported agent runtime name"
whole_driver_fails "an uppercase runtime name fails before any artifact call" single-fresh-success '.runtime = "Fake!"' "unsupported agent runtime name"
whole_driver_fails "a runtime missing from the image fails before any artifact call" single-fresh-success '.runtime = "nosuch"' "agent-runtime-nosuch"
if jq -e '.error_message | contains("'"'"'nosuch'"'"'")' "$SB/calls/callback/1.json" >/dev/null 2>&1; then ok "driver: the failure names the runtime"; else fail "driver: the failure names the runtime"; fi
whole_driver_fails "an agent node naming no runtime fails before any artifact call" single-fresh-success 'del(.runtime)' "config.json names no agent runtime"

sandbox_case script-missing-runtime script-node '.runtime = "nosuch"' || true
if jq -e '.status == "completed"' "$SB/calls/callback/1.json" >/dev/null 2>&1 && grep -qx hi "$SB/run.log"; then
  ok "driver: a script node reaches its command with no runtime installed"
else
  fail "driver: a script node reaches its command ($(head -c 300 "$SB/calls/callback/1.json" 2>/dev/null))"
fi
sandbox_case script-no-runtime script-node 'del(.runtime)' || true
if jq -e '.status == "completed"' "$SB/calls/callback/1.json" >/dev/null 2>&1 && grep -qx hi "$SB/run.log"; then
  ok "driver: a script node naming no runtime reaches its command"
else
  fail "driver: a script node naming no runtime reaches its command ($(head -c 300 "$SB/calls/callback/1.json" 2>/dev/null))"
fi

# --- Whole driver: a runtime without resume or quota_park ---
# Runs the driver against the fake runtime; its results are files in $SB/rt-state, written
# by the caller between fake_driver_setup and fake_driver_go.
fake_driver_setup() { # <name> <describe-json> <config filter>
  local name="$1" scn="$TESTDIR/scn-$1"
  SB="$TESTDIR/sb-$1"
  mkdir -p "$scn" "$SB"
  cp -R "$GOLD/single-fresh-success/." "$scn/" && rm -rf "$scn/expected"
  jq "$3" "$GOLD/single-fresh-success/config.json" > "$scn/config.json"
  sandbox_init "$SB" && sandbox_install "$SB" || return 1
  mkdir -p "$SB/rt-state"
  cp "$FAKE" "$SB/fake-rt"
  printf '#!/bin/bash\nexport FAKE_RT_DIR=%q FAKE_RT_LOG=%q\nexec bash %q "$@"\n' \
    "$SB/rt-state" "$SB/rt.log" "$SB/fake-rt" > "$SB/fakebin/agent-runtime-fake"
  chmod +x "$SB/fakebin/agent-runtime-fake"
  printf '%s' "$2" > "$SB/rt-state/describe.json"
  : > "$SB/rt.log"
}
fake_driver_go() { sandbox_run "$SB" "$TESTDIR/scn-$1" || true; }
BARE='{"name":"fake","capabilities":[]}'
FILTER='.runtime = "fake" | .needs_pr = false | del(.effort)'

# No resume: the follow-up turn runs fresh with the original prompt prepended.
fake_driver_setup noresume "$BARE" "$FILTER"
printf '{"outcome":"completed","session_id":"s-1","final_text":"","turns":1}' > "$SB/rt-state/run.1.result.json"
printf '{"outcome":"completed","session_id":"s-2","final_text":"done","turns":1}' > "$SB/rt-state/run.2.result.json"
fake_driver_go noresume
R1="$SB/rt-state/run.1.request.json"
R2="$SB/rt-state/run.2.request.json"
if [ -f "$R2" ] && jq -e '.resume_session == null' "$R2" >/dev/null 2>&1 \
  && jq -e --slurpfile a "$R1" '.prompt | startswith($a[0].prompt + "\n\n") and contains("interrupted before producing a final result")' "$R2" >/dev/null 2>&1; then
  ok "driver: without resume a follow-up has no session and the original prompt prepended"
else
  fail "driver: without resume ($(cat "$R2" 2>/dev/null | head -c 300))"
fi

# With resume the same turn continues the session.
fake_driver_setup withresume '{"name":"fake","capabilities":["resume"]}' "$FILTER"
cp "$SB/../sb-noresume/rt-state/run.1.result.json" "$SB/rt-state/run.1.result.json"
cp "$SB/../sb-noresume/rt-state/run.2.result.json" "$SB/rt-state/run.2.result.json"
fake_driver_go withresume
if jq -e '.resume_session == "s-1" and (.prompt | startswith("Your previous session was interrupted"))' "$SB/rt-state/run.2.request.json" >/dev/null 2>&1; then
  ok "driver: with resume a follow-up continues the session with only the follow-up prompt"
else
  fail "driver: with resume ($(cat "$SB/rt-state/run.2.request.json" 2>/dev/null | head -c 300))"
fi

# No resume and no session id: the follow-up still runs, fresh. With resume and no session: none.
OSFILTER='.runtime = "fake" | .needs_pr = false | del(.effort) | .output_spec = {"files":[{"name":"report.md","required":true}]}'
fake_driver_setup nosession "$BARE" "$OSFILTER"
printf '{"outcome":"completed","session_id":null,"final_text":"first","turns":1}' > "$SB/rt-state/run.1.result.json"
printf '{"outcome":"completed","session_id":null,"final_text":"second","turns":1}' > "$SB/rt-state/run.2.result.json"
fake_driver_go nosession
R1="$SB/rt-state/run.1.request.json"
R2="$SB/rt-state/run.2.request.json"
if [ -f "$R2" ] && jq -e '.resume_session == null' "$R2" >/dev/null 2>&1 \
  && jq -e --slurpfile a "$R1" '.prompt | startswith($a[0].prompt + "\n\n") and contains("report.md")' "$R2" >/dev/null 2>&1; then
  ok "driver: without resume a follow-up runs fresh even when the runtime reported no session"
else
  fail "driver: no-resume follow-up without a session ($(head -c 300 "$R2" 2>/dev/null))"
fi
fake_driver_setup resumenosession '{"name":"fake","capabilities":["resume"]}' "$OSFILTER"
printf '{"outcome":"completed","session_id":null,"final_text":"first","turns":1}' > "$SB/rt-state/run.1.result.json"
fake_driver_go resumenosession
[ "$(cat "$SB/rt-state/run.count" 2>/dev/null)" = 1 ] \
  && ok "driver: with resume and no session reported there is no follow-up" || fail "driver: resume with no session ($(cat "$SB/rt-state/run.count" 2>/dev/null))"

# No quota_park: a quota stop fails the node; nothing is exported or parked.
fake_driver_setup noquota '{"name":"fake","capabilities":["resume"]}' "$FILTER"
printf '{"outcome":"quota_exhausted","session_id":"s-q","final_text":"","turns":1,"resume_at":1767225600}' > "$SB/rt-state/run.1.result.json"
for n in 2 3 4; do cp "$SB/rt-state/run.1.result.json" "$SB/rt-state/run.$n.result.json"; done
fake_driver_go noquota
CB="$SB/calls/callback/1.json"
if jq -e '.status == "failed" and (.error_message | test("^quota exhausted \\(after [0-9]+ attempts\\)")) and (.resume_at == null)' "$CB" >/dev/null 2>&1 \
  && ! grep -q '^export-session' "$SB/rt.log" && ! grep -qs 'session/' "$SB/calls/artifact.log"; then
  ok "driver: without quota_park a quota stop fails the node and parks nothing"
else
  fail "driver: without quota_park ($(head -c 300 "$CB" 2>/dev/null))"
fi

# A quota_park runtime that reports the stop with text in final_text ends the retry loop: the
# node parks after one run call.
fake_driver_setup quotapark '{"name":"fake","capabilities":["resume","quota_park"]}' "$FILTER"
printf '{"outcome":"quota_exhausted","session_id":"s-q","final_text":"quota exhausted; parking","turns":1,"resume_at":4102444800}' > "$SB/rt-state/run.1.result.json"
printf '{"outcome":"completed","session_id":"s-q","final_text":"done","turns":1}' > "$SB/rt-state/run.2.result.json"
fake_driver_go quotapark
CB="$SB/calls/callback/1.json"
if [ "$(cat "$SB/rt-state/run.count" 2>/dev/null)" = 1 ] && jq -e '.status == "rate_limited"' "$CB" >/dev/null 2>&1; then
  ok "driver: a quota_park runtime's quota stop with final_text parks after one run call"
else
  fail "driver: quota_park with final_text ($(cat "$SB/rt-state/run.count" 2>/dev/null) runs; $(head -c 300 "$CB" 2>/dev/null))"
fi

# A resumed execution on a runtime without resume: the follow-up carries the node's task
# prompt, not the resume prompt.
fake_driver_setup noresumeresumed '{"name":"fake","capabilities":["quota_park"]}' '.runtime = "fake" | .needs_pr = false | del(.effort)'
jq '.runtime = "fake" | .needs_pr = false | del(.effort)' "$GOLD/quota-resume/config.json" > "$TESTDIR/scn-noresumeresumed/config.json"
cp -R "$GOLD/quota-resume/objects" "$TESTDIR/scn-noresumeresumed/" 2>/dev/null || true
printf '{"outcome":"completed","session_id":"s-1","final_text":"","turns":1}' > "$SB/rt-state/run.1.result.json"
printf '{"outcome":"completed","session_id":"s-2","final_text":"done","turns":1}' > "$SB/rt-state/run.2.result.json"
fake_driver_go noresumeresumed
if jq -e '.prompt | contains("Upgrade the HTTP client.") and contains("interrupted before producing a final result") and (contains("was paused") | not)' "$SB/rt-state/run.2.request.json" >/dev/null 2>&1; then
  ok "driver: a resumed execution without resume follows up with the node's task prompt"
else
  fail "driver: resumed no-resume follow-up ($(head -c 400 "$SB/rt-state/run.2.request.json" 2>/dev/null))"
fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
