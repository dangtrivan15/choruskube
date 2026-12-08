#!/bin/bash
# Tests for agent-runtime-claude-code: describe, env and tier mapping, the request, mode and cwd.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

ADAPTER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/agent-runtime-claude-code"
if [ ! -f "$ADAPTER" ]; then
  echo "FAIL: agent-runtime-claude-code exists"
  exit 1
fi

[ "$(bash "$ADAPTER" describe | jq -cS .)" = '{"capabilities":["effort","quota_park","repo_sessions","resume","skills"],"name":"claude-code","tiers":{"deep":"opus","fast":"sonnet"}}' ] \
  && ok "describe" || fail "describe"
bash "$ADAPTER" bogus >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 64 ] && ok "unknown subcommand exits 64" || fail "unknown subcommand ($RC)"
bash "$ADAPTER" >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 64 ] && ok "no subcommand exits 64" || fail "no subcommand ($RC)"
for sub in prepare finish export-session import-session; do
  bash "$ADAPTER" "$sub" >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 70 ] && ok "$sub stub exits 70" || fail "$sub stub ($RC)"
done

# shellcheck source=/dev/null
source "$ADAPTER"

for p in deep:opus fast:sonnet opus:opus sonnet:sonnet claude-opus-4-1:claude-opus-4-1 :; do
  [ "$(claude_rt_model_for_tier "${p%%:*}")" = "${p#*:}" ] && ok "tier ${p%%:*}" || fail "tier ${p%%:*}"
done

envmap() { env -i PATH="$PATH" "$@" bash -c 'source "$0"; claude_rt_map_env; printf "%s|%s" "${ANTHROPIC_BASE_URL:-}" "${CLAUDE_CODE_OAUTH_TOKEN:-}"' "$ADAPTER"; }
[ "$(envmap JOB_SECRET=js CHORUSKUBE_MODEL_BASE_URL=http://w/n ANTHROPIC_BASE_URL=http://w/o CLAUDE_CODE_OAUTH_TOKEN=old)" = "http://w/n|js" ] && ok "neutral env wins" || fail "neutral env wins"
[ "$(envmap JOB_SECRET=js ANTHROPIC_BASE_URL=http://w/o CLAUDE_CODE_OAUTH_TOKEN=old)" = "http://w/o|old" ] && ok "old Worker env kept" || fail "old Worker env kept"
[ "$(envmap JOB_SECRET=js CLAUDE_CODE_OAUTH_TOKEN=real)" = "|real" ] && ok "a token with no route is left alone" || fail "token alone"

# --- claude_rt_field ---
REQ="$TESTDIR/request.json"
jq -n '{a: "x\n\n", b: null, c: {d: "e"}}' > "$REQ"
[ "$(claude_rt_field "$REQ" .a; printf y)" = "$(printf 'x\n\ny')" ] && ok "field keeps trailing newlines" || fail "field keeps trailing newlines"
[ -z "$(claude_rt_field "$REQ" .b)" ] && ok "field: null prints nothing" || fail "field: null prints nothing"
[ "$(claude_rt_field "$REQ" .c.d)" = "e" ] && ok "field: nested path" || fail "field: nested path"

# --- claude_rt_load_request ---
WS="$TESTDIR/ws"
mkdir -p "$WS/alpha" "$WS/beta" "$WS/dir with space"
write_req() { # flag repos extra_dirs-json
  jq -n --arg ws "$WS" --argjson flag "$1" --argjson repos "$2" --argjson extra "$3" '{
    prompt: "Run ID: r1\n\ndo the thing\n\n", system_prompt_file: "/tmp/sp.md\n\n", tier: "deep", effort: "high",
    max_turns: 100, workdir: $ws, extra_dirs: $extra, repos: $repos, resume_session: null,
    repo_sessions: $flag, result_file: "/tmp/x/result.json", progress_file: "/tmp/x/progress.jsonl"}' > "$REQ"
}
EXTRA=$(jq -cn --arg w "$WS" '[$w + "/dir with space/", $w + "/beta"]')
write_req false null "$EXTRA"
claude_rt_load_request "$REQ" && ok "load_request succeeds" || fail "load_request succeeds"
[ "$RT_PROMPT" = "$(printf 'Run ID: r1\n\ndo the thing\n\n')" ] && ok "prompt keeps its trailing newlines" || fail "prompt trailing newlines"
[ "$RT_SYSTEM_PROMPT_FILE" = "$(printf '/tmp/sp.md\n\n')" ] && ok "system_prompt_file keeps its trailing newlines" || fail "system_prompt_file newlines"
[ "$RT_TIER|$RT_EFFORT|$RT_MAX_TURNS|$RT_WORKDIR" = "deep|high|100|$WS" ] && ok "scalars loaded" || fail "scalars loaded"
[ -z "$REPOS_JSON" ] && ok "null repos is empty" || fail "null repos is empty ($REPOS_JSON)"
[ "$RT_REPO_SESSIONS|$RT_RESULT_FILE|$RT_PROGRESS_FILE|${RT_RESUME_SESSION:-}" = "false|/tmp/x/result.json|/tmp/x/progress.jsonl|" ] && ok "flags and paths loaded" || fail "flags and paths loaded"
[ "$RS_MODE" = off ] && [ "$RS_DIR" = /tmp/x/repo-sessions ] && ok "RS_MODE and RS_DIR" || fail "RS_MODE and RS_DIR ($RS_MODE $RS_DIR)"
[ "${#RT_EXTRA_DIRS[@]}" = 2 ] && [ "${RT_EXTRA_DIRS[0]}" = "$WS/dir with space/" ] && ok "extra_dirs read NUL-delimited" || fail "extra_dirs read"
claude_rt_add_dir_args
[ "${#ADD_DIR_ARGS[@]}" = 4 ] && [ "${ADD_DIR_ARGS[0]}" = --add-dir ] && [ "${ADD_DIR_ARGS[1]}" = "$WS/dir with space/" ] \
  && [ "${ADD_DIR_ARGS[2]}" = --add-dir ] && [ "${ADD_DIR_ARGS[3]}" = "$WS/beta" ] \
  && ok "add-dir args: one argument each, space and trailing slash kept" || fail "add-dir args (${ADD_DIR_ARGS[*]})"

printf '{"max_turns":0}' > "$TESTDIR/bad.json"
for bad in '0' '"7"' '-3' '1.5' 'null'; do
  printf '{"max_turns":%s,"progress_file":"/tmp/p/x"}' "$bad" > "$TESTDIR/bad.json"
  claude_rt_load_request "$TESTDIR/bad.json" 2>/dev/null && fail "max_turns $bad refused" || ok "max_turns $bad refused"
done
claude_rt_load_request "$TESTDIR/missing.json" 2>"$TESTDIR/err" && fail "missing file refused" || { grep -q . "$TESTDIR/err" && ok "missing file refused with a message" || fail "missing file message"; }

# --- mode / cwd / add-dir matrix ---
WS_ONE=$(jq -cn --arg p "$WS/alpha" '[{name: "alpha", local_path: $p}]')
WS_TWO=$(jq -cn --arg a "$WS/alpha" --arg b "$WS/beta" '[{name: "alpha", local_path: $a}, {name: "beta", local_path: $b}]')
EXTRA_TWO=$(jq -cn --arg w "$WS" '[$w + "/alpha/", $w + "/beta/"]')
matrix() { # label flag repos extra mode cwd addargs
  write_req "$2" "$3" "$4"
  claude_rt_load_request "$REQ"
  claude_rt_add_dir_args
  local cwd args
  cwd=$(claude_rt_cwd); args="${ADD_DIR_ARGS[*]:-none}"
  [ "$RS_MODE|$cwd|$args" = "$5|$6|$7" ] && ok "$1" || fail "$1 ($RS_MODE|$cwd|$args)"
}
matrix "off, 2 repos: workdir cwd, --add-dir per repo" false "$WS_TWO" "$EXTRA_TWO" off "$WS" "--add-dir $WS/alpha/ --add-dir $WS/beta/"
matrix "no repo, flag false: cwd is workdir, no --add-dir" false null '[]' off "$WS" none
matrix "no repo, flag true: cwd is workdir, no --add-dir" true null '[]' off "$WS" none
matrix "one repo: cwd is the repo root, no --add-dir" true "$WS_ONE" "$(jq -cn --arg w "$WS" '[$w + "/alpha"]')" one "$WS/alpha" none
matrix "multi: workdir cwd, every repo still added" true "$WS_TWO" "$EXTRA_TWO" multi "$WS" "--add-dir $WS/alpha/ --add-dir $WS/beta/"
GONE=$(jq -cn '[{name: "gone", local_path: "/nonexistent/gone"}]')
matrix "one repo whose dir is missing: falls back to /workspace" true "$GONE" '[]' one /workspace none


# --- run ---
BIN="$TESTDIR/bin"; mkdir -p "$BIN"
printf '#!/bin/bash\nshift\nexec "$@"\n' > "$BIN/stdbuf"
cat > "$BIN/claude" <<'FAKE'
#!/bin/bash
for a in "$@"; do printf '%s' "$a" | jq -Rs .; done | jq -sc . > "$ARGV_OUT"
printf '%s|%s|%s|%s\n' "${MAX_MCP_OUTPUT_TOKENS:-}" "${BASH_DEFAULT_TIMEOUT_MS:-}" "${BASH_MAX_TIMEOUT_MS:-}" "$PATH" > "$ENV_OUT"
printf '%s\n' "${FAKE_STREAM:-}"
echo "fake claude stderr" >&2
exit "${FAKE_RC:-0}"
FAKE
chmod +x "$BIN/stdbuf" "$BIN/claude"
export ARGV_OUT="$TESTDIR/argv.json" ENV_OUT="$TESTDIR/env.txt"
RUNWS="$TESTDIR/runws"; mkdir -p "$RUNWS/alpha" "$RUNWS/beta"
SYS="$TESTDIR/sys.md"; printf 'system text\nline 2\n\n' > "$SYS"
RR="$TESTDIR/run-req.json"; RES="$TESTDIR/out/result.json"; PROG="$TESTDIR/prog/progress.jsonl"
mkdir -p "$TESTDIR/prog" "$TESTDIR/out"
ST="$TESTDIR/state"; HM="$TESTDIR/home"; mkdir -p "$ST" "$HM"
mkreq() { # tier effort resume flag repos extra  (JSON literals)
  jq -n --arg ws "$RUNWS" --arg sys "$SYS" --arg res "$RES" --arg prog "$PROG" --argjson tier "$1" --argjson effort "$2" \
    --argjson resume "$3" --argjson flag "$4" --argjson repos "$5" --argjson extra "$6" '{
    prompt: "P", system_prompt_file: $sys, tier: $tier, effort: $effort, max_turns: 7, workdir: $ws, extra_dirs: $extra,
    repos: $repos, resume_session: $resume, repo_sessions: $flag, result_file: $res, progress_file: $prog}' > "$RR"
}
runit() { # fake-stream [rc]
  rm -f "$RES" "$ARGV_OUT" "$ENV_OUT"
  RUN_RC=0
  FAKE_STREAM="$1" FAKE_RC="${2:-0}" CLAUDE_RT_STATE="$ST" HOME="$HM" PATH="$BIN:$PATH" \
    env -u BASH_DEFAULT_TIMEOUT_MS -u BASH_MAX_TIMEOUT_MS -u MAX_MCP_OUTPUT_TOKENS -u CHORUSKUBE_MODEL_BASE_URL \
    bash "$ADAPTER" run --request "$RR" > "$TESTDIR/run.out" 2> "$TESTDIR/run.err" || RUN_RC=$?
}
INIT='{"type":"system","subtype":"init","session_id":"sess-1"}'
ASST='{"type":"assistant","message":{"content":[{"type":"text","text":"halfway"}]}}'
OKR='{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":3,"total_cost_usd":0.12}'
stream() { printf '%s\n' "$@"; }
rf() { jq -r "$1" "$RES"; }
envcheck() { # sets E_TOK E_T1 E_T2 P_OK from the fake's env capture
  IFS='|' read -r E_TOK E_T1 E_T2 E_PATH < "$ENV_OUT"
  case "$E_PATH" in /usr/local/lib/choruskube/heavy-shims:*) P_OK=1 ;; *) P_OK=0 ;; esac
}

mkreq '"deep"' '"high"' null false "$WS_TWO" "$(jq -cn '["/w/repo/a/","/w/repo/b/"]')"
runit "$(stream "$INIT" "$ASST" "$OKR")"
[ "$RUN_RC" = 0 ] && [ ! -s "$TESTDIR/run.out" ] && ok "run exits 0 with empty stdout" || fail "run exit/stdout ($RUN_RC)"
[ "$(cat "$ARGV_OUT")" = "$(jq -cn --arg sys "$(cat "$SYS"; printf x)" '["-p","P","--output-format","stream-json","--verbose",
  "--dangerously-skip-permissions","--disallowed-tools","AskUserQuestion","--max-turns","7","--model","opus","--effort","high",
  "--add-dir","/w/repo/a/","--add-dir","/w/repo/b/","--system-prompt",($sys|rtrimstr("x"))]')" ] && ok "fresh argv" || fail "fresh argv: $(cat "$ARGV_OUT")"
[ "$(rf '[.outcome,.session_id,.final_text,.turns,.cost_usd,.partial_text,.error,.resume_at]|tojson')" = '["completed","sess-1","done",3,0.12,"halfway",null,null]' ] \
  && ok "completed result" || fail "completed result: $(cat "$RES")"

mkreq '"deep"' '"high"' '"s1"' false null '[]'
runit "$(stream "$INIT" "$OKR")"
jq -e '.[-2:] == ["--resume","s1"] and (index("--system-prompt") == null)' "$ARGV_OUT" >/dev/null && ok "resume argv" || fail "resume argv: $(cat "$ARGV_OUT")"

mkreq null null null false null '[]'
runit "$(stream "$INIT" "$OKR")"
jq -e 'index("--model") == null and index("--effort") == null' "$ARGV_OUT" >/dev/null && ok "null tier and effort: no flags" || fail "null tier/effort"
mkreq '"fast"' '"ultracode"' null false null '[]'
runit "$(stream "$INIT" "$OKR")"
jq -e '.[index("--model")+1] == "sonnet" and .[index("--effort")+1] == "ultracode"' "$ARGV_OUT" >/dev/null && ok "fast tier, ultracode effort" || fail "fast/ultracode"

# outcomes
mkreq '"deep"' null null false null '[]'
ERR500='{"type":"result","subtype":"error_during_execution","is_error":true,"result":"API Error: 500","num_turns":1}'
runit "$(stream "$INIT" "$ERR500")"
[ "$(rf .outcome)" = error ] && [ "$(rf .final_text)" = "API Error: 500" ] && [[ "$(rf .error)" == "Claude reported is_error (subtype="* ]] \
  && ok "is_error -> error" || fail "is_error -> error: $(cat "$RES")"
MAXR='{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":7,"terminal_reason":"max_turns","errors":["Reached maximum number of turns (7)","second"]}'
runit "$(stream "$INIT" "$MAXR")"
[ "$(rf .outcome)" = max_turns ] && ok "error_max_turns -> max_turns" || fail "max_turns: $(cat "$RES")"
[ "$(rf .error)" = "Claude reported is_error (subtype=error_max_turns, terminal_reason=max_turns): Reached maximum number of turns (7); second" ] \
  && ok "max_turns carries the is_error error text" || fail "max_turns error: $(rf .error)"
runit "$(stream "$INIT" "$ASST")"
[ "$(rf .outcome)" = error ] && [ "$(rf .error)" = "Claude produced no result (last subtype=none, exit=0)" ] && [ "$(rf .partial_text)" = halfway ] \
  && ok "no result -> error with partial_text" || fail "no result: $(cat "$RES")"
NOW=$(date -u +%s)
QH=$(( (NOW / 3600 + 3) % 24 )) # 2-3h ahead: inside the 6h park cap even if the hour turns mid-test
if [ "$QH" -ge 12 ]; then QM=pm; else QM=am; fi
QH12=$(( QH % 12 )); [ "$QH12" -ne 0 ] || QH12=12
QR=$(jq -cn --arg t "You have hit your session limit - resets $QH12:00$QM (UTC)" '{type:"result",subtype:"success",is_error:true,result:$t,num_turns:1}')
runit "$(stream "$INIT" "$QR")"
[ "$(rf .outcome)" = quota_exhausted ] && [ "$(rf .error)" = "Claude quota exhausted" ] \
  && jq -e --argjson n "$NOW" '.resume_at | type == "number" and . == floor and . > $n - 5 and . <= $n + 21600' "$RES" >/dev/null \
  && ok "quota message -> quota_exhausted with resume_at" || fail "quota: $(cat "$RES")"

# multi mode: quota from the repo sessions' state, environment
RSD="$TESTDIR/prog/repo-sessions"; mkdir -p "$RSD"
FUT=$((NOW + 3600))
jq -n --argjson f "$FUT" '{repos:{alpha:{calls:[{quotaResetAt:$f}]}}}' > "$RSD/state.json"
mkreq '"deep"' null null true "$WS_TWO" "$EXTRA_TWO"
runit "$(stream "$INIT" "$ERR500")"
[ "$(rf .outcome)" = quota_exhausted ] && [ "$(rf .resume_at)" = "$FUT" ] && ok "multi: repo-session quota -> quota_exhausted" || fail "multi quota: $(cat "$RES")"
jq -e --arg m "$RSD/mcp.json" '.[index("--mcp-config")+1] == $m and (index("--settings") != null)' "$ARGV_OUT" >/dev/null && ok "multi: root args" || fail "multi root args: $(cat "$ARGV_OUT")"
envcheck
[ "$E_TOK|$E_T1|$E_T2|$P_OK" = "100000|600000|600000|1" ] && ok "multi: MCP output cap, shims, bash timeouts" || fail "multi env: $E_TOK|$E_T1|$E_T2|$P_OK"
rm -rf "$RSD"
mkreq '"deep"' null null false null '[]'
runit "$(stream "$INIT" "$OKR")"
envcheck
[ "$E_TOK|$E_T1|$E_T2|$P_OK" = "|||0" ] && ok "off: none of them" || fail "off env: $E_TOK|$E_T1|$E_T2|$P_OK"
mkreq '"deep"' null null true "$WS_ONE" "$(jq -cn --arg w "$WS" '[$w + "/alpha"]')"
runit "$(stream "$INIT" "$OKR")"
envcheck
[ "$E_TOK|$E_T1|$E_T2|$P_OK" = "|600000|600000|1" ] && ok "one: shims and timeouts, no MCP cap" || fail "one env: $E_TOK|$E_T1|$E_T2|$P_OK"

# exit rule, progress, ledger
mkreq '"deep"' null null false null '[]'
runit "$(stream "$INIT" "$OKR")" 1
[ "$RUN_RC" = 0 ] && [ -f "$RES" ] && grep -F "Claude Code exited with status 1" "$TESTDIR/run.err" >/dev/null \
  && [ ! -s "$TESTDIR/run.out" ] && ok "claude exit 1 after a result: run exits 0, result written, status on stderr" || fail "exit rule ($RUN_RC)"
echo GARBAGE > "$PROG"
runit "$(stream "$INIT" "$OKR")"
[ "$(cat "$PROG")" = "$(stream "$INIT" "$OKR")" ] && ok "progress file holds only this run" || fail "progress file: $(cat "$PROG")"
rm -rf "$ST"; mkdir -p "$ST"
runit "$(stream "$INIT" '{"type":"result","subtype":"success","is_error":false,"result":"a","total_cost_usd":0.1}')"
runit "$(stream "$INIT" '{"type":"result","subtype":"success","is_error":false,"result":"b","total_cost_usd":0.25}')"
[ "$(cat "$ST/root_cost")" = "0.350000" ] && [ "$(cat "$ST/runs")" = 2 ] && [ "$(cat "$ST/exit_code")" = 0 ] && [ -f "$ST/stderr.log" ] \
  && ok "cost ledger and run count" || fail "ledger: $(cat "$ST/root_cost") $(cat "$ST/runs")"

# a stale result never survives a failed run: fail after the request loads, seeding the result past runit's pre-delete
mkreq '"deep"' null null false null '[]'; jq '.system_prompt_file = "/nonexistent/sys.md"' "$RR" > "$RR.2" && mv "$RR.2" "$RR"
echo STALE > "$RES"
RUN_RC=0
CLAUDE_RT_STATE="$ST" HOME="$HM" PATH="$BIN:$PATH" bash "$ADAPTER" run --request "$RR" >/dev/null 2>&1 || RUN_RC=$?
[ "$RUN_RC" != 0 ] && [ ! -e "$RES" ] && ok "stale result removed when a loaded request fails" || fail "stale result ($RUN_RC)"
mkreq '"deep"' null null false null '[]'
runit "$(stream "$INIT" '{"type":"result","subtype":"success","is_error":false,"result":"d","num_turns":"x"}')"
[ "$RUN_RC" = 0 ] && [ "$(rf '.turns|tojson')" = null ] && [ "$(rf .outcome)" = completed ] && ok "malformed num_turns -> null turns" || fail "num_turns ($RUN_RC)"

# bad requests
for sp in null '"/nonexistent/sys.md"'; do
  mkreq '"deep"' null null false null '[]'; jq --argjson sp "$sp" '.system_prompt_file = $sp' "$RR" > "$RR.2" && mv "$RR.2" "$RR"
  runit "$(stream "$INIT" "$OKR")"
  [ "$RUN_RC" != 0 ] && [ ! -e "$RES" ] && [ ! -e "$ARGV_OUT" ] && ok "fresh run, system_prompt_file $sp: non-zero, no claude, no result" || fail "system_prompt_file $sp ($RUN_RC)"
done
RUN_RC=0; CLAUDE_RT_STATE="$ST" bash "$ADAPTER" run >/dev/null 2>&1 || RUN_RC=$?
[ "$RUN_RC" = 64 ] && ok "run without --request exits 64" || fail "run without --request ($RUN_RC)"
rm -f "$RES"
RUN_RC=0; CLAUDE_RT_STATE="$ST" HOME="$HM" PATH="$BIN:$PATH" bash "$ADAPTER" run --request "$TESTDIR/nope.json" >/dev/null 2>&1 || RUN_RC=$?
[ "$RUN_RC" != 0 ] && [ ! -e "$RES" ] && ok "missing request: non-zero, no result" || fail "missing request ($RUN_RC)"
mkreq '"deep"' null null false null '[]'; jq '.max_turns = "x"' "$RR" > "$RR.2" && mv "$RR.2" "$RR"
runit "$(stream "$INIT" "$OKR")"
[ "$RUN_RC" != 0 ] && [ ! -e "$RES" ] && ok "max_turns x: non-zero, no result" || fail "max_turns x ($RUN_RC)"
mkreq '"deep"' null null false null '[]'; jq '.result_file = "/nonexistent-dir/x/result.json"' "$RR" > "$RR.2" && mv "$RR.2" "$RR"
runit "$(stream "$INIT" "$OKR")"
[ "$RUN_RC" != 0 ] && ok "unwritable result: non-zero" || fail "unwritable result"

# --- log_progress and parse_claude_output, exercised through the adapter ---
# /dev/stderr is /proc/self/fd/2, so `2>/dev/null > /dev/stderr` would discard every line.
grep -F "2>/dev/null > /dev/stderr" "$ADAPTER" >/dev/null && fail "log_progress redirect order discards output" || ok "log_progress redirect order preserved"
EMITTED=$( ( echo '{"a":1}' | jq -r '.a' > /dev/stderr 2>/dev/null ) 2>&1 )
[ "$EMITTED" = "1" ] && ok "chosen redirect order emits to stderr" || fail "chosen redirect order emits to stderr"
LP=$(bash -c 'source "$0"; log_progress "$1"' "$ADAPTER" '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x"}}]}}' 2>&1 >/dev/null)
[ "$LP" = "  → Read /x" ] && ok "log_progress emits tool_use to stderr" || fail "log_progress: $LP"

run_parse() { # stream cost-before
  PARSE_RC=0
  PARSE_OUT=$(bash -c 'set -euo pipefail; source "$0"; ROOT_COST_USD=$2
    parse_claude_output "$1"; echo SENTINEL; echo "SESSION:$CLAUDE_SESSION_ID"; echo "RESULT:$CLAUDE_RESULT"
    echo "IS_ERROR:$CLAUDE_IS_ERROR"; echo "PARTIAL:$CLAUDE_PARTIAL_TEXT"; echo "COST:$ROOT_COST_USD"' "$ADAPTER" "$1" "$2" 2>&1) || PARSE_RC=$?
}
INIT_LINE='{"type":"system","subtype":"init","session_id":"sess-cut"}'
ASSISTANT_LINE='{"type":"assistant","message":{"content":[{"type":"text","text":"halfway there"}]}}'
run_parse "$INIT_LINE
$ASSISTANT_LINE
" 0.5
if [ "$PARSE_RC" -eq 0 ] && grep -x 'SENTINEL' <<< "$PARSE_OUT" >/dev/null && grep -x 'SESSION:sess-cut' <<< "$PARSE_OUT" >/dev/null \
    && grep -x 'RESULT:' <<< "$PARSE_OUT" >/dev/null && grep -x 'IS_ERROR:false' <<< "$PARSE_OUT" >/dev/null \
    && grep -x 'PARTIAL:halfway there' <<< "$PARSE_OUT" >/dev/null && grep -x 'COST:0.500000' <<< "$PARSE_OUT" >/dev/null; then
  ok "parse_claude_output survives a stream with no result line"
else fail "parse no result (rc=$PARSE_RC: $PARSE_OUT)"; fi
run_parse "" 0
if [ "$PARSE_RC" -eq 0 ] && grep -x 'SENTINEL' <<< "$PARSE_OUT" >/dev/null && grep -x 'SESSION:' <<< "$PARSE_OUT" >/dev/null; then
  ok "parse_claude_output survives an empty stream"
else fail "parse empty (rc=$PARSE_RC: $PARSE_OUT)"; fi
run_parse "$INIT_LINE
"'{"type":"result","subtype":"success","is_error":false,"result":"done","num_turns":2,"total_cost_usd":0.123456}
' 100.5
if [ "$PARSE_RC" -eq 0 ] && grep -x 'RESULT:done' <<< "$PARSE_OUT" >/dev/null && grep -x 'COST:100.623456' <<< "$PARSE_OUT" >/dev/null; then
  ok "parse_claude_output adds the attempt's cost to the running total"
else fail "parse cost (rc=$PARSE_RC: $PARSE_OUT)"; fi

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
