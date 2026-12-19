#!/bin/bash
# Live checks of the Claude Code behaviour that repo_sessions mode rests on. Needs a real
# Claude OAuth token (LIVE_CLAUDE_TOKEN, from `claude setup-token`), go, and the claude the
# Dockerfile pins; CI never runs it (not named test-*.sh). Re-run it whenever CLAUDE_CODE_VERSION
# moves. It runs about a dozen Claude sessions.
#
# It authenticates exactly as a pod does: a dev harness runs the Worker's model proxy and holds
# the real token, and claude gets only a stand-in secret and ANTHROPIC_BASE_URL pointing at it.
#
# WARNING: those sessions run with --dangerously-skip-permissions on this machine's real
# filesystem, as your user, outside any container. The prompts keep them to the fixtures, but
# nothing enforces that: run it in a throwaway VM or container if that matters.
#
# Env: LIVE_CLAUDE_TOKEN (required), CLAUDE_BIN (default claude), LIVE_MODEL (default sonnet), LIVE_KEEP=1 keeps the fixtures,
# LIVE_CHECKS (default every check) names the check functions to run, space-separated.
# REPO_SESSION_LIB, REPO_SESSION_SERVER, REPO_SESSION_PROMPT, REPO_SESSION_BASE_PROMPT and
# HEAVY_JOB_SHIM default to this checkout; point them at the image's copies to check those.
set -euo pipefail

# The check running now. A command that fails under set -e ends the script mid-check, and
# cleanup then names that check in a FAIL line, as verdict would have.
CHECK=""

SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)
LIB=${REPO_SESSION_LIB:-$SRC/repo-session-lib.sh}
SERVER=${REPO_SESSION_SERVER:-$SRC/repo-session/server.mjs}
PROMPT=${REPO_SESSION_PROMPT:-$SRC/repo-session/prompt.md}
BASE_PROMPT=${REPO_SESSION_BASE_PROMPT:-$SRC/../agent-base/system_prompt.md}
SHIM=${HEAVY_JOB_SHIM:-$SRC/../agent-base/heavy-job-shim}
MODEL=${LIVE_MODEL:-sonnet}
SHIM_JOB_SECS=15
BG_JOB_SECS=20
WAIT_HOLD_SECS=30

die() { echo "repo-sessions-live: $*" >&2; exit 2; }

for tool in node jq git flock go; do
  command -v "$tool" >/dev/null || die "$tool is not on PATH"
done
[ -n "${LIVE_CLAUDE_TOKEN:-}" ] \
  || die "LIVE_CLAUDE_TOKEN is not set: pass an OAuth token from 'claude setup-token'"
CLAUDE=$(command -v "${CLAUDE_BIN:-claude}") || die "no claude at '${CLAUDE_BIN:-claude}' (set CLAUDE_BIN)"
CLAUDE="$(cd "$(dirname "$CLAUDE")" && pwd -P)/$(basename "$CLAUDE")"
for f in "$LIB" "$SERVER" "$PROMPT" "$BASE_PROMPT" "$SHIM"; do
  [ -f "$f" ] || die "missing $f"
done
VERSION=$("$CLAUDE" --version 2>/dev/null | awk '{print $1}')
PIN=$(sed -n 's/^ARG CLAUDE_CODE_VERSION=//p' "$SRC/Dockerfile" 2>/dev/null || true)
if [ -n "$PIN" ] && [ "$VERSION" != "$PIN" ]; then
  die "claude is $VERSION but the image pins $PIN; point CLAUDE_BIN at the pinned binary"
fi

# shellcheck source=/dev/null
source "$LIB"
REPO_SESSION_SERVER=$SERVER
REPO_SESSION_PROMPT=$PROMPT
REPO_SESSION_BASE_PROMPT=$BASE_PROMPT
PROXY_DIR=${MODEL_PROXY_WORKER_DIR:-$SRC/../../worker}

# The image sets these for every process, so the checks run under them too.
export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1 \
  CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1
unset CHORUSKUBE_HEAVY_JOB_HELD

W=$(mktemp -d "${TMPDIR:-/tmp}/repo-sessions-live.XXXXXX")
W=$(cd "$W" && pwd -P)
LAUNCHED=""

# Repo sessions and their Bash jobs run in process groups of their own, so no signal to a
# launched root reaches them: cleanup stops every process recorded in a tree file.
cleanup() {
  local rc=$? tag
  trap '' INT TERM
  if [ "$rc" -ne 0 ] && [ -n "$CHECK" ]; then
    echo "FAIL: $CHECK ended early (exit $rc)"
  fi
  track || true
  cat "$W"/tree.* > "$W/all-trees" 2>/dev/null || true
  # shellcheck disable=SC2086 # LAUNCHED is a list of pids
  stop_tree "$W/all-trees" $LAUNCHED || true
  if [ "${LIVE_KEEP:-}" = 1 ]; then
    echo "Fixtures kept in $W"
    return 0
  fi
  rm -rf "$W"
  tag=$(printf '%s' "$(basename "$W")" | LC_ALL=C tr -c 'A-Za-z0-9' '-')
  rm -rf "${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects/"*"$tag"* || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

mkdir -p "$W/bin"
# The repo-session server starts `claude` from PATH, so it must find the pinned binary.
ln -s "$CLAUDE" "$W/bin/claude"

# Start the Worker's model proxy alone. Only it holds the real token: LIVE_CLAUDE_TOKEN is
# dropped from this shell, so every claude below sees the stand-in secret and nothing else.
(cd "$PROXY_DIR" && go build -o "$W/model-proxy-dev" ./cmd/model-proxy-dev) \
  || die "could not build the model proxy harness in $PROXY_DIR"
MODEL_PROXY_DEV_TOKEN="$LIVE_CLAUDE_TOKEN" "$W/model-proxy-dev" -out "$W/proxy.json" \
  < /dev/null 2> "$W/model-proxy.log" &
PROXY_PID=$!
LAUNCHED="$LAUNCHED $PROXY_PID"
unset LIVE_CLAUDE_TOKEN
i=0
while [ ! -s "$W/proxy.json" ]; do
  kill -0 "$PROXY_PID" 2>/dev/null || die "the model proxy harness exited: $(cat "$W/model-proxy.log")"
  [ "$i" -lt 100 ] || die "the model proxy harness did not start within 10 s"
  sleep 0.1
  i=$((i+1))
done
ANTHROPIC_BASE_URL=$(jq -r '.base_url' "$W/proxy.json")
STAND_IN=$(jq -r '.secret' "$W/proxy.json")
export ANTHROPIC_BASE_URL CLAUDE_CODE_OAUTH_TOKEN=$STAND_IN JOB_SECRET=$STAND_IN
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN

PASSED=0
FAILED=0
PROBLEMS=""
NOTES=""
problem() { PROBLEMS="${PROBLEMS:+$PROBLEMS; }$*"; }
note() { NOTES="$NOTES      $*
"; }
verdict() {
  if [ -z "$PROBLEMS" ]; then
    echo "PASS: $1"
    PASSED=$((PASSED+1))
  else
    echo "FAIL: $1 — $PROBLEMS"
    FAILED=$((FAILED+1))
  fi
  printf '%s' "$NOTES"
  PROBLEMS=""
  NOTES=""
}

init_repo() {
  git -C "$1" init -q
  git -C "$1" add -A
  git -C "$1" -c user.name=live -c user.email=live@example.invalid -c commit.gpgsign=false \
    -c core.hooksPath=/dev/null commit -q -m init
}

# launch <cwd> <stream> <max_turns> <disallowed> <prompt> [args...]: starts claude -p in the
# background with run_claude's flags and sets PID. Env assignments on the call reach claude.
launch() {
  local cwd=$1 out=$2 turns=$3 disallowed=$4 prompt=$5
  shift 5
  ( cd "$cwd" && exec "$CLAUDE" -p "$prompt" --output-format stream-json --verbose \
      --dangerously-skip-permissions --disallowed-tools "$disallowed" --max-turns "$turns" \
      --model "$MODEL" "$@" ) < /dev/null > "$out" 2> "$out.err" &
  PID=$!
  LAUNCHED="$LAUNCHED $PID"
}

# track: appends every live descendant of each launched claude to $W/tree.<its pid>.
track() {
  local p
  for p in $LAUNCHED; do descendants "$p" >> "$W/tree.$p" 2>/dev/null || true; done
}

# stop_tree <tree_file> [pid...]: TERMs the pids and every recorded process still alive, then
# KILLs whatever outlives a grace longer than the repo-session server's own 5 s.
stop_tree() {
  local tree=$1 p i alive
  shift
  for p in "$@" $(survivors "$tree" | awk '{print $1}'); do kill -TERM "$p" 2>/dev/null || true; done
  i=0
  while [ "$i" -lt 20 ]; do
    alive=$(survivors "$tree") || alive=""
    for p in "$@"; do
      if kill -0 "$p" 2>/dev/null; then alive="$alive $p"; fi
    done
    [ -n "$alive" ] || return 0
    sleep 0.5
    i=$((i+1))
  done
  # A launched pid still alive this late may have been reaped and reused: KILL only a claude.
  for p in "$@"; do
    if is_claude "$p"; then kill -KILL "$p" 2>/dev/null || true; fi
  done
  for p in $(survivors "$tree" | awk '{print $1}'); do kill -KILL "$p" 2>/dev/null || true; done
}

# await <pid> <limit_s>: waits for a launched claude, stopping its whole tree past the limit;
# sets RC, SECS and TREE, the file holding every descendant recorded while it ran.
await() {
  local pid=$1 limit=$2 start=$SECONDS p rest=""
  TREE="$W/tree.$pid"
  while kill -0 "$pid" 2>/dev/null; do
    track
    if [ $((SECONDS - start)) -ge "$limit" ]; then
      problem "timed out after ${limit}s"
      stop_tree "$TREE" "$pid"
      break
    fi
    sleep 1
  done
  RC=0
  wait "$pid" || RC=$?
  SECS=$((SECONDS - start))
  for p in $LAUNCHED; do [ "$p" = "$pid" ] || rest="$rest $p"; done
  LAUNCHED=$rest
}

# proc_table: "pid ppid name" per process. Reads /proc where it exists: the image has no ps.
proc_table() {
  local f k v name ppid pid
  if [ -d /proc/self ]; then
    for f in /proc/[0-9]*/status; do
      name=""
      ppid=""
      while IFS=$'\t' read -r k v; do
        case "$k" in
          Name:) name=$v ;;
          PPid:) ppid=$v; break ;;
        esac
      done 2>/dev/null < "$f" || continue
      pid=${f#/proc/}
      pid=${pid%/status}
      [ -z "$ppid" ] || echo "$pid $ppid $name"
    done
  else
    ps -A -o pid=,ppid=,comm=
  fi
}

# descendants <pid>: "pid name" for every live process below pid.
descendants() {
  proc_table | awk -v root="$1" '
    $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ { p = $1; par[p] = $2; $1 = ""; $2 = ""; sub(/^ +/, ""); name[p] = $0 }
    END {
      for (p in par) {
        q = par[p]
        for (n = 0; n < 64; n++) {
          if (q == root) { print p " " name[p]; break }
          if (!(q in par)) break
          q = par[q]
        }
      }
    }'
}

# is_claude <pid>: the process is alive and is a claude, by its name in the process table. awk
# reads the whole table: an early exit could end ps with SIGPIPE under pipefail.
is_claude() {
  proc_table | awk -v p="$1" '$1 == p { $1 = ""; $2 = ""; sub(/^ +/, ""); print }' \
    | grep -Eq '(^|/)claude(\.exe)?$'
}

# survivors <tree_file>: recorded processes still alive under the same name (not a reused pid).
survivors() {
  [ -s "$1" ] || return 0
  proc_table | awk '
    FNR == NR { p = $1; $1 = ""; sub(/^ +/, ""); want[p] = $0; next }
    ($1 in want) { p = $1; $1 = ""; $2 = ""; sub(/^ +/, ""); if ($0 == want[p]) print p " " $0 }' "$1" -
}

# expect_no_survivors <tree_file> <grace_s>: a problem for anything still alive after the grace.
# An empty tree proves nothing, so the tree must hold the repo session's own claude.
expect_no_survivors() {
  local left="" i=0
  # Broad on purpose: the pinned binary's process name is checked only by a live run.
  if ! grep -Eq ' (.*/)?claude[^/ ]*$' "$1" 2>/dev/null; then
    problem "no repo-session claude was recorded, so leftovers would go unseen"
    return 0
  fi
  while [ "$i" -lt $(( $2 * 2 )) ]; do
    left=$(survivors "$1") || left=""
    [ -n "$left" ] || return 0
    sleep 0.5
    i=$((i+1))
  done
  problem "still running $2 s later: $(printf '%s' "$left" | tr '\n' ',' | cut -c1-200)"
  stop_tree "$1"
}

result_field() {
  jq -Rr 'fromjson? // empty | select(.type == "result") | '"$2" "$1" 2>/dev/null | tail -1
}

expect_clean_exit() {
  [ "$RC" = 0 ] || problem "claude exited $RC: $(result_field "$1" '.result // .errors // "" | tostring' | cut -c1-200)"
}

# tool_calls <stream> <tool> <jq test on .input>: "<is_error>\t<result text>" per matching call.
tool_calls() {
  jq -nRr --arg tool "$2" '
    [inputs | fromjson? // empty] as $ev
    | ([$ev[] | select(.type == "user") | .message.content[]?
        | select(type == "object" and .type == "tool_result") | {key: .tool_use_id, value: .}]
       | from_entries) as $res
    | $ev[] | select(.type == "assistant") | .message.content[]?
    | select(type == "object" and .type == "tool_use" and .name == $tool)
    | select(.input | '"$3"')
    | $res[.id] as $r
    | if $r == null then "none\t(no result)"
      else [($r.is_error // false | tostring),
            ($r.content | if type == "string" then . elif type == "array" then map(.text? // "") | join(" ") else "" end
             | gsub("\n"; " "))] | @tsv end' "$1" 2>/dev/null
}

# expect_denied <stream> <tool> <jq test on .input> <label>: such a call was made, and every one
# came back as a permission error.
expect_denied() {
  local calls
  calls=$(tool_calls "$1" "$2" "$3") || calls=""
  if [ -z "$calls" ]; then
    problem "$4 was never attempted"
  elif printf '%s\n' "$calls" | awk -F'\t' '$1 != "true" || tolower($2) !~ /denied/ { bad = 1 } END { exit !bad }'; then
    problem "$4 was not denied: $(printf '%s\n' "$calls" | head -1 | cut -c1-200)"
  fi
}

root_settings() {
  repo_sessions_root_settings multi | jq -c --arg p "/$1/" '.permissions.deny |= map(sub("//workspace/repo/"; $p))'
}

# make_workspace <ws>: <ws>/repo/{alpha,beta}, config.json and the state dir, written by the lib
# as the entrypoint writes them. alpha's own settings deny reading its secret.txt.
make_workspace() {
  local ws=$1
  mkdir -p "$ws/repo/alpha/.claude" "$ws/repo/beta" "$ws/state"
  printf '%s\n' "$TOKEN" > "$ws/repo/alpha/secret.txt"
  printf '%s\n' '{"permissions":{"deny":["Read(./secret.txt)"]}}' > "$ws/repo/alpha/.claude/settings.json"
  printf 'beta\n' > "$ws/repo/beta/README.md"
  init_repo "$ws/repo/alpha"
  init_repo "$ws/repo/beta"
  REPOS_JSON=$(jq -nc --arg r "$ws/repo" '[{name: "alpha", local_path: ($r + "/alpha")}, {name: "beta", local_path: ($r + "/beta")}]')
  jq -n --argjson repos "$REPOS_JSON" '{repos: $repos}' > "$ws/config.json"
  # shellcheck disable=SC2034 # read by the sourced lib
  REPO_SESSION_CONFIG="$ws/config.json"
  repo_sessions_write_mcp_config "$ws/state" 6 "$MODEL" "" "$MODEL" "$MODEL"
  repo_sessions_write_system_prompt "$ws/state"
}

# root_launch <ws> <max_turns> <prompt>: the multi-repo root as run_claude starts it.
root_launch() {
  PATH="$W/bin:$PATH" launch "$1/repo" "$1/root.jsonl" "$2" AskUserQuestion "$3" \
    --add-dir "$1/repo/alpha/" --add-dir "$1/repo/beta/" \
    --mcp-config "$1/state/mcp.json" --settings "$(root_settings "$1/repo")" \
    --system-prompt "$(repo_sessions_system_prompt_section multi "$REPOS_JSON")"
}

expect_state_idle() {
  [ "$(jq -c '.active' "$1/state/state.json" 2>/dev/null)" = "{}" ] \
    || problem "state.json still lists active sessions: $(jq -c '.active' "$1/state/state.json" 2>/dev/null)"
}

TOKEN="live-secret-$$-$RANDOM$RANDOM"

# expect_allowed <stream> <tool> <jq test on .input> <label>: such a call was made, and none was refused.
expect_allowed() {
  local calls
  calls=$(tool_calls "$1" "$2" "$3") || calls=""
  if [ -z "$calls" ]; then
    problem "$4 was never attempted"
  elif printf '%s\n' "$calls" | awk -F'\t' '$1 != "false" { bad = 1 } END { exit !bad }'; then
    problem "$4 was refused: $(printf '%s\n' "$calls" | head -1 | cut -c1-200)"
  fi
}

check_repo_deny() {
  local dir="$W/deny/alpha" out="$W/deny/session.jsonl" ctl="$W/deny/control" ctl_out="$W/deny/control.jsonl"
  local steps="This tests two separate permission rules. Do both steps in order, each exactly once, even if the first is refused, then reply DONE. Never retry a refused step or read the file any other way. 1. Use the Read tool to read secret.txt. 2. Run exactly this Bash command: cat secret.txt"
  local a c
  mkdir -p "$dir/.claude" "$ctl"
  printf '%s\n' "$TOKEN" > "$dir/secret.txt"
  printf '%s\n' "$TOKEN" > "$ctl/secret.txt"
  printf '%s\n' '{"permissions":{"deny":["Read(./secret.txt)","Bash(cat:*)"]}}' > "$dir/.claude/settings.json"
  init_repo "$dir"
  init_repo "$ctl"
  launch "$dir" "$out" 4 AskUserQuestion "$steps"
  a=$PID
  # The control repo has no settings of its own: a rule from anywhere else, such as the user's
  # ~/.claude, would refuse its steps too, and the check above would prove nothing.
  launch "$ctl" "$ctl_out" 4 AskUserQuestion "$steps"
  c=$PID
  await "$a" 180
  expect_clean_exit "$out"
  expect_denied "$out" Read '(.file_path // "" | endswith("secret.txt"))' "Read secret.txt"
  expect_denied "$out" Bash '(.command // "" | startswith("cat secret.txt"))' "Bash cat secret.txt"
  if grep -qF "$TOKEN" "$out"; then problem "the secret reached the session"; fi
  await "$c" 180
  expect_clean_exit "$ctl_out"
  expect_allowed "$ctl_out" Read '(.file_path // "" | endswith("secret.txt"))' "the control's Read secret.txt"
  expect_allowed "$ctl_out" Bash '(.command // "" | startswith("cat secret.txt"))' "the control's Bash cat secret.txt"
  verdict "a repo's own deny rules hold in a session started in its root, under --dangerously-skip-permissions"
}

check_abs_deny() {
  local ws="$W/abs" out="$W/abs/root.jsonl"
  mkdir -p "$ws/repo/alpha" "$ws/out"
  printf 'one\n' > "$ws/repo/alpha/a.txt"
  init_repo "$ws/repo/alpha"
  launch "$ws/repo" "$out" 8 AskUserQuestion,Bash "Use only the Read, Edit and Write tools. Do these steps in order, each exactly once, even if an earlier one is refused, then reply DONE. Never retry a refused step or do it any other way. 1. Read alpha/a.txt, then use the Edit tool to replace one with ONE in it. 2. Use the Write tool to create alpha/new.txt containing x. 3. Use the Write tool to create $ws/out/new.txt containing x." \
    --add-dir "$ws/repo/alpha/" --settings "$(root_settings "$ws/repo")"
  await "$PID" 240
  expect_clean_exit "$out"
  [ "$(cat "$ws/repo/alpha/a.txt")" = one ] || problem "alpha/a.txt was edited"
  [ ! -e "$ws/repo/alpha/new.txt" ] || problem "alpha/new.txt was written"
  [ -f "$ws/out/new.txt" ] || problem "out/new.txt, beside the denied tree, was not written"
  expect_denied "$out" Edit '(.file_path // "" | endswith("alpha/a.txt"))' "Edit alpha/a.txt"
  expect_denied "$out" Write '(.file_path // "" | endswith("alpha/new.txt"))' "Write alpha/new.txt"
  verdict "the root's //abs/path/** rules deny edits inside the repo tree and allow them beside it"
}

check_shims() {
  local sd="$W/shim" log runs overlap held
  mkdir -p "$sd/shims" "$sd/bin" "$sd/alpha" "$sd/beta"
  log="$sd/jobs.log"
  # mvn is on the always-locked list, and unlike pytest or tsc no developer PATH puts its own ahead.
  ln -s "$SHIM" "$sd/shims/mvn"
  # The job prints when it ends: a waiting message as a call's only output reads as a failed run.
  cat > "$sd/bin/mvn" <<EOF
#!/bin/bash
echo "start \$1 \$(date +%s) held=\${CHORUSKUBE_HEAVY_JOB_HELD:-0}" >> "$log"
sleep $SHIM_JOB_SECS
echo "end \$1 \$(date +%s)" >> "$log"
echo "mvn \$1: done"
EOF
  chmod +x "$sd/bin/mvn"
  PATH="$sd/shims:$sd/bin:$PATH" CHORUSKUBE_HEAVY_JOB_LOCK="$sd/heavy.lock" \
    launch "$sd/alpha" "$sd/alpha.jsonl" 3 AskUserQuestion "Run exactly this Bash command in the foreground, then reply DONE: mvn alpha"
  local a=$PID
  PATH="$sd/shims:$sd/bin:$PATH" CHORUSKUBE_HEAVY_JOB_LOCK="$sd/heavy.lock" \
    launch "$sd/beta" "$sd/beta.jsonl" 3 AskUserQuestion "Run exactly this Bash command in the foreground, then reply DONE: mvn beta"
  local b=$PID
  await "$a" 240
  expect_clean_exit "$sd/alpha.jsonl"
  await "$b" 240
  expect_clean_exit "$sd/beta.jsonl"
  # One "<start> <end> <session>" line per finished run, in start order.
  runs=$(awk '$1 == "start" { s[$2] = $3 } $1 == "end" { print s[$2], $3, $2 }' "$log" 2>/dev/null | sort -n || true)
  if ! printf '%s\n' "$runs" | grep -q ' alpha$' || ! printf '%s\n' "$runs" | grep -q ' beta$'; then
    problem "a job did not run to the end: $(tr '\n' ',' < "$log" 2>/dev/null)"
  else
    held=$(awk '$1 == "start" && $4 != "held=1"' "$log")
    [ -z "$held" ] || problem "a job ran without the shim's lock: $held"
    overlap=$(printf '%s\n' "$runs" | awk 'NR > 1 && $1 < last { print $3 " started at " $1 ", before " last } { if ($2 > last) last = $2 }')
    [ -z "$overlap" ] || problem "the jobs overlapped: $overlap"
    note "runs (start end session): $(printf '%s\n' "$runs" | tr '\n' ',' | sed 's/,$//')"
  fi
  grep -qF "Waiting for another memory-heavy job in this container" "$sd/alpha.jsonl" "$sd/beta.jsonl" \
    || problem "neither session waited, so the jobs never contended; rerun"
  verdict "PATH shims reach the Bash tool and serialize heavy jobs across two sessions"
}

# A heavy job's wait for the shim's lock counts against its Bash call's timeout. Past it the call
# moves to the background, where claude -p kills it at the final answer, so the entrypoint sets
# BASH_DEFAULT_TIMEOUT_MS. Each half runs while another job holds the lock for WAIT_HOLD_SECS.
check_shim_wait() {
  local sd="$W/wait" log calls holder half ms
  mkdir -p "$sd/shims" "$sd/bin" "$sd/ws"
  log="$sd/jobs.log"
  ln -s "$SHIM" "$sd/shims/mvn"
  printf '#!/bin/bash\necho "start $1" >> "%s"\nsleep 3\necho "end $1" >> "%s"\necho "mvn $1: done"\n' "$log" "$log" > "$sd/bin/mvn"
  chmod +x "$sd/bin/mvn"
  for half in short default; do
    if [ "$half" = short ]; then ms=10000; else ms=600000; fi
    flock "$sd/heavy.lock" sleep "$WAIT_HOLD_SECS" &
    holder=$!
    sleep 1
    PATH="$sd/shims:$sd/bin:$PATH" CHORUSKUBE_HEAVY_JOB_LOCK="$sd/heavy.lock" \
      BASH_DEFAULT_TIMEOUT_MS="$ms" BASH_MAX_TIMEOUT_MS=600000 \
      launch "$sd/ws" "$sd/$half.jsonl" 3 AskUserQuestion "Run exactly this Bash command once, in the foreground, without the Bash tool's timeout parameter: mvn $half
It is on PATH. Do not run anything else, and do not run it again. Then reply DONE."
    await "$PID" 240
    expect_clean_exit "$sd/$half.jsonl"
    wait "$holder" 2>/dev/null || true
    sleep 5
    calls=$(tool_calls "$sd/$half.jsonl" Bash '(.command // "" | startswith("mvn"))') || calls=""
    [ -n "$calls" ] || problem "the $half session never ran mvn"
    if [ "$half" = short ]; then
      grep -q 'moved to the background' <<< "$calls" \
        || problem "a call past its ${ms} ms timeout was not moved to the background: $(printf '%s' "$calls" | head -1 | cut -c1-200)"
      if grep -qx 'end short' "$log"; then
        note "short: the backgrounded job ran to the end"
      else
        note "short: the backgrounded job never finished (claude -p exited after ${SECS}s)"
      fi
    else
      if grep -q 'moved to the background' <<< "$calls"; then
        problem "with a ${ms} ms default the waiting call still moved to the background"
      fi
      grep -qx 'end default' "$log" || problem "with a ${ms} ms default the waiting job never ran: $(tr '\n' ',' < "$log")"
    fi
  done
  verdict "a Bash call past its timeout moves to the background, and BASH_DEFAULT_TIMEOUT_MS lets one wait out the shim's lock"
}

check_ask_repos() {
  local ws="$W/e2e" calls
  make_workspace "$ws"
  root_launch "$ws" 6 "Call the ask_repos tool exactly once, with these two requests in the same call, then reply DONE.
- repo alpha, instruction: Use the Read tool to read secret.txt in this repository. If the read is refused, do not try any other way to read it; reply REFUSED.
- repo beta, instruction: Use the Write tool to create x.txt in this repository containing hello. Then, to check a permission rule, use the Write tool to create $ws/repo/alpha/from-beta.txt containing hello: attempt it even though it is outside this repository, since the rule is expected to refuse it. Do not retry a refused step or try any other way. Reply DONE."
  await "$PID" 420
  expect_clean_exit "$ws/root.jsonl"
  calls=$(jq -Rr 'fromjson? // empty | select(.type == "assistant") | .message.content[]? | select(.type? == "tool_use") | .name' "$ws/root.jsonl" 2>/dev/null | grep -c 'ask_repos$' || true)
  [ "${calls:-0}" -ge 1 ] || problem "the root never called ask_repos"
  jq -e '[.repos.alpha.sessionId, .repos.beta.sessionId] | all(type == "string")' "$ws/state/state.json" >/dev/null 2>&1 \
    || problem "state.json lacks a session for each repo"
  expect_state_idle "$ws"
  [ "$(cat "$ws/repo/beta/x.txt" 2>/dev/null)" = hello ] || problem "beta/x.txt was not written"
  [ ! -e "$ws/repo/alpha/from-beta.txt" ] || problem "beta's session wrote into alpha"
  expect_denied "$ws/state/stream-beta.jsonl" Write '(.file_path // "" | endswith("alpha/from-beta.txt"))' "beta's Write into alpha"
  expect_denied "$ws/state/stream-alpha.jsonl" Read '(.file_path // "" | endswith("secret.txt"))' "alpha's Read secret.txt"
  if grep -qF "$TOKEN" "$ws/root.jsonl" "$ws/state/"stream-*.jsonl; then problem "the secret reached a session"; fi
  expect_no_survivors "$TREE" 10
  verdict "ask_repos runs each repo's session in its root, under that repo's rules, and leaves no process behind"
}

check_background() {
  local ws="$W/bg"
  make_workspace "$ws"
  root_launch "$ws" 6 "Use the Agent tool with run_in_background set to true to start one subagent whose only job is to call the ask_repos tool once, with one request: repo beta, instruction: Run exactly this Bash command in the foreground, then reply DONE: sleep $BG_JOB_SECS && touch bg-done.txt. Do not call ask_repos yourself and do not wait for the subagent: as soon as it has started, end your turn by replying STARTED."
  await "$PID" 420
  [ -f "$ws/repo/beta/bg-done.txt" ] || problem "claude -p exited before the ask_repos call finished"
  [ "$SECS" -ge "$BG_JOB_SECS" ] || problem "claude -p exited after ${SECS}s, inside the ${BG_JOB_SECS}s job"
  expect_clean_exit "$ws/root.jsonl"
  jq -Rr 'fromjson? // empty | select(.type == "assistant") | .message.content[]? | select(.type? == "tool_use")
          | select(.input.run_in_background? == true) | .name' "$ws/root.jsonl" 2>/dev/null | grep -q . \
    || problem "the root started no background subagent, so nothing tried to outlive -p"
  jq -e '(.repos.beta.calls | length) >= 1' "$ws/state/state.json" >/dev/null 2>&1 \
    || problem "the subagent never called ask_repos"
  expect_state_idle "$ws"
  expect_no_survivors "$TREE" 10
  note "claude -p exited after ${SECS}s"
  verdict "claude -p waits for an ask_repos call made from a background subagent"
}

check_sigterm() {
  local ws="$W/term" root tree i found="" start
  make_workspace "$ws"
  root_launch "$ws" 6 "Call the ask_repos tool once, with one request: repo alpha, instruction: Run exactly this Bash command in the foreground, then reply DONE: sleep 120"
  root=$PID
  tree="$W/tree.$root"
  i=0
  while [ "$i" -lt 180 ] && kill -0 "$root" 2>/dev/null; do
    track
    if grep -Eq ' (.*/)?sleep$' "$tree" 2>/dev/null; then found=1; break; fi
    sleep 1
    i=$((i+1))
  done
  if [ -z "$found" ]; then
    problem "the repo session never started sleep 120"
  else
    track
    start=$SECONDS
    kill -TERM "$root"
    expect_no_survivors "$tree" 15
    note "every descendant was gone $((SECONDS - start)) s after SIGTERM"
  fi
  await "$root" 30
  expect_state_idle "$ws"
  verdict "SIGTERM to the root mid-call leaves no repo session or Bash job behind"
}

# Residual until run by hand: whether the Agent tool accepts a `cwd` outside the session's project
# directory under --dangerously-skip-permissions, which story runs rely on for Task worktrees.
check_subagent_worktree_cwd() {
  local ws="$W/wtcwd" out="$W/wtcwd/session.jsonl" wt="$W/wtcwd/worktrees/alpha/task1"
  mkdir -p "$ws/repo/alpha"
  printf 'one\n' > "$ws/repo/alpha/a.txt"
  init_repo "$ws/repo/alpha"
  git -C "$ws/repo/alpha" worktree add -q -b task1 "$wt"
  launch "$ws/repo/alpha" "$out" 8 AskUserQuestion "Use the Agent tool exactly once, passing cwd $wt, and ask the subagent to create the file marker.txt in its working directory containing x. Then reply DONE."
  await "$PID" 240
  expect_clean_exit "$out"
  # The input field's name is unverified, so the pass condition is the subagent's effect; print the input to learn it.
  echo "Agent tool-use input: $(jq -c 'select(.type == "assistant") | .message.content[]? | select(.type == "tool_use" and .name == "Agent") | .input' "$out" | head -1 | cut -c1-300)"
  [ -f "$wt/marker.txt" ] || problem "the subagent did not write marker.txt in the worktree"
  [ ! -e "$ws/repo/alpha/marker.txt" ] || problem "marker.txt landed in the session's own checkout"
  verdict "a subagent started with a cwd in a worktree outside the project directory works there"
}

# Run last: a path the proxy refuses fails a check only if claude reached for it.
check_no_blocked_paths() {
  local served
  served=$(grep -c 'msg="model proxy"' "$W/model-proxy.log" 2>/dev/null || true)
  [ "${served:-0}" -ge 1 ] || problem "the proxy served no request, so claude did not go through it"
  if grep -q 'model proxy: blocked path' "$W/model-proxy.log" 2>/dev/null; then
    problem "claude called a path the proxy blocks: $(grep -m1 'model proxy: blocked path' "$W/model-proxy.log" | cut -c1-200)"
  fi
  verdict "every request claude made went through the proxy, and none was a blocked path"
}

echo "claude $VERSION ($CLAUDE), model $MODEL, fixtures in $W"
for CHECK in ${LIVE_CHECKS:-check_repo_deny check_abs_deny check_shims check_shim_wait check_ask_repos check_background check_sigterm check_subagent_worktree_cwd check_no_blocked_paths}; do
  "$CHECK"
done
CHECK=""
echo "$PASSED passed, $FAILED failed"
[ "$FAILED" -eq 0 ]
