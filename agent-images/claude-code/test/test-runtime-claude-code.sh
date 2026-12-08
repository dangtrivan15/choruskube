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
for sub in prepare run finish export-session import-session; do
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

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
