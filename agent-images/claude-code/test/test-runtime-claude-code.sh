#!/bin/bash
# Tests for agent-runtime-claude-code: describe, env and tier mapping, the request, mode and cwd.
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
# rm -rf does not stop a tail -F that prepare left running.
cleanup() {
  local f
  for f in $(find "$TESTDIR" \( -name tail.pid -o -name pulse.pid \) 2>/dev/null); do kill "$(cat "$f")" 2>/dev/null || true; done
  rm -rf "$TESTDIR"
}
trap cleanup EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

ADAPTER="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/agent-runtime-claude-code"
if [ ! -f "$ADAPTER" ]; then
  echo "FAIL: agent-runtime-claude-code exists"
  exit 1
fi

[ "$(bash "$ADAPTER" describe | jq -cS .)" = '{"capabilities":["effort","quota_park","repo_sessions","reset","resume","skills"],"name":"claude-code","tiers":{"deep":"opus","fast":"sonnet"}}' ] \
  && ok "describe" || fail "describe"
bash "$ADAPTER" bogus >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 64 ] && ok "unknown subcommand exits 64" || fail "unknown subcommand ($RC)"
bash "$ADAPTER" >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 64 ] && ok "no subcommand exits 64" || fail "no subcommand ($RC)"
for sub in export-session import-session; do
  bash "$ADAPTER" "$sub" >/dev/null 2>&1 && RC=0 || RC=$?; [ "$RC" = 64 ] && ok "$sub without arguments exits 64" || fail "$sub without arguments ($RC)"
done

# shellcheck source=/dev/null
source "$ADAPTER"
# shellcheck source=lib/proc-wait.sh
source "$(dirname "$ADAPTER")/test/lib/proc-wait.sh"

for p in deep:opus fast:sonnet opus:opus sonnet:sonnet claude-opus-4-1:claude-opus-4-1 :; do
  [ "$(claude_rt_model_for_tier "${p%%:*}")" = "${p#*:}" ] && ok "tier ${p%%:*}" || fail "tier ${p%%:*}"
done

envmap() { env -i PATH="$PATH" "$@" bash -c 'source "$0"; claude_rt_map_env; printf "%s|%s" "${ANTHROPIC_BASE_URL:-}" "${CLAUDE_CODE_OAUTH_TOKEN:-}"' "$ADAPTER"; }
[ "$(envmap JOB_SECRET=js CHORUSKUBE_MODEL_BASE_URL=http://w/n ANTHROPIC_BASE_URL=http://w/o CLAUDE_CODE_OAUTH_TOKEN=old)" = "http://w/n|js" ] && ok "neutral env wins" || fail "neutral env wins"
[ "$(envmap ANTHROPIC_BASE_URL=http://w/o CLAUDE_CODE_OAUTH_TOKEN=old)" = "|" ] && ok "the Claude env as found is not kept" || fail "the Claude env as found is not kept"
[ "$(envmap JOB_SECRET=js CLAUDE_CODE_OAUTH_TOKEN=real)" = "|js" ] && ok "a token with no route is replaced by the stand-in" || fail "token alone"

dnt() { env -i PATH="$PATH" "$@" bash -c 'source "$0"; claude_rt_map_env; printf "%s" "${CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:-}"' "$ADAPTER"; }
[ "$(dnt JOB_SECRET=js CHORUSKUBE_MODEL_BASE_URL=http://w/n)" = "1" ] \
  && [ "$(dnt JOB_SECRET=js CHORUSKUBE_MODEL_BASE_URL=http://w/n CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=0)" = "1" ] \
  && ok "the env map sets DISABLE_NONESSENTIAL_TRAFFIC" || fail "the env map sets DISABLE_NONESSENTIAL_TRAFFIC"

# --- claude_rt_field ---
REQ="$TESTDIR/request.json"
jq -n '{a: "x\n\n", b: null, c: {d: "e"}}' > "$REQ"
[ "$(claude_rt_field "$REQ" .a; printf y)" = "$(printf 'x\n\ny')" ] && ok "field keeps trailing newlines" || fail "field keeps trailing newlines"
[ -z "$(claude_rt_field "$REQ" .b)" ] && ok "field: null prints nothing" || fail "field: null prints nothing"
[ "$(claude_rt_field "$REQ" .c.d)" = "e" ] && ok "field: nested path" || fail "field: nested path"
claude_rt_field "$TESTDIR/missing-field.json" .a >/dev/null 2>&1 && fail "field: a failing read returns non-zero" || ok "field: a failing read returns non-zero"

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
# Booleans only: the token and URL values must never reach a file.
printf '%s|%s\n' "$([ "${ANTHROPIC_BASE_URL:-}" = "${EXPECT_URL:-unset}" ] && echo true || echo false)" \
  "$([ "${CLAUDE_CODE_OAUTH_TOKEN:-}" = "${JOB_SECRET:-unset}" ] && echo true || echo false)" > "$MAP_OUT"
if [ -n "${FAKE_SUBAGENT_LINES:-}" ]; then
  cat "$CLAUDE_RT_STATE/pulse.pid" > "$TESTDIR_PULSE_PID" 2>/dev/null || true
  d="$HOME/.claude/projects/-fake/sess-1/subagents"; mkdir -p "$d"
  # Writes until the pulse file shows two lines (bounded), so the test waits on a condition, not a count.
  for _ in $(seq "$FAKE_SUBAGENT_LINES"); do
    echo '{}' >> "$d/agent-x.jsonl"; sleep 1
    [ "$(wc -l < "$PULSE_SEEN_FILE" 2>/dev/null | tr -d ' ')" -ge 2 ] 2>/dev/null && break
  done
fi
printf '%s\n' "${FAKE_STREAM:-}"
echo "fake claude stderr" >&2
exit "${FAKE_RC:-0}"
FAKE
chmod +x "$BIN/stdbuf" "$BIN/claude"
export ARGV_OUT="$TESTDIR/argv.json" ENV_OUT="$TESTDIR/env.txt" MAP_OUT="$TESTDIR/map.txt"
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
    CHORUSKUBE_MODEL_BASE_URL=http://w.invalid/n JOB_SECRET=js-run \
    env -u BASH_DEFAULT_TIMEOUT_MS -u BASH_MAX_TIMEOUT_MS -u MAX_MCP_OUTPUT_TOKENS \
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
# No allowlist: which levels exist is claude's contract, and an unknown one only costs a fallback.
for level in low medium high xhigh max ultracode; do
  mkreq null "\"$level\"" null false null '[]'
  runit "$(stream "$INIT" "$OKR")"
  jq -e --arg l "$level" '[.[index("--effort")+1], (map(select(. == "--effort")) | length)] == [$l, 1]' "$ARGV_OUT" >/dev/null \
    && ok "effort $level reaches argv verbatim" || fail "effort $level reaches argv verbatim: $(cat "$ARGV_OUT")"
done

# run maps the neutral model env onto what claude reads (booleans only: no value is recorded)
mkreq '"deep"' null null false null '[]'
rm -f "$RES" "$MAP_OUT"
RUN_RC=0
FAKE_STREAM="$(stream "$INIT" "$OKR")" EXPECT_URL=http://w.invalid/n JOB_SECRET=js-not-recorded CHORUSKUBE_MODEL_BASE_URL=http://w.invalid/n \
  CLAUDE_RT_STATE="$ST" HOME="$HM" PATH="$BIN:$PATH" env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_BASE_URL \
  bash "$ADAPTER" run --request "$RR" >/dev/null 2>&1 || RUN_RC=$?
[ "$RUN_RC" = 0 ] && [ "$(cat "$MAP_OUT")" = "true|true" ] && ok "run maps the neutral env for claude" || fail "run neutral env mapping ($RUN_RC: $(cat "$MAP_OUT" 2>/dev/null))"

# run refuses without the neutral env before claude starts, naming the variable and printing no value
for MISSING in CHORUSKUBE_MODEL_BASE_URL JOB_SECRET; do
  if [ "$MISSING" = JOB_SECRET ]; then HAVE="CHORUSKUBE_MODEL_BASE_URL=http://w.invalid/n-sekrit"; else HAVE="JOB_SECRET=js-sekrit"; fi
  mkreq '"deep"' null null false null '[]'
  rm -f "$ARGV_OUT" "$MAP_OUT"; echo STALE > "$RES"
  RUN_RC=0
  env -i PATH="$BIN:$PATH" HOME="$HM" CLAUDE_RT_STATE="$ST" ARGV_OUT="$ARGV_OUT" ENV_OUT="$ENV_OUT" MAP_OUT="$MAP_OUT" \
    FAKE_STREAM="$(stream "$INIT" "$OKR")" CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit ANTHROPIC_BASE_URL=http://w.invalid/o-sekrit "$HAVE" \
    bash "$ADAPTER" run --request "$RR" > "$TESTDIR/run.out" 2> "$TESTDIR/run.err" || RUN_RC=$?
  if [ "$RUN_RC" != 0 ] && [ ! -e "$ARGV_OUT" ] && [ ! -e "$MAP_OUT" ] && [ ! -e "$RES" ] \
    && grep -qF "$MISSING is empty" "$TESTDIR/run.err" && ! grep -qE 'sekrit|http://' "$TESTDIR/run.out" "$TESTDIR/run.err"; then
    ok "run without $MISSING refuses before invoking claude, naming it"
  else
    fail "run without $MISSING ($RUN_RC: $(cat "$TESTDIR/run.err"))"
  fi
done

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
# The repo sessions' state counts only behind a root error, only in multi mode, and the root's
# own reset wins over it.
mkreq '"deep"' null null true "$WS_TWO" "$EXTRA_TWO"
runit "$(stream "$INIT" "$OKR")"
[ "$(rf .outcome)" = completed ] && [ "$(rf '.resume_at|tojson')" = null ] \
  && ok "multi: a root result that is no error never parks" || fail "multi, no error: $(cat "$RES")"
mkreq '"deep"' null null false "$WS_TWO" "$EXTRA_TWO"
runit "$(stream "$INIT" "$ERR500")"
[ "$(rf .outcome)" = error ] && [ "$(rf '.resume_at|tojson')" = null ] \
  && ok "off: the repo sessions' state is not consulted" || fail "off with a repo-session quota: $(cat "$RES")"
ROOT_RESET=$(quota_reset_at "$(jq -r .result <<< "$QR")")
mkreq '"deep"' null null true "$WS_TWO" "$EXTRA_TWO"
runit "$(stream "$INIT" "$QR")"
[ -n "$ROOT_RESET" ] && [ "$ROOT_RESET" != "$FUT" ] && [ "$(rf .outcome)" = quota_exhausted ] && [ "$(rf .resume_at)" = "$ROOT_RESET" ] \
  && ok "multi: the root's own reset time wins over the repo sessions'" || fail "multi, root reset ($ROOT_RESET vs $FUT): $(cat "$RES")"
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
CLAUDE_RT_STATE="$ST" HOME="$HM" PATH="$BIN:$PATH" CHORUSKUBE_MODEL_BASE_URL=http://w.invalid/n JOB_SECRET=js-run \
  bash "$ADAPTER" run --request "$RR" >/dev/null 2>&1 || RUN_RC=$?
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

# --- transcript pulse: subagent transcripts count as progress ---
PJ="$TESTDIR/pulse-home/.claude/projects"; mkdir -p "$PJ/-w/sess-1/subagents"
PULSE="$TESTDIR/pulse-prog/transcripts-pulse.jsonl"; PST="$TESTDIR/pulse-state"; mkdir -p "$TESTDIR/pulse-prog"
claude_rt_pulse_once "$PJ" "$PULSE" "$PST"
[ "$(wc -l < "$PULSE" | tr -d ' ')" = 1 ] && ok "pulse: the first look appends a line" || fail "pulse: first look"
echo '{}' >> "$PJ/-w/sess-1/subagents/agent-a1.jsonl"; claude_rt_pulse_once "$PJ" "$PULSE" "$PST"
[ "$(wc -l < "$PULSE" | tr -d ' ')" = 2 ] && ok "pulse: a subagent transcript growing appends a line" || fail "pulse: subagent growth"
claude_rt_pulse_once "$PJ" "$PULSE" "$PST"
[ "$(wc -l < "$PULSE" | tr -d ' ')" = 2 ] && ok "pulse: nothing grows, nothing appended" || fail "pulse: idle"
echo x >> "$PJ/-w/notes.txt"; claude_rt_pulse_once "$PJ" "$PULSE" "$PST"
[ "$(wc -l < "$PULSE" | tr -d ' ')" = 2 ] && ok "pulse: a non-jsonl file does not count" || fail "pulse: non-jsonl"
[ "$(tail -1 "$PULSE" | jq -c .)" = '{"transcript_lines":1}' ] && ok "pulse: each line is {transcript_lines:N}" || fail "pulse: line shape $(tail -1 "$PULSE")"
mkreq '"deep"' null null false null '[]'
rm -f "$TESTDIR/prog/transcripts-pulse.jsonl"
PULSE_SEEN_FILE="$TESTDIR/prog/transcripts-pulse.jsonl" TESTDIR_PULSE_PID="$TESTDIR/pulse.pid.seen" FAKE_SUBAGENT_LINES=20 CLAUDE_RT_PULSE_SECS=1 runit "$(stream "$INIT" "$OKR")"
[ "$(wc -l < "$TESTDIR/prog/transcripts-pulse.jsonl" | tr -d ' ')" -ge 2 ] \
  && ok "run: subagent output while the stream is silent reaches the pulse file" || fail "run: pulse file"
PULSE_N=$(wc -l < "$TESTDIR/prog/transcripts-pulse.jsonl" | tr -d ' '); echo '{}' >> "$HM/.claude/projects/-fake/sess-1/subagents/agent-x.jsonl"; sleep 2.5
[ -s "$TESTDIR/pulse.pid.seen" ] && [ ! -e "$ST/pulse.pid" ] && [ "$(wc -l < "$TESTDIR/prog/transcripts-pulse.jsonl" | tr -d ' ')" = "$PULSE_N" ] \
  && ok "run: the pulse stops when run returns" || fail "run: pulse left running"
# The neutral heartbeat posts on the pulse alone: progress.jsonl's own count is primed as already seen.
HB="$(dirname "$ADAPTER")/../agent-base/send-heartbeat"; HBLOG="$TESTDIR/hb.curl"; : > "$HBLOG"
printf '#!/bin/bash\necho "$*" >> "%s"\n' "$HBLOG" > "$BIN/curl"; chmod +x "$BIN/curl"
wc -l < "$PROG" | tr -d ' ' > "$TESTDIR/hb.counter"
PATH="$BIN:$PATH" HEARTBEAT_COUNTER_FILE="$TESTDIR/hb.counter" AGENT_PROGRESS_FILE="$PROG" HEARTBEAT_URL=http://h.invalid/hb \
  JOB_SECRET=s NODE_EXECUTION_ID=n RUN_ID=r bash "$HB"
[ -s "$HBLOG" ] && ok "send-heartbeat posts on transcript growth alone" || fail "send-heartbeat ignored the pulse"
rm -f "$BIN/curl"

# Stopping the pulse takes its in-flight sleep with it, with no pkill on the image's PATH.
SHIM="$TESTDIR/nopkill-bin"; mkdir -p "$SHIM"; REAL_SLEEP=$(command -v sleep)
printf '#!/bin/bash\nexit 1\n' > "$SHIM/pkill"
printf '#!/bin/bash\necho $$ >> "%s"\nexec "%s" "$@"\n' "$TESTDIR/sleep.pids" "$REAL_SLEEP" > "$SHIM/sleep"
chmod +x "$SHIM/pkill" "$SHIM/sleep"
SPST="$TESTDIR/sp-state"; mkdir -p "$SPST"; : > "$TESTDIR/sleep.pids"
( PATH="$SHIM:$PATH" RT_PROGRESS_FILE="$TESTDIR/sp-prog/progress.jsonl" CLAUDE_RT_STATE="$SPST" HOME="$TESTDIR/sp-home" CLAUDE_RT_PULSE_SECS=300 \
    claude_rt_start_pulse
  for _ in $(seq 50); do [ -s "$TESTDIR/sleep.pids" ] && break; "$REAL_SLEEP" 0.1; done
  CLAUDE_RT_STATE="$SPST" claude_rt_stop_pulse )
SPID=$(head -1 "$TESTDIR/sleep.pids")
for _ in $(seq 50); do kill -0 "$SPID" 2>/dev/null || break; sleep 0.1; done
[ -n "$SPID" ] && ! kill -0 "$SPID" 2>/dev/null && [ ! -e "$SPST/pulse.pid" ] \
  && ok "pulse: stop takes the in-flight sleep with it (no pkill)" || { [ -z "$SPID" ] || kill "$SPID" 2>/dev/null || true; fail "pulse: sleep survived the stop"; }

# --- log_progress and parse_claude_output, exercised through the adapter ---
# `2>/dev/null >&2` would discard every line; `> /dev/stderr` reopens fd 2, which a pod may deny.
grep -F "2>/dev/null >&2" "$ADAPTER" >/dev/null && fail "log_progress redirect order discards output" || ok "log_progress redirect order preserved"
grep -F "> /dev/stderr" "$ADAPTER" >/dev/null && fail "the adapter reopens /dev/stderr" || ok "the adapter never reopens /dev/stderr"
EMITTED=$( ( echo '{"a":1}' | jq -r '.a' >&2 2>/dev/null ) 2>&1 )
[ "$EMITTED" = "1" ] && ok "chosen redirect order emits to stderr" || fail "chosen redirect order emits to stderr"
LP_LINE='{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"/x"}}]}}'
LP=$(bash -c 'source "$0"; log_progress "$1"' "$ADAPTER" "$LP_LINE" 2>&1 >/dev/null)
[ "$LP" = "  → Read /x" ] && ok "log_progress emits tool_use to stderr" || fail "log_progress: $LP"

# with_socket_stderr CMD...: runs CMD with fd 2 one end of a socket pair and prints what reached it.
# On Linux no user can reopen a socket through /proc/self/fd, as the agent user cannot reopen the pod's fd 2.
with_socket_stderr() {
  perl -MSocket -e '
    socketpair(my $r, my $w, AF_UNIX, SOCK_STREAM, PF_UNSPEC) or die "socketpair: $!";
    my $pid = fork // die "fork: $!";
    if (!$pid) {
      close $r; open(STDERR, ">&", $w) or die "dup: $!"; open(STDOUT, ">", "/dev/null") or die;
      exec @ARGV or die "exec: $!";
    }
    close $w; local $/; my $out = <$r>; waitpid $pid, 0; print STDOUT (defined $out ? $out : "");
  ' "$@"
}
LP_SOCK=$(with_socket_stderr bash -c 'source "$0"; log_progress "$1"' "$ADAPTER" "$LP_LINE")
[ "$LP_SOCK" = "  → Read /x" ] && ok "log_progress reaches an fd 2 that cannot be reopened" || fail "log_progress through a socket fd 2: $LP_SOCK"
if [ "$(uname -s)" = Linux ]; then
  # The control: without it, a platform that can reopen the socket would let a regression pass.
  CTRL=$(with_socket_stderr bash -c 'echo reopened > /dev/stderr')
  [ "$CTRL" != "reopened" ] && ok "control: a socket fd 2 cannot be reopened" || fail "control: a socket fd 2 was reopened"
fi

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

# --- prepare / finish ---
IMAGE_DIR="$(cd "$(dirname "$ADAPTER")" && pwd)"
SERVER="$IMAGE_DIR/repo-session/server.mjs"
BASE_PROMPT="$TESTDIR/base-prompt.md"
printf 'BASE PROMPT BODY\n' > "$BASE_PROMPT"
# The adapter's lib defaults name image paths; the wrapper repoints them at the source tree.
WRAP="$TESTDIR/wrap.sh"
cat > "$WRAP" <<WRAPEND
source "$ADAPTER"
REPO_SESSION_SERVER="$SERVER"
REPO_SESSION_PROMPT="$IMAGE_DIR/repo-session/prompt.md"
REPO_SESSION_BASE_PROMPT="$BASE_PROMPT"
claude_rt_main "\$@"
WRAPEND
adapter() { # env... -- args
  local envs=()
  while [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  env -i PATH="$PATH" HOME=/h ${envs[@]+"${envs[@]}"} bash "$WRAP" "$@"
}
P_N=0
mk_req() { # flag repos-json [tier] -> sets PREQ PDIR
  P_N=$((P_N+1))
  PDIR="$TESTDIR/p$P_N"; mkdir -p "$PDIR"; PREQ="$PDIR/request.json"
  jq -n --arg d "$PDIR" --argjson flag "$1" --argjson repos "$2" --arg tier "${3:-deep}" '{
    prompt: null, system_prompt_file: null, tier: $tier, effort: "high", max_turns: 150, workdir: "/workspace",
    extra_dirs: [], repos: $repos, resume_session: null, repo_sessions: $flag,
    result_file: ($d + "/result.json"), progress_file: ($d + "/progress/progress.jsonl")}' > "$PREQ"
  mkdir -p "$PDIR/progress"
}
NEUTRAL="CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js-sekrit"

# Section and state per mode
mk_req false null
OUT=$(adapter $NEUTRAL CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>"$PDIR/err") && RC=0 || RC=$?
[ "$RC" = 0 ] && [ -z "$OUT" ] && [ ! -e "$PDIR/progress/repo-sessions" ] && ok "prepare off: empty section, no RS_DIR" || fail "prepare off ($RC: $OUT)"
cmp -s "$PREQ" "$PDIR/st/node-request.json" && ok "prepare saves node-request.json" || fail "node-request.json"
grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}\.000Z$' "$PDIR/st/pod_started_at" && ok "prepare stamps pod_started_at" || fail "pod_started_at"

ONE_JSON='[{"name":"alpha","url":"file:///x/alpha.git","local_path":"/workspace/repo/alpha"}]'
TWO_JSON='[{"name":"alpha","url":"file:///x/alpha.git","local_path":"/workspace/repo/alpha"},{"name":"beta","url":"file:///x/beta.git","local_path":"/workspace/repo/beta"}]'
mk_req true "$ONE_JSON"
OUT=$(adapter $NEUTRAL CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>"$PDIR/err") && RC=0 || RC=$?
[ "$RC" = 0 ] && [ "$OUT" = "$(repo_sessions_system_prompt_section one "$ONE_JSON")" ] && [ ! -e "$PDIR/progress/repo-sessions" ] \
  && ok "prepare one: the one-repo section, no RS_DIR" || fail "prepare one ($RC: $OUT)"

mk_req true "$TWO_JSON"
REQ_MULTI="$PREQ"; DIR_MULTI="$PDIR"; ERR="$PDIR/err"; RSD="$PDIR/progress/repo-sessions"
OUT=$(perl -e 'alarm 5; exec @ARGV' env -i PATH="$PATH" HOME=/h CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js-sekrit CLAUDE_RT_STATE="$PDIR/st" \
  bash -c 'printf "<%s>" "$(bash "$0" prepare --request "$1" 2>"$2"; echo "rc=$?")"' "$WRAP" "$PREQ" "$ERR") \
  && ok "prepare returns with its tail running" || fail "prepare hung or failed"
OUT=${OUT#<}; OUT=${OUT%>}
grep -qx 'rc=0' <<< "$OUT" && ok "prepare exits 0 in multi mode" || fail "prepare exit ($OUT)"
grep -qxF '## Repository workspace' <<< "$OUT" && ok "multi section on stdout" || fail "multi section ($OUT)"
grep -qF '{{REPO}}' "$RSD/repo-session-system-prompt.md" && ok "multi: system prompt written" || fail "multi system prompt"
[ "$(jq -c .repos "$RSD/repos.json")" = "$TWO_JSON" ] && ok "multi: repos.json carries the request's repos" || fail "repos.json"
EXPECTED_ARGS=$(jq -cn --arg s "$SERVER" --arg d "$RSD" '[$s, "--config", ($d + "/repos.json"), "--state-dir", $d, "--max-turns", "150",
  "--model", "opus", "--effort", "high", "--deep-model", "opus", "--fast-model", "sonnet", "--system-prompt-file", ($d + "/repo-session-system-prompt.md"), "--anthropic-base-url", "http://w/n"]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$RSD/mcp.json")" = "$EXPECTED_ARGS" ] && ok "mcp.json args" || fail "mcp.json args ($(jq -c '.mcpServers["repo-session"].args' "$RSD/mcp.json"))"

# mcp.json still starts the real server
MCP_ARGS=()
while IFS= read -r a; do MCP_ARGS+=("$a"); done < <(jq -r '.mcpServers["repo-session"].args[]' "$RSD/mcp.json")
set +e
SERVER_OUT=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | JOB_SECRET=js-sekrit perl -e 'alarm 20; exec @ARGV' "$(jq -r '.mcpServers["repo-session"].command' "$RSD/mcp.json")" "${MCP_ARGS[@]}" 2>&1)
SERVER_RC=$?
set -e
[ "$SERVER_RC" -eq 0 ] && grep -q '"name":"ask_repos"' <<< "$SERVER_OUT" \
  && ok "prepared mcp.json starts the real server and lists ask_repos" || fail "prepared mcp.json server (rc=$SERVER_RC: $SERVER_OUT)"

# The tail: a late line reaches stderr, and finish ends the tail
echo 'late-line-from-a-repo-session' >> "$RSD/progress.log"
wait_until grep -q -F 'late-line-from-a-repo-session' "$ERR" && ok "tail carries a progress.log line to stderr" || fail "tail line (err: $(cat "$ERR"))"
TAIL_PID=$(cat "$RSD/tail.pid")
kill -0 "$TAIL_PID" 2>/dev/null && ok "tail runs after prepare" || fail "tail not running"

# finish: summary, stop_all, tail death
echo 1 > "$DIR_MULTI/st/runs"; echo 0.5 > "$DIR_MULTI/st/root_cost"; echo 'stderr-line-x' > "$DIR_MULTI/st/stderr.log"
echo '{"type":"result"}' > "$DIR_MULTI/progress/progress.jsonl"
rm -f "$DIR_MULTI/child"
perl -e '$SIG{TERM}="IGNORE"; setpgrp(0,0); exec @ARGV' bash -c 'sleep 30 & echo $! > "$1"; wait' _ "$DIR_MULTI/child" &
SLEEP_PID=$!; disown "$SLEEP_PID" 2>/dev/null || true
wait_until filled "$DIR_MULTI/child" || true
CHILD_PID=$(cat "$DIR_MULTI/child")
jq -n --argjson p "$SLEEP_PID" --arg t "$(cat "$DIR_MULTI/st/pod_started_at")" \
  '{repos:{alpha:{calls:[{startedAt:"2999-01-01T00:00:00.000Z",turns:2,costUsd:0.25}]}},active:{alpha:$p}}' > "$RSD/state.json"
FIN=$(adapter CLAUDE_RT_STATE="$DIR_MULTI/st" -- finish --request "$REQ_MULTI" 2>&1) && RC=0 || RC=$?
[ "$RC" = 0 ] && ok "finish exits 0" || fail "finish exit $RC"
grep -F 'Repo session alpha: calls=' <<< "$FIN" >/dev/null && grep -F 'Node cost in this pod (root + repo sessions): $' <<< "$FIN" >/dev/null \
  && ok "finish prints the repo-session cost summary" || fail "finish summary ($FIN)"
grep -qxF '=== Claude stderr ===' <<< "$FIN" && grep -qxF 'stderr-line-x' <<< "$FIN" && grep -qxF '=== Claude JSON output (first 1000 chars) ===' <<< "$FIN" \
  && grep -qxF '{"type":"result"}' <<< "$FIN" && ok "finish prints the Claude diagnostics" || fail "finish diagnostics ($FIN)"
wait_until all_dead "$SLEEP_PID" "$CHILD_PID" && ok "finish kills the process group named in state.json" || { fail "finish stop_all"; kill -KILL "$SLEEP_PID" "$CHILD_PID" 2>/dev/null || true; }
wait "$SLEEP_PID" 2>/dev/null || true
wait_until all_dead "$TAIL_PID" && ok "the tail is dead after finish" || { fail "tail alive after finish"; kill "$TAIL_PID" 2>/dev/null || true; }

# finish: runs=0 is quiet; modes off and one print diagnostics but no summary
echo 0 > "$DIR_MULTI/st/runs"
FIN=$(adapter CLAUDE_RT_STATE="$DIR_MULTI/st" -- finish --request "$REQ_MULTI" 2>&1) && RC=0 || RC=$?
[ "$RC" = 0 ] && [ -z "$FIN" ] && ok "finish with runs=0 is quiet" || fail "finish runs=0 ($RC: $FIN)"
for m in off one; do
  if [ "$m" = off ]; then mk_req false null; else mk_req true "$ONE_JSON"; fi
  mkdir -p "$PDIR/st"; echo 1 > "$PDIR/st/runs"; echo diag-err > "$PDIR/st/stderr.log"
  FIN=$(adapter CLAUDE_RT_STATE="$PDIR/st" -- finish --request "$PREQ" 2>&1) && RC=0 || RC=$?
  [ "$RC" = 0 ] && grep -qxF 'diag-err' <<< "$FIN" && ! grep -F 'Node cost' <<< "$FIN" >/dev/null \
    && ok "finish in mode $m: diagnostics, no cost summary" || fail "finish mode $m ($RC: $FIN)"
done
adapter CLAUDE_RT_STATE="$TESTDIR/none" -- finish --request "$TESTDIR/missing.json" >/dev/null 2>&1 && ok "finish exits 0 on an unreadable request" || fail "finish with a bad request"

# Uncreatable RS_DIR: a regular file where its parent should be
mk_req true "$TWO_JSON"
rm -rf "$PDIR/progress"; : > "$PDIR/progress"
OUT=$(adapter $NEUTRAL CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>/dev/null) && RC=0 || RC=$?
[ "$RC" != 0 ] && grep -F 'could not prepare the repo-session state in' <<< "$OUT" >/dev/null \
  && ok "uncreatable RS_DIR fails with the reason on stdout" || fail "uncreatable RS_DIR ($RC: $OUT)"

# Credential check: refused before any claude call, naming the variable and printing no value
refused() { # label missing-var env...
  local label="$1" var="$2" all
  shift 2
  mk_req true "$TWO_JSON"
  OUT=$(adapter "$@" CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>"$PDIR/err") && RC=0 || RC=$?
  all="$OUT$(cat "$PDIR/err")"
  if [ "$RC" != 0 ] && grep -F "$var" <<< "$OUT" >/dev/null && ! grep -qE 'sekrit|http://' <<< "$all" \
    && [ ! -e "$PDIR/st/pod_started_at" ] && [ ! -e "$PDIR/progress/repo-sessions" ] && [ ! -s "$PDIR/err" ] \
    && [ "$(ls "$PDIR/st")" = node-request.json ]; then
    ok "$label: refused naming $var, nothing else written"
  else
    fail "$label ($RC: $OUT)"
  fi
}
refused "prepare refuses without CHORUSKUBE_MODEL_BASE_URL" CHORUSKUBE_MODEL_BASE_URL JOB_SECRET=js-sekrit
refused "prepare refuses without JOB_SECRET" JOB_SECRET CHORUSKUBE_MODEL_BASE_URL=http://w/n-sekrit
refused "prepare refuses the Claude env alone" CHORUSKUBE_MODEL_BASE_URL \
  CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit-x ANTHROPIC_BASE_URL=http://w/o-sekrit
refused "prepare refuses with no env" CHORUSKUBE_MODEL_BASE_URL HOME=/h
mk_req false null
OUT=$(adapter CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>/dev/null) && RC=0 || RC=$?
[ "$RC" = 0 ] && ok "neutral env alone passes the credential check" || fail "neutral env ($RC)"

# The diagnostic: presence only
mk_req false null
adapter CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js-sekrit CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>"$PDIR/err" >/dev/null || true
grep -qxF 'model route: present' "$PDIR/err" && ok "prepare diagnostic: model route present" || fail "prepare diagnostic: model route present"
diag() { env -i PATH="$PATH" HOME=/h "$@" bash -c 'source "$0"; claude_rt_auth_diagnostic' "$ADAPTER" 2>&1; }
D_VIA=$(diag ANTHROPIC_BASE_URL=http://w/x CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit-1)
D_TOK=$(diag CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit-1)
D_NONE=$(diag)
grep -qxF 'model route: present' <<< "$D_VIA" && ok "diagnostic: model route present" || fail "diagnostic: model route present"
grep -qxF 'model route: MISSING' <<< "$D_TOK" && ok "diagnostic: a token alone is no model route" || fail "diagnostic: token alone"
grep -qxF 'model route: MISSING' <<< "$D_NONE" && ok "diagnostic: model route missing" || fail "diagnostic: model route missing"
if grep -qE 'sekrit|length|http://w' <<< "$D_VIA$D_TOK$D_NONE$(cat "$PDIR/err")"; then fail "diagnostic leaks a value or length"; else ok "diagnostic prints no value or length"; fi

# M1/M3/M5: failures carry their reason on stdout and a non-zero status
mk_req true "$TWO_JSON"
mkdir -p "$PDIR/progress/repo-sessions/mcp.json"
OUT=$(adapter $NEUTRAL CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$PREQ" 2>/dev/null) && RC=0 || RC=$?
[ "$RC" != 0 ] && grep -F 'could not write the repo-session MCP config in' <<< "$OUT" >/dev/null \
  && ok "an mcp.json it cannot write fails prepare" || fail "unwritable mcp.json ($RC: $OUT)"
mk_req true "$ONE_JSON"
WRAP_BAD="$TESTDIR/wrap-bad.sh"
{ cat "$WRAP" | sed '$d'; echo 'repo_sessions_system_prompt_section() { return 1; }'; echo 'claude_rt_main "$@"'; } > "$WRAP_BAD"
OUT=$(env -i PATH="$PATH" HOME=/h CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js CLAUDE_RT_STATE="$PDIR/st" bash "$WRAP_BAD" prepare --request "$PREQ" 2>/dev/null) && RC=0 || RC=$?
[ "$RC" != 0 ] && grep -F 'could not compose the repository section' <<< "$OUT" >/dev/null \
  && ok "a failing section fails prepare" || fail "failing section ($RC: $OUT)"
OUT=$(adapter $NEUTRAL CLAUDE_RT_STATE="$PDIR/st" -- prepare --request "$TESTDIR/missing.json" 2>/dev/null) && RC=0 || RC=$?
[ "$RC" != 0 ] && grep -F 'cannot read request file' <<< "$OUT" >/dev/null \
  && ok "an unreadable request fails prepare with the reason on stdout" || fail "unreadable request ($RC: $OUT)"
for sub in prepare finish; do
  adapter -- "$sub" >/dev/null 2>&1 && RC=0 || RC=$?
  [ "$RC" = 64 ] && ok "$sub without --request exits 64" || fail "$sub without --request ($RC)"
done

# --- Repo sessions: a prepare followed by an import leaves the restored state.json for run ---
# The driver prepares before it imports, and run's MCP server reads state.json from the state
# dir prepare set up, so the import's restored copy must be the one there when run starts.
ORD="$TESTDIR/order"; ORD_WS="$ORD/ws"; ORD_H="$ORD/home"; ORD_BIN="$ORD/bin"
mkdir -p "$ORD_WS/alpha" "$ORD_WS/beta" "$ORD_H" "$ORD/progress" "$ORD/stage/root" "$ORD/stage/repos/alpha" "$ORD_BIN"
cp "$BIN/stdbuf" "$ORD_BIN/stdbuf"
cat > "$ORD_BIN/claude" <<'FAKE'
#!/bin/bash
if [ "${1:-}" = --version ]; then echo "2.1.280 (Claude Code)"; exit 0; fi
prev="" mcp=""
for a in "$@"; do [ "$prev" = --mcp-config ] && mcp="$a"; prev="$a"; done
sd=$(jq -r '.mcpServers["repo-session"].args as $a | $a[($a | index("--state-dir")) + 1]' "$mcp")
cp "$sd/state.json" "$ORD_SEEN"
printf '%s\n' '{"type":"system","subtype":"init","session_id":"sess-root"}' \
  '{"type":"result","subtype":"success","is_error":false,"result":"done"}'
FAKE
chmod +x "$ORD_BIN/claude"
ORD_REPOS=$(jq -cn --arg a "$ORD_WS/alpha" --arg b "$ORD_WS/beta" '[{name:"alpha",local_path:$a},{name:"beta",local_path:$b}]')
ord_req() { # prompt resume sysfile -> stdout
  jq -n --arg ws "$ORD_WS" --arg d "$ORD" --argjson repos "$ORD_REPOS" --argjson p "$1" --argjson r "$2" --argjson sp "$3" '{
    prompt: $p, system_prompt_file: $sp, tier: "deep", effort: null, max_turns: 9, workdir: $ws, extra_dirs: [],
    repos: $repos, resume_session: $r, repo_sessions: true, result_file: ($d + "/result.json"),
    progress_file: ($d + "/progress/progress.jsonl")}'
}
ord_req null null null > "$ORD/node.json"
ord_req '"go on"' '"sess-root"' null > "$ORD/run.json"
echo '{"line":"root"}' > "$ORD/stage/root/sess-root.jsonl"
echo '{"line":"alpha"}' > "$ORD/stage/repos/alpha/sid-alpha.jsonl"
printf '{"repos":{"alpha":{"sessionId":"sid-alpha","calls":[]}},"active":{}}' > "$ORD/stage/state.json"
(cd "$ORD/stage" && COPYFILE_DISABLE=1 tar -czf "$ORD/sess-root.tar.gz" root repos state.json)
ord() { env -i PATH="$ORD_BIN:$PATH" HOME="$ORD_H" CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=js-sekrit \
  CLAUDE_RT_STATE="$ORD/st" ORD_SEEN="$ORD/seen.json" "$@"; }
ORD_RSD="$ORD/progress/repo-sessions"
ORD_P_RC=0; ord bash "$WRAP" prepare --request "$ORD/node.json" > "$ORD/section" 2> "$ORD/prepare.err" || ORD_P_RC=$?
ORD_I_RC=0; ORD_PROMPT=$(ord bash "$ADAPTER" import-session --session sess-root --in "$ORD/sess-root.tar.gz" 2> "$ORD/import.err") || ORD_I_RC=$?
[ "$ORD_P_RC" = 0 ] && [ "$ORD_I_RC" = 0 ] && [ -n "$ORD_PROMPT" ] && [ -f "$ORD_RSD/mcp.json" ] \
  && jq -e '.repos.alpha.sessionId == "sid-alpha"' "$ORD_RSD/state.json" >/dev/null 2>&1 \
  && ok "repo sessions: an import after prepare leaves the restored state.json beside prepare's mcp.json" \
  || fail "repo sessions: an import after prepare ($ORD_P_RC/$ORD_I_RC: $(cat "$ORD/prepare.err" "$ORD/import.err" 2>/dev/null | tail -5))"
ORD_R_RC=0; ord bash "$ADAPTER" run --request "$ORD/run.json" > /dev/null 2> "$ORD/run.err" || ORD_R_RC=$?
[ "$ORD_R_RC" = 0 ] && jq -e '.repos.alpha.sessionId == "sid-alpha"' "$ORD/seen.json" >/dev/null 2>&1 \
  && [ "$(jq -r .outcome "$ORD/result.json" 2>/dev/null)" = completed ] \
  && ok "repo sessions: the resumed run's MCP server finds the restored state.json" \
  || fail "repo sessions: the resumed run's MCP server finds the restored state.json ($ORD_R_RC: $(cat "$ORD/seen.json" 2>/dev/null) $(tail -3 "$ORD/run.err"))"
ord bash "$WRAP" finish --request "$ORD/node.json" >/dev/null 2>&1 || true

# M7: finish forgets the tail pid, so a second finish is harmless
[ ! -e "$RSD/tail.pid" ] && ok "finish removes tail.pid" || fail "tail.pid left behind"
adapter CLAUDE_RT_STATE="$DIR_MULTI/st" -- finish --request "$REQ_MULTI" >/dev/null 2>&1 && ok "a second finish is harmless" || fail "second finish"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
