#!/bin/bash
# Tests for repo-session-lib.sh and the entrypoint blocks that switch on repo_sessions.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

IMAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="$IMAGE_DIR/repo-session-lib.sh"
ENTRYPOINT="$IMAGE_DIR/../agent-base/entrypoint.sh"
PROMPT_MD="$IMAGE_DIR/repo-session/prompt.md"
SERVER="$IMAGE_DIR/repo-session/server.mjs"

# bash 3.2 exits 0 when `source` fails under an EXIT trap, so check the file first.
if [ ! -f "$LIB" ]; then
  echo "FAIL: repo-session-lib.sh exists"
  exit 1
fi
# shellcheck source=/dev/null
source "$LIB"

# The image paths the lib defaults to must be where the Dockerfile puts the files.
[ "$REPO_SESSION_SERVER" = "/usr/local/lib/choruskube/repo-session/server.mjs" ] \
  && ok "lib points at the image's server.mjs" || fail "lib points at the image's server.mjs ($REPO_SESSION_SERVER)"
[ "$REPO_SESSION_PROMPT" = "/usr/local/lib/choruskube/repo-session/prompt.md" ] \
  && ok "lib points at the image's prompt.md" || fail "lib points at the image's prompt.md ($REPO_SESSION_PROMPT)"
[ "$REPO_SESSION_BASE_PROMPT" = "/usr/local/share/choruskube/system_prompt.md" ] \
  && ok "lib points at the image's system_prompt.md" || fail "lib points at the image's system_prompt.md ($REPO_SESSION_BASE_PROMPT)"
[ "$REPO_SESSION_CONFIG" = "/workspace/config.json" ] \
  && ok "lib points at the pod's config.json" || fail "lib points at the pod's config.json ($REPO_SESSION_CONFIG)"

BASE_PROMPT_FIXTURE="$TESTDIR/system_prompt.md"
printf '## Autonomous Operation\nBASE PROMPT BODY\n' > "$BASE_PROMPT_FIXTURE"
REPO_SESSION_SERVER="$SERVER"
REPO_SESSION_PROMPT="$PROMPT_MD"
REPO_SESSION_BASE_PROMPT="$BASE_PROMPT_FIXTURE"

ONE='[{"name":"alpha","url":"file:///x/alpha.git","local_path":"/workspace/repo/alpha"}]'
TWO='[{"name":"alpha","url":"file:///x/alpha.git","local_path":"/workspace/repo/alpha"},{"name":"beta","url":"file:///x/beta.git","local_path":"/workspace/repo/beta"}]'

# --- Test 1: mode for each flag x repo count ---
check_mode() {
  # $1 = flag, $2 = repos label, $3 = repos json, $4 = expected mode
  local got
  got=$(repo_sessions_mode "$1" "$3")
  [ "$got" = "$4" ] && ok "mode: flag='$1' repos=$2 -> $4" || fail "mode: flag='$1' repos=$2 -> $4 (got '$got')"
}
for flag in false "" null; do
  check_mode "$flag" none "" off
  check_mode "$flag" null null off
  check_mode "$flag" one "$ONE" off
  check_mode "$flag" two "$TWO" off
done
check_mode true none "" off
check_mode true null null off
check_mode true one "$ONE" one
check_mode true two "$TWO" multi

# --- Test 2: the root's working directory per mode ---
[ "$(repo_sessions_cwd off "$TWO")" = "/workspace/repo" ] && ok "cwd: off -> /workspace/repo" || fail "cwd: off -> /workspace/repo"
[ "$(repo_sessions_cwd off "")" = "/workspace/repo" ] && ok "cwd: off without repos -> /workspace/repo" || fail "cwd: off without repos -> /workspace/repo"
[ "$(repo_sessions_cwd multi "$TWO")" = "/workspace/repo" ] && ok "cwd: multi -> /workspace/repo" || fail "cwd: multi -> /workspace/repo"
[ "$(repo_sessions_cwd one "$ONE")" = "/workspace/repo/alpha" ] && ok "cwd: one -> the repo's local_path" || fail "cwd: one -> the repo's local_path ($(repo_sessions_cwd one "$ONE"))"

# --- Test 2b: Claude Code's project directory for a cwd ---
# Claude maps every character outside [A-Za-z0-9] to '-'; mapping only '/' would put a
# restored transcript where --resume never looks once a repo name has '.' or '_'.
check_project_dir() {
  # $1 = cwd, $2 = expected directory name under $HOME/.claude/projects
  local got
  got=$(HOME=/home/agent repo_sessions_project_dir "$1")
  [ "$got" = "/home/agent/.claude/projects/$2" ] \
    && ok "project dir: $1 -> $2" || fail "project dir: $1 -> $2 (got '$got')"
}
check_project_dir /workspace/repo -workspace-repo
check_project_dir /workspace/repo/alpha -workspace-repo-alpha
check_project_dir /workspace/repo/my_svc.io -workspace-repo-my-svc-io
check_project_dir /workspace/repo/Alpha-2 -workspace-repo-Alpha-2

# --- Test 3: the root's settings ---
EXPECTED_ROOT_SETTINGS='{"permissions":{"deny":["Edit(//workspace/repo/**)","Write(//workspace/repo/**)","NotebookEdit(//workspace/repo/**)","Bash(claude:*)"]}}'
[ "$(repo_sessions_root_settings multi)" = "$EXPECTED_ROOT_SETTINGS" ] \
  && ok "root settings: multi denies edits under /workspace/repo and running claude" \
  || fail "root settings: multi denies edits under /workspace/repo and running claude ($(repo_sessions_root_settings multi))"
repo_sessions_root_settings multi | jq -e . >/dev/null \
  && ok "root settings: multi is valid JSON" || fail "root settings: multi is valid JSON"
[ "$(repo_sessions_root_settings one)" = "{}" ] && ok "root settings: one -> {}" || fail "root settings: one -> {}"
[ "$(repo_sessions_root_settings off)" = "{}" ] && ok "root settings: off -> {}" || fail "root settings: off -> {}"

# The root's rule and each repo session's rule must use one absolute-path form; a change to
# one alone would leave the other matching nothing.
REPO_RULE=$(node --input-type=module -e "
import { settingsFor } from '$SERVER';
const repos = JSON.parse(process.argv[1]);
console.log(settingsFor(repos[0], repos).permissions.deny[0]);
" "$TWO")
[ "$REPO_RULE" = "Edit(//workspace/repo/beta/**)" ] && grep -qF 'Edit(//workspace/repo/**)' <<< "$(repo_sessions_root_settings multi)" \
  && ok "root and repo-session deny rules share the absolute-path form" \
  || fail "root and repo-session deny rules share the absolute-path form (repo rule '$REPO_RULE')"
# A nested claude escapes the heartbeat, stop and cost tracking of the session that started it.
REPO_BASH_RULES=$(node --input-type=module -e "
import { settingsFor } from '$SERVER';
const repos = JSON.parse(process.argv[1]);
console.log(settingsFor(repos[0], repos).permissions.deny.filter((r) => r.startsWith('Bash(')).join(' '));
" "$TWO")
[ "$REPO_BASH_RULES" = 'Bash(claude:*)' ] && grep -qF '"Bash(claude:*)"' <<< "$(repo_sessions_root_settings multi)" \
  && ok "a repo session denies running claude, in the root's form" \
  || fail "a repo session denies running claude, in the root's form (got '$REPO_BASH_RULES')"

# --- Test 4: the system-prompt section ---
SECTION_OFF=$(repo_sessions_system_prompt_section off "$TWO")
[ -z "$SECTION_OFF" ] && ok "section: off -> empty" || fail "section: off -> empty ($SECTION_OFF)"

SECTION_ONE=$(repo_sessions_system_prompt_section one "$ONE")
grep -q '^## Repository workspace$' <<< "$SECTION_ONE" && ok "section: one has the heading" || fail "section: one has the heading"
grep -qF '/workspace/repo/alpha' <<< "$SECTION_ONE" && grep -qF 'alpha' <<< "$SECTION_ONE" \
  && ok "section: one names the repo and its path" || fail "section: one names the repo and its path"
grep -qi 'root' <<< "$SECTION_ONE" && grep -qi 'settings, hooks and rules' <<< "$SECTION_ONE" \
  && ok "section: one says the cwd is the repo root and its settings apply" \
  || fail "section: one says the cwd is the repo root and its settings apply ($SECTION_ONE)"
! grep -q 'ask_repos' <<< "$SECTION_ONE" && ok "section: one has no ask_repos" || fail "section: one has no ask_repos"

SECTION_MULTI=$(repo_sessions_system_prompt_section multi "$TWO")
grep -q '^## Repository workspace$' <<< "$SECTION_MULTI" && ok "section: multi has the heading" || fail "section: multi has the heading"
grep -qF '/workspace/repo/alpha' <<< "$SECTION_MULTI" && grep -qF '/workspace/repo/beta' <<< "$SECTION_MULTI" \
  && ok "section: multi lists every repo path" || fail "section: multi lists every repo path"
for needle in 'ask_repos' 'Read, Grep and Glob' 'git log' 'git status' '`gh`' 'in one `ask_repos` call' \
    'self-contained' '`model`' 'question' 'Never start `claude`' '/workspace/out' 'report-result' '`artifact`'; do
  grep -qF -- "$needle" <<< "$SECTION_MULTI" \
    && ok "section: multi mentions $needle" || fail "section: multi mentions $needle"
done

# --- Test 5: the repo-session system prompt ---
for needle in '{{REPO}}' '/workspace/out' 'report-result' '`artifact`' 'roadmap' 'subagents' 'question' \
    'Never start `claude`'; do
  grep -qF -- "$needle" "$PROMPT_MD" && ok "prompt.md mentions $needle" || fail "prompt.md mentions $needle"
done
# A node-level tool run from one repo's session acts for the whole node: run-all-tests runs
# every repo's tests while their sessions edit, and writes the node's outputs.
OUTPUTS_RULE=$(awk '/^- \*\*The node.s outputs/{f=1; print; next} f && /^- \*\*/{exit} f' "$PROMPT_MD")
for tool in report-result artifact run-all-tests register-pr check-prs propose-roadmap update-task-status; do
  grep -qF "\`$tool\`" <<< "$OUTPUTS_RULE" \
    && ok "prompt.md keeps $tool out of a repo session" || fail "prompt.md keeps $tool out of a repo session ($OUTPUTS_RULE)"
done

SD="$TESTDIR/state"
mkdir -p "$SD"
repo_sessions_write_system_prompt "$SD"
SP="$SD/repo-session-system-prompt.md"
[ "$(head -1 "$SP" 2>/dev/null)" = "## Autonomous Operation" ] && grep -qF 'BASE PROMPT BODY' "$SP" \
  && ok "system prompt starts with system_prompt.md" || fail "system prompt starts with system_prompt.md"
grep -qF "$(head -1 "$PROMPT_MD")" "$SP" && grep -qF '{{REPO}}' "$SP" \
  && ok "system prompt ends with prompt.md, {{REPO}} left for the server" || fail "system prompt ends with prompt.md, {{REPO}} left for the server"
grep -qx 'BASE PROMPT BODY' "$SP" \
  && ok "system prompt keeps the base's last line whole" || fail "system prompt keeps the base's last line whole"

# --- Test 6: mcp.json ---
# An agent pod exports it; these cases set it only where they mean to.
unset ANTHROPIC_BASE_URL
repo_sessions_write_mcp_config "$SD" 150 opus high
MCP="$SD/mcp.json"
[ "$(jq -r '.mcpServers["repo-session"].command' "$MCP")" = "node" ] \
  && ok "mcp.json: repo-session runs on node" || fail "mcp.json: repo-session runs on node"
# The longest an AI node may run, so Temporal's deadline ends a call before this does.
EXECUTOR_TYPE_JAVA="$IMAGE_DIR/../../api-server/src/main/java/com/choruskube/core/model/enums/ExecutorType.java"
# || true: a moved source file must fail this test by name, not end the suite.
AI_CAP=$(sed -n 's/^ *ai(\([0-9_]*\)),.*/\1/p' "$EXECUTOR_TYPE_JAVA" 2>/dev/null | tr -d _ || true)
[ -n "$AI_CAP" ] && [ "$(jq '.mcpServers["repo-session"].timeout' "$MCP")" = "$((AI_CAP * 1000))" ] \
  && ok "mcp.json: timeout is ExecutorType.ai's cap ($AI_CAP s) in ms" \
  || fail "mcp.json: timeout is ExecutorType.ai's cap in ms (cap '${AI_CAP}', got $(jq '.mcpServers["repo-session"].timeout' "$MCP"))"
EXPECTED_ARGS=$(jq -cn --arg s "$SERVER" --arg d "$SD" \
  '[$s, "--config", "/workspace/config.json", "--state-dir", $d, "--max-turns", "150",
    "--model", "opus", "--effort", "high", "--system-prompt-file", ($d + "/repo-session-system-prompt.md")]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$MCP")" = "$EXPECTED_ARGS" ] \
  && ok "mcp.json: server args with model and effort" \
  || fail "mcp.json: server args with model and effort ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

repo_sessions_write_mcp_config "$SD" 100 "" ""
EXPECTED_ARGS=$(jq -cn --arg s "$SERVER" --arg d "$SD" \
  '[$s, "--config", "/workspace/config.json", "--state-dir", $d, "--max-turns", "100",
    "--system-prompt-file", ($d + "/repo-session-system-prompt.md")]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$MCP")" = "$EXPECTED_ARGS" ] \
  && ok "mcp.json: no --model/--effort when unset" \
  || fail "mcp.json: no --model/--effort when unset ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

ANTHROPIC_BASE_URL=http://w/api/v1/model/anthropic/r/e repo_sessions_write_mcp_config "$SD" 100 "" ""
EXPECTED_ARGS=$(jq -cn --arg s "$SERVER" --arg d "$SD" \
  '[$s, "--config", "/workspace/config.json", "--state-dir", $d, "--max-turns", "100",
    "--system-prompt-file", ($d + "/repo-session-system-prompt.md"),
    "--anthropic-base-url", "http://w/api/v1/model/anthropic/r/e"]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$MCP")" = "$EXPECTED_ARGS" ] \
  && ok "mcp.json: ends with --anthropic-base-url when ANTHROPIC_BASE_URL is set" \
  || fail "mcp.json: ends with --anthropic-base-url when ANTHROPIC_BASE_URL is set ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

# --- Auth diagnostic: reports presence only, never the token or its length ---
DIAG="$TESTDIR/diag.sh"
{
  echo 'HOME=/h'
  awk '/^  echo "=== Pre-claude auth diagnostic ==="/{f=1} f{print} /^  echo "=== End diagnostic ==="/{exit}' "$ENTRYPOINT" \
    | grep -v 'claude --version'
} > "$DIAG"
diag() { env -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_BASE_URL "$@" bash "$DIAG" 2>&1; }
D_VIA=$(diag ANTHROPIC_BASE_URL=http://w/x CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit-1)
D_TOK=$(diag CLAUDE_CODE_OAUTH_TOKEN=tok-sekrit-1)
D_NONE=$(diag)
grep -qxF 'Claude: via Worker' <<< "$D_VIA" && ok "diagnostic: via Worker with a base URL" || fail "diagnostic: via Worker with a base URL"
grep -qxF 'CLAUDE_CODE_OAUTH_TOKEN: present' <<< "$D_TOK" && ok "diagnostic: token present" || fail "diagnostic: token present"
grep -qxF 'CLAUDE_CODE_OAUTH_TOKEN: MISSING' <<< "$D_NONE" && ok "diagnostic: token missing" || fail "diagnostic: token missing"
if grep -qE 'sekrit|length|http://w' <<< "$D_VIA$D_TOK$D_NONE"; then fail "diagnostic leaks a value or length"; else ok "diagnostic prints no value or length"; fi

# The generated command line must be one the real server accepts.
SERVER_CONFIG="$TESTDIR/server-config.json"
jq -n --argjson r "$TWO" '{repos: $r}' > "$SERVER_CONFIG"
REPO_SESSION_CONFIG="$SERVER_CONFIG"
repo_sessions_write_mcp_config "$SD" 100 "" ""
MCP_ARGS=()
while IFS= read -r a; do MCP_ARGS+=("$a"); done < <(jq -r '.mcpServers["repo-session"].args[]' "$MCP")
set +e
SERVER_OUT=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | perl -e 'alarm 20; exec @ARGV' "$(jq -r '.mcpServers["repo-session"].command' "$MCP")" "${MCP_ARGS[@]}" 2>&1)
SERVER_RC=$?
set -e
[ "$SERVER_RC" -eq 0 ] && grep -q '"name":"ask_repos"' <<< "$SERVER_OUT" \
  && ok "mcp.json's command line starts the real server and lists ask_repos" \
  || fail "mcp.json's command line starts the real server and lists ask_repos (rc=$SERVER_RC: $SERVER_OUT)"
REPO_SESSION_CONFIG=/workspace/config.json

# --- Test 7: Step 3 appends the section only with the flag on ---
make_origin() {
  # $1 = repo name; leaves a bare repo at $TESTDIR/origins/$1.git with one commit
  local seed="$TESTDIR/origins/$1-seed"
  mkdir -p "$seed"
  git -C "$seed" init -q -b main
  echo "$1" > "$seed/README"
  git -C "$seed" add README
  git -C "$seed" -c user.email=t@example.com -c user.name=t commit -q -m init
  git clone -q --bare "$seed" "$TESTDIR/origins/$1.git"
}
make_origin alpha
make_origin beta

run_step3() {
  # $1 = REPO_SESSIONS value, $2 = case dir. Writes the composed SYSTEM_PROMPT to $2/prompt.
  local case_dir="$2"
  mkdir -p "$case_dir"
  jq -n --arg ua "file://$TESTDIR/origins/alpha.git" --arg pa "$case_dir/repo/alpha" \
    --arg ub "file://$TESTDIR/origins/beta.git" --arg pb "$case_dir/repo/beta" \
    '{repos: [{name: "alpha", url: $ua, local_path: $pa}, {name: "beta", url: $ub, local_path: $pb}]}' \
    > "$case_dir/config.json"
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$LIB"
    echo 'SYSTEM_PROMPT="BASE"'
    echo 'REPO_URL=""'
    echo 'WORKING_BRANCH=""'
    printf 'REPO_SESSIONS=%q\n' "$1"
    echo 'rebase_onto_default() { :; }'
    echo 'finish_repo_bases() { :; }'
    awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT" | sed "s#/workspace/config.json#$case_dir/config.json#g"
    printf 'printf "%%s" "$SYSTEM_PROMPT" > %q\n' "$case_dir/prompt"
  } > "$case_dir/step3.sh"
  bash "$case_dir/step3.sh" > "$case_dir/out" 2>&1
}

if run_step3 false "$TESTDIR/s3-off"; then
  ok "Step 3, flag off: exits 0"
else
  fail "Step 3, flag off: exits 0 ($(cat "$TESTDIR/s3-off/out"))"
fi
P_OFF=$(cat "$TESTDIR/s3-off/prompt" 2>/dev/null || true)
grep -q '^## Multi-Repository Workspace$' <<< "$P_OFF" && ! grep -q '^## Repository workspace$' <<< "$P_OFF" \
  && ok "Step 3, flag off: today's Multi-Repository Workspace section only" \
  || fail "Step 3, flag off: today's Multi-Repository Workspace section only ($P_OFF)"
[ -f "$TESTDIR/s3-off/repo/alpha/README" ] && [ -f "$TESTDIR/s3-off/repo/beta/README" ] \
  && ok "Step 3, flag off: both repos cloned" || fail "Step 3, flag off: both repos cloned"

if run_step3 true "$TESTDIR/s3-on"; then
  ok "Step 3, flag on: exits 0"
else
  fail "Step 3, flag on: exits 0 ($(cat "$TESTDIR/s3-on/out"))"
fi
P_ON=$(cat "$TESTDIR/s3-on/prompt" 2>/dev/null || true)
grep -q '^## Repository workspace$' <<< "$P_ON" && ! grep -q '^## Multi-Repository Workspace$' <<< "$P_ON" \
  && ok "Step 3, flag on: the Repository workspace section replaces it" \
  || fail "Step 3, flag on: the Repository workspace section replaces it ($P_ON)"
grep -qF "$TESTDIR/s3-on/repo/beta" <<< "$P_ON" && grep -q 'ask_repos' <<< "$P_ON" \
  && ok "Step 3, flag on: the multi section names the clones" || fail "Step 3, flag on: the multi section names the clones"
[ -f "$TESTDIR/s3-on/repo/alpha/README" ] && [ -f "$TESTDIR/s3-on/repo/beta/README" ] \
  && ok "Step 3, flag on: both repos cloned" || fail "Step 3, flag on: both repos cloned"

# --- Test 8: Step 3b sets the mode, cwd, workspace roots and state dir ---
# Extracted up to the heartbeat setup, which needs the image's quota-lib.sh.
run_step3b() {
  # $1 = REPO_SESSIONS, $2 = repos json, $3 = dir standing in for /workspace/repo, $4 = state dir
  local harness="$TESTDIR/step3b.sh"
  # The lib names /workspace/repo too, and Step 3b checks that the folder exists.
  sed "s#/workspace/repo#$3#g" "$LIB" > "$TESTDIR/step3b-lib.sh"
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$TESTDIR/step3b-lib.sh"
    printf 'REPO_SESSION_BASE_PROMPT=%q\n' "$BASE_PROMPT_FIXTURE"
    printf 'REPO_SESSION_PROMPT=%q\n' "$PROMPT_MD"
    printf 'REPO_SESSIONS=%q\n' "$1"
    printf 'REPOS_JSON=%q\n' "$2"
    echo 'fail_node_before_run() { echo "FAIL_NODE:$1"; exit 1; }'
    awk '/^# --- Step 3b:/{f=1} /^export HEARTBEAT_URL=/{f=0} f' "$ENTRYPOINT" \
      | sed -e "s#/workspace/repo#$3#g" -e "s#/tmp/repo-sessions#$4#g"
    echo 'echo "RS_MODE=$RS_MODE"'
    echo 'echo "CLAUDE_CWD=$CLAUDE_CWD"'
    echo 'echo "ADD_DIRS=${ADD_DIR_ARGS[*]:-none}"'
    echo 'echo "RS_DIR=${REPO_SESSIONS_DIR:-unset}"'
    echo "bash -c 'echo \"CHILD_RS_DIR=\${REPO_SESSIONS_DIR:-unset}\"'"
  } > "$harness"
  bash "$harness" 2>&1
}

WS="$TESTDIR/ws"
mkdir -p "$WS/alpha" "$WS/beta"
WS_ONE=$(jq -cn --arg p "$WS/alpha" '[{name: "alpha", local_path: $p}]')
WS_TWO=$(jq -cn --arg a "$WS/alpha" --arg b "$WS/beta" '[{name: "alpha", local_path: $a}, {name: "beta", local_path: $b}]')

OUT=$(run_step3b false "$WS_TWO" "$WS" "$TESTDIR/rs-off" || true)
grep -qx 'RS_MODE=off' <<< "$OUT" && grep -qx "CLAUDE_CWD=$WS" <<< "$OUT" \
  && grep -qx "ADD_DIRS=--add-dir $WS/alpha/ --add-dir $WS/beta/" <<< "$OUT" && grep -qx 'RS_DIR=unset' <<< "$OUT" \
  && [ ! -e "$TESTDIR/rs-off" ] \
  && ok "Step 3b, flag off: today's cwd and --add-dir per repo, no state dir" \
  || fail "Step 3b, flag off: today's cwd and --add-dir per repo, no state dir ($OUT)"

# No repo cloned: claude runs in the image's WORKDIR, so its transcripts are keyed there.
for flag in false true; do
  OUT=$(run_step3b "$flag" "" "$TESTDIR/no-clone" "$TESTDIR/rs-none" || true)
  grep -qx 'RS_MODE=off' <<< "$OUT" && grep -qx 'CLAUDE_CWD=/workspace' <<< "$OUT" \
    && grep -qx 'ADD_DIRS=none' <<< "$OUT" && grep -qx 'RS_DIR=unset' <<< "$OUT" \
    && ok "Step 3b, no repo, flag $flag: cwd /workspace, no --add-dir, no state dir" \
    || fail "Step 3b, no repo, flag $flag: cwd /workspace, no --add-dir, no state dir ($OUT)"
done

OUT=$(run_step3b true "$WS_ONE" "$WS" "$TESTDIR/rs-one" || true)
grep -qx 'RS_MODE=one' <<< "$OUT" && grep -qx "CLAUDE_CWD=$WS/alpha" <<< "$OUT" \
  && grep -qx 'ADD_DIRS=none' <<< "$OUT" && grep -qx 'RS_DIR=unset' <<< "$OUT" && [ ! -e "$TESTDIR/rs-one" ] \
  && ok "Step 3b, one repo: cwd is the repo root, no --add-dir, no state dir" \
  || fail "Step 3b, one repo: cwd is the repo root, no --add-dir, no state dir ($OUT)"

OUT=$(run_step3b true "$WS_TWO" "$WS" "$TESTDIR/rs-multi" || true)
grep -qx 'RS_MODE=multi' <<< "$OUT" && grep -qx "CLAUDE_CWD=$WS" <<< "$OUT" \
  && grep -qx "ADD_DIRS=--add-dir $WS/alpha/ --add-dir $WS/beta/" <<< "$OUT" \
  && ok "Step 3b, multi: cwd /workspace/repo, every repo still added" \
  || fail "Step 3b, multi: cwd /workspace/repo, every repo still added ($OUT)"
grep -qx "CHILD_RS_DIR=$TESTDIR/rs-multi" <<< "$OUT" \
  && ok "Step 3b, multi: REPO_SESSIONS_DIR exported to children" \
  || fail "Step 3b, multi: REPO_SESSIONS_DIR exported to children ($OUT)"
grep -qF '{{REPO}}' "$TESTDIR/rs-multi/repo-session-system-prompt.md" 2>/dev/null \
  && ok "Step 3b, multi: repo-session system prompt written" \
  || fail "Step 3b, multi: repo-session system prompt written"

: > "$TESTDIR/not-a-dir"
OUT=$(run_step3b true "$WS_TWO" "$WS" "$TESTDIR/not-a-dir/rs" || true)
grep -q '^FAIL_NODE:' <<< "$OUT" \
  && ok "Step 3b, multi: a state dir it cannot create fails the node through the callback" \
  || fail "Step 3b, multi: a state dir it cannot create fails the node through the callback ($OUT)"

# --- Test 9: the AI path writes mcp.json after MAX_TURNS gets its default ---
run_root_args() {
  # $1 = RS_MODE, $2 = state dir, $3 = MAX_TURNS as read from config.json
  local harness="$TESTDIR/root_args.sh"
  {
    echo 'set -euo pipefail'
    printf 'source %q\n' "$LIB"
    printf 'REPO_SESSION_SERVER=%q\n' "$SERVER"
    printf 'RS_MODE=%q\n' "$1"
    printf 'REPO_SESSIONS_DIR=%q\n' "$2"
    printf 'MAX_TURNS=%q\n' "$3"
    echo 'MAX_RETRIES=""; MODEL=""; EFFORT=""'
    echo 'unset MAX_MCP_OUTPUT_TOKENS'
    echo 'fail_node_before_run() { echo "FAIL_NODE:$1"; exit 1; }'
    awk '/^  # Defaults; config.json/{f=1} /^  # Pre-invocation diagnostic/{f=0} f' "$ENTRYPOINT"
    echo 'printf "ROOT_ARG:%s\n" ${RS_ROOT_ARGS[@]+"${RS_ROOT_ARGS[@]}"}'
    echo "bash -c 'echo \"MCP_TOKENS:\${MAX_MCP_OUTPUT_TOKENS:-unset}\"'"
  } > "$harness"
  bash "$harness" 2>&1
}

mkdir -p "$TESTDIR/ai-multi"
OUT=$(run_root_args multi "$TESTDIR/ai-multi" "" || true)
[ "$(jq -r '.mcpServers["repo-session"].args | index("--max-turns") as $i | .[$i + 1]' "$TESTDIR/ai-multi/mcp.json" 2>/dev/null)" = "100" ] \
  && ok "AI path, multi: mcp.json carries the defaulted max turns" \
  || fail "AI path, multi: mcp.json carries the defaulted max turns ($OUT)"
EXPECTED_ROOT_ARGS=$(printf 'ROOT_ARG:%s\n' --mcp-config "$TESTDIR/ai-multi/mcp.json" --settings "$EXPECTED_ROOT_SETTINGS")
[ "$(grep '^ROOT_ARG:' <<< "$OUT")" = "$EXPECTED_ROOT_ARGS" ] \
  && ok "AI path, multi: run_claude gets --mcp-config and the root's --settings" \
  || fail "AI path, multi: run_claude gets --mcp-config and the root's --settings ($OUT)"
# ask_repos returns every repo's answer in one result, which Claude Code cuts at 25,000 tokens by default.
grep -qx 'MCP_TOKENS:100000' <<< "$OUT" \
  && ok "AI path, multi: the root claude gets MAX_MCP_OUTPUT_TOKENS=100000" \
  || fail "AI path, multi: the root claude gets MAX_MCP_OUTPUT_TOKENS=100000 ($OUT)"

for mode in off one; do
  mkdir -p "$TESTDIR/ai-$mode"
  OUT=$(run_root_args "$mode" "$TESTDIR/ai-$mode" "" || true)
  [ "$(grep '^ROOT_ARG:' <<< "$OUT")" = "ROOT_ARG:" ] && [ ! -e "$TESTDIR/ai-$mode/mcp.json" ] \
    && grep -qx 'MCP_TOKENS:unset' <<< "$OUT" \
    && ok "AI path, $mode: no MCP server, no extra settings, no MCP output limit" \
    || fail "AI path, $mode: no MCP server, no extra settings, no MCP output limit ($OUT)"
done

OUT=$(run_root_args multi "$TESTDIR/not-a-dir/rs" "" || true)
grep -q '^FAIL_NODE:' <<< "$OUT" \
  && ok "AI path, multi: an mcp.json it cannot write fails the node through the callback" \
  || fail "AI path, multi: an mcp.json it cannot write fails the node through the callback ($OUT)"

# --- Test 10: the rest of the wiring ---
# run_claude, cut by marker and run with a claude on PATH that prints its own argv.
mkdir -p "$TESTDIR/argv-bin"
printf '#!/bin/bash\nprintf "ARG:%%s\\n" "$@" > "%s"\n' "$TESTDIR/claude-argv" > "$TESTDIR/argv-bin/claude"
chmod +x "$TESTDIR/argv-bin/claude"
{
  echo 'set -euo pipefail'
  printf 'export PATH=%q\n' "$TESTDIR/argv-bin:$PATH"
  printf 'AGENT_PROGRESS_FILE=%q\n' "$TESTDIR/claude-stream"
  echo 'stdbuf() { shift; "$@"; }'
  echo 'MAX_TURNS=7; MODEL=""; EFFORT=""'
  echo 'ADD_DIR_ARGS=(--add-dir /r/a/)'
  echo 'RS_ROOT_ARGS=(--mcp-config /s/mcp.json --settings "{\"permissions\":{}}")'
  awk '/^  # Log tool_use events to \/dev\/stderr/{f=1} /^  # Helper: extract fields/{f=0} f' "$ENTRYPOINT" \
    | sed "s#/tmp/claude_#$TESTDIR/claude_#g"
  echo 'run_claude "the prompt" "" "the system prompt" > /dev/null'
} > "$TESTDIR/run_claude.sh"
bash "$TESTDIR/run_claude.sh" 2>/dev/null || true
# || true: a run_claude that never reached claude must fail this test, not end the suite.
GOT_ARGV=$(grep -A1 -e '^ARG:--add-dir$' -e '^ARG:--mcp-config$' -e '^ARG:--settings$' -e '^ARG:--system-prompt$' \
  "$TESTDIR/claude-argv" 2>/dev/null | grep -v '^--$' | tr '\n' ' ' || true)
[ "$GOT_ARGV" = 'ARG:--add-dir ARG:/r/a/ ARG:--mcp-config ARG:/s/mcp.json ARG:--settings ARG:{"permissions":{}} ARG:--system-prompt ARG:the system prompt ' ] \
  && ok "run_claude passes the workspace roots and RS_ROOT_ARGS to claude, each argument whole" \
  || fail "run_claude passes the workspace roots and RS_ROOT_ARGS to claude, each argument whole (got: $GOT_ARGV)"

# The AI path's cd and PATH, cut by marker.
run_cwd_block() {
  # $1 = RS_MODE, $2 = CLAUDE_CWD
  {
    echo 'set -euo pipefail'
    echo 'unset BASH_DEFAULT_TIMEOUT_MS BASH_MAX_TIMEOUT_MS'
    printf 'RS_MODE=%q CLAUDE_CWD=%q\n' "$1" "$2"
    awk '/^  # CLAUDE_CWD \(Step 3b\)/{f=1} /^  # Refresh GitHub token/{f=0} f' "$ENTRYPOINT"
    echo 'echo "PWD:$(pwd -P)"'
    echo 'echo "PATH1:${PATH%%:*}"'
    echo "bash -c 'echo \"BASH_TIMEOUTS:\${BASH_DEFAULT_TIMEOUT_MS:-unset}/\${BASH_MAX_TIMEOUT_MS:-unset}\"'"
  } > "$TESTDIR/cwd_block.sh"
  (cd "$TESTDIR" && bash "$TESTDIR/cwd_block.sh" 2>&1)
}
CWD_DIR="$(cd "$TESTDIR" && pwd -P)/cwd-target"
mkdir -p "$CWD_DIR"
for mode in one multi; do
  OUT=$(run_cwd_block "$mode" "$CWD_DIR" || true)
  grep -qx "PWD:$CWD_DIR" <<< "$OUT" && grep -qx 'PATH1:/usr/local/lib/choruskube/heavy-shims' <<< "$OUT" \
    && ok "AI path, $mode: claude starts in CLAUDE_CWD with the heavy-tool shims first on PATH" \
    || fail "AI path, $mode: claude starts in CLAUDE_CWD with the heavy-tool shims first on PATH ($OUT)"
  # A Bash call that waits on the shim's lock past its timeout moves to the background, where
  # claude -p can kill it at the final answer; children must see the longer default.
  grep -qx 'BASH_TIMEOUTS:600000/600000' <<< "$OUT" \
    && ok "AI path, $mode: claude's Bash calls default to the 10-minute maximum" \
    || fail "AI path, $mode: claude's Bash calls default to the 10-minute maximum ($OUT)"
done
OUT=$(run_cwd_block off "$CWD_DIR" || true)
grep -qx "PWD:$CWD_DIR" <<< "$OUT" && ! grep -q 'heavy-shims' <<< "$OUT" && grep -qx 'BASH_TIMEOUTS:unset/unset' <<< "$OUT" \
  && ok "AI path, off: claude starts in CLAUDE_CWD without the shims or a changed Bash timeout" \
  || fail "AI path, off: claude starts in CLAUDE_CWD without the shims or a changed Bash timeout ($OUT)"
# The node fails when every stream is silent for its heartbeat timeout, and a foreground Bash
# call is silent: the longest call must end, or move to the background, before that.
DAG_EXECUTOR="$IMAGE_DIR/../../orchestrator/internal/workflow/dag_executor.go"
# || true: a moved source file must fail this test by name, not end the suite.
HEARTBEAT_MIN=$(sed -n 's/^[[:space:]]*heartbeatDuration := \([0-9]*\) \* time.Minute.*/\1/p' "$DAG_EXECUTOR" 2>/dev/null | head -1 || true)
BASH_MAX_MS=$(sed -n 's/.*export BASH_DEFAULT_TIMEOUT_MS=[0-9]* BASH_MAX_TIMEOUT_MS=\([0-9]*\).*/\1/p' "$ENTRYPOINT" | head -1 || true)
[ -n "$HEARTBEAT_MIN" ] && [ -n "$BASH_MAX_MS" ] && [ "$BASH_MAX_MS" -lt $(( HEARTBEAT_MIN * 60000 )) ] \
  && ok "the longest Bash call ($BASH_MAX_MS ms) ends inside the agent heartbeat timeout (${HEARTBEAT_MIN} min)" \
  || fail "the longest Bash call ends inside the agent heartbeat timeout (Bash '$BASH_MAX_MS' ms, heartbeat '$HEARTBEAT_MIN' min)"

grep -q '^source /usr/local/bin/repo-session-lib.sh$' "$ENTRYPOINT" \
  && ok "entrypoint sources repo-session-lib.sh" || fail "entrypoint sources repo-session-lib.sh"
DOCKERFILE="$IMAGE_DIR/Dockerfile"
grep -q '^COPY repo-session-lib.sh /usr/local/bin/repo-session-lib.sh$' "$DOCKERFILE" \
  && ok "repo-session-lib.sh is copied into the image" || fail "repo-session-lib.sh is copied into the image"
grep -q '^COPY repo-session/ /usr/local/lib/choruskube/repo-session/$' "$DOCKERFILE" \
  && ok "repo-session/ is copied into the image" || fail "repo-session/ is copied into the image"

# --- Lifecycle: stop_all and cost summary ---
LIFE="$TESTDIR/life"
mkdir -p "$LIFE"
# Leader ignores TERM (inherited across exec) and has a non-leader child, so only a
# group-wide KILL ends it. setsid is missing on macOS, so perl makes the group.
rm -f "$LIFE/child"
perl -e '$SIG{TERM}="IGNORE"; setpgrp(0,0); exec @ARGV' bash -c 'sleep 30 & echo $! > "$1"; wait' _ "$LIFE/child" &
SLEEP_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$LIFE/child" ] && break; sleep 0.2; done
CHILD_PID=$(cat "$LIFE/child")
printf '{"repos":{},"active":{"alpha":%s}}' "$SLEEP_PID" > "$LIFE/state.json"
repo_sessions_stop_all "$LIFE"
GONE=no
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14; do
  if ! kill -0 "$SLEEP_PID" 2>/dev/null && ! kill -0 "$CHILD_PID" 2>/dev/null; then GONE=yes; break; fi
  sleep 0.5
done
[ "$GONE" = yes ] && ok "stop_all kills a TERM-ignoring process group, child included" || { fail "stop_all kills a TERM-ignoring process group, child included"; kill -KILL "$SLEEP_PID" "$CHILD_PID" 2>/dev/null || true; }
wait "$SLEEP_PID" 2>/dev/null || true

# TERM alone must reach the whole group: with TERM-default members, a correct stop_all
# returns well before the 5 s KILL escalation, a leader-only signal waits it out.
rm -f "$LIFE/child"
perl -e 'setpgrp(0,0); exec @ARGV' bash -c 'sleep 30 & echo $! > "$1"; wait' _ "$LIFE/child" &
SLEEP_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$LIFE/child" ] && break; sleep 0.2; done
CHILD_PID=$(cat "$LIFE/child")
printf '{"repos":{},"active":{"alpha":%s}}' "$SLEEP_PID" > "$LIFE/state.json"
T0=$(date +%s)
repo_sessions_stop_all "$LIFE"
ELAPSED=$(( $(date +%s) - T0 ))
wait "$SLEEP_PID" 2>/dev/null || true
if [ "$ELAPSED" -le 3 ] && ! kill -0 "$CHILD_PID" 2>/dev/null; then
  ok "stop_all's TERM reaches the whole group before the KILL escalation"
else
  fail "stop_all's TERM reaches the whole group before the KILL escalation (took ${ELAPSED}s)"
  kill -KILL "$CHILD_PID" 2>/dev/null || true
fi

# pid 0 / 1 / non-numeric must not signal the caller's own group.
for BAD in 0 1 '"abc"' -5; do
  printf '{"active":{"x":%s}}' "$BAD" > "$LIFE/state.json"
  RC=$(perl -e 'setpgrp(0,0); exec @ARGV' bash -c 'trap "exit 99" TERM; source "$1"; repo_sessions_stop_all "$2"; echo $?' _ "$LIB" "$LIFE" 2>/dev/null | tail -1) || true
  [ "$RC" = 0 ] && ok "stop_all ignores active pid $BAD and returns 0" || fail "stop_all ignores active pid $BAD and returns 0 (got '$RC')"
done

# The caller's own group, listed as a session, is never signalled. The caller here leads its
# group, so its pid is that group's id.
OWN_GROUP='trap "exit 99" TERM; source "$1"; printf "{\"active\":{\"x\":%s}}" $$ > "$2/state.json"; repo_sessions_stop_all "$2"; echo $?'
RC=$(perl -e 'setpgrp(0,0); exec @ARGV' bash -c "$OWN_GROUP" _ "$LIB" "$LIFE" 2>/dev/null | tail -1) || true
[ "$RC" = 0 ] && ok "stop_all never signals the caller's own group" || fail "stop_all never signals the caller's own group (got '$RC')"
# The entrypoint sources the lib under pipefail. A long process table, met by a lookup that stops
# reading early, ends its writer with SIGPIPE and loses the group it found.
LONG_TABLE='set -o pipefail; trap "exit 99" TERM; source "$1"
_repo_sessions_proc_table() { echo "$$ 1 $$"; awk "BEGIN { for (i = 0; i < 200000; i++) print \"9 9 9\" }"; }
printf "{\"active\":{\"x\":%s}}" $$ > "$2/state.json"; repo_sessions_stop_all "$2"; echo $?'
RC=$(perl -e 'setpgrp(0,0); exec @ARGV' bash -c "$LONG_TABLE" _ "$LIB" "$LIFE" 2>/dev/null | tail -1) || true
[ "$RC" = 0 ] && ok "stop_all keeps the caller's group out under pipefail with a long process table" \
  || fail "stop_all keeps the caller's group out under pipefail with a long process table (got '$RC')"
# The image has no ps: the group must come from /proc there.
if [ -d /proc/self ]; then
  mkdir -p "$TESTDIR/nops"
  for t in jq awk sleep tr cat; do ln -sf "$(command -v "$t")" "$TESTDIR/nops/$t"; done
  # Resolved first: the PATH assignment below applies to the lookup of perl itself.
  PERL=$(command -v perl)
  BASH_BIN=$(command -v bash)
  RC=$(PATH="$TESTDIR/nops" "$PERL" -e 'setpgrp(0,0); exec @ARGV' "$BASH_BIN" -c "$OWN_GROUP" _ "$LIB" "$LIFE" 2>/dev/null | tail -1) || true
  [ "$RC" = 0 ] && ok "stop_all finds the caller's group in /proc without ps" \
    || fail "stop_all finds the caller's group in /proc without ps (got '$RC')"
else
  echo "SKIP: stop_all without ps (no /proc on this machine)"
fi

# A glob character in a listed pid is never expanded against the cwd's file names.
mkdir -p "$TESTDIR/globdir"
perl -e 'setpgrp(0,0); exec @ARGV' sleep 30 &
GLOB_PID=$!
: > "$TESTDIR/globdir/$GLOB_PID"
printf '{"active":{"x":"*"}}' > "$LIFE/state.json"
(cd "$TESTDIR/globdir" && repo_sessions_stop_all "$LIFE")
kill -0 "$GLOB_PID" 2>/dev/null && ok "stop_all treats a listed '*' as no pid" || fail "stop_all treats a listed '*' as no pid"
kill "$GLOB_PID" 2>/dev/null || true
wait "$GLOB_PID" 2>/dev/null || true

# The KILL escalation also reaches a job in a group of its own, as Claude Code runs Bash jobs.
rm -f "$LIFE/child"
perl -e '$SIG{TERM}="IGNORE"; setpgrp(0,0); exec @ARGV' bash -c \
  'perl -e "setpgrp(0,0); exec @ARGV" sleep 30 & echo $! > "$1"; wait' _ "$LIFE/child" &
LEADER_PID=$!
for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$LIFE/child" ] && break; sleep 0.2; done
JOB_PID=$(cat "$LIFE/child")
printf '{"repos":{},"active":{"alpha":%s}}' "$LEADER_PID" > "$LIFE/state.json"
repo_sessions_stop_all "$LIFE"
GONE=no
for _ in 1 2 3 4 5 6 7 8 9 10; do
  if ! kill -0 "$JOB_PID" 2>/dev/null; then GONE=yes; break; fi
  sleep 0.2
done
[ "$GONE" = yes ] && ok "stop_all's KILL reaches a job in its own process group" \
  || { fail "stop_all's KILL reaches a job in its own process group"; kill -KILL "$JOB_PID" 2>/dev/null || true; }
kill -KILL "$LEADER_PID" 2>/dev/null || true
wait "$LEADER_PID" 2>/dev/null || true

NOSTATE="$TESTDIR/nostate"; mkdir -p "$NOSTATE"
repo_sessions_stop_all "$NOSTATE" && ok "stop_all tolerates a missing state.json" || fail "stop_all tolerates a missing state.json"
printf 'not json' > "$NOSTATE/state.json"
repo_sessions_stop_all "$NOSTATE" && ok "stop_all tolerates a malformed state.json" || fail "stop_all tolerates a malformed state.json"
printf '{"active":{"alpha":999999}}' > "$NOSTATE/state.json"
repo_sessions_stop_all "$NOSTATE" && ok "stop_all tolerates a dead pid" || fail "stop_all tolerates a dead pid"

cat > "$LIFE/state.json" <<'JSON'
{"repos":{"alpha":{"sessionId":"s1","calls":[{"turns":3,"costUsd":0.50},{"turns":2,"costUsd":0.25}]},
          "beta":{"sessionId":"s2","calls":[{"turns":4,"costUsd":1.00}]}},"active":{}}
JSON
SUMMARY=$(repo_sessions_cost_summary "$LIFE" 0.40)
[ "$(printf '%s\n' "$SUMMARY" | sed -n 1p)" = 'Repo session alpha: calls=2 turns=5 cost=$0.75' ] \
  && ok "cost summary prints the alpha line" || fail "cost summary prints the alpha line ($SUMMARY)"
printf '%s\n' "$SUMMARY" | grep -qF 'Repo session beta: calls=1 turns=4 cost=$1.00' \
  && ok "cost summary prints the beta line" || fail "cost summary prints the beta line"
printf '%s\n' "$SUMMARY" | grep -qF 'Node cost in this pod (root + repo sessions): $2.15' \
  && ok "cost summary sums repos and root" || fail "cost summary sums repos and root ($SUMMARY)"
[ "$(repo_sessions_cost_summary "$NOSTATE/none" 0.4)" = 'Node cost in this pod (root + repo sessions): $0.40' ] \
  && ok "cost summary without state prints root cost only" || fail "cost summary without state prints root cost only"

# A repo whose calls are not a list, or not objects, adds nothing and drops no other repo.
cat > "$LIFE/state.json" <<'JSON'
{"repos":{"alpha":{"sessionId":"s1","calls":null},"beta":{"sessionId":"s2","calls":[{"turns":4,"costUsd":1.00},7]},
          "gamma":"odd","delta":{"calls":{"x":1}}},"active":{}}
JSON
SUMMARY=$(repo_sessions_cost_summary "$LIFE" 0.40)
printf '%s\n' "$SUMMARY" | grep -qxF 'Repo session alpha: calls=0 turns=0 cost=$0.00' \
  && printf '%s\n' "$SUMMARY" | grep -qxF 'Repo session beta: calls=1 turns=4 cost=$1.00' \
  && printf '%s\n' "$SUMMARY" | grep -qxF 'Node cost in this pod (root + repo sessions): $1.40' \
  && ok "cost summary survives odd call shapes" || fail "cost summary survives odd call shapes ($SUMMARY)"

# After a quota resume, state.json still holds the parked pods' calls; this pod counts its own.
cat > "$LIFE/state.json" <<'JSON'
{"repos":{"alpha":{"sessionId":"s1","calls":[{"turns":3,"costUsd":0.50,"startedAt":"2026-12-03T09:59:59.999Z"},
                                               {"turns":2,"costUsd":0.25,"startedAt":"2026-12-03T10:00:00.000Z"}]},
          "beta":{"sessionId":"s2","calls":[{"turns":4,"costUsd":1.00,"startedAt":"2026-12-03T08:00:00.000Z"}]}},"active":{}}
JSON
SUMMARY=$(repo_sessions_cost_summary "$LIFE" 0.40 2026-12-03T10:00:00.000Z)
printf '%s\n' "$SUMMARY" | grep -qxF 'Repo session alpha: calls=1 turns=2 cost=$0.25' \
  && printf '%s\n' "$SUMMARY" | grep -qxF 'Repo session beta: calls=0 turns=0 cost=$0.00' \
  && printf '%s\n' "$SUMMARY" | grep -qxF 'Node cost in this pod (root + repo sessions): $0.65' \
  && ok "cost summary counts only the calls this pod started" || fail "cost summary counts only the calls this pod started ($SUMMARY)"
# The entrypoint's own stamp line, run: it must have the runner's toISOString shape, and a
# call the runner starts after it must compare at or after it as a string.
STAMP_LINE=$(grep -m1 '^ *RS_POD_STARTED_AT=' "$ENTRYPOINT" || true)
STAMP=$(eval "${STAMP_LINE#"${STAMP_LINE%%[! ]*}"}"; printf '%s' "${RS_POD_STARTED_AT:-}")
LATER=$(node -e 'console.log(new Date().toISOString())')
if [[ $STAMP =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z$ ]] && [[ ! $LATER < $STAMP ]]; then
  ok "the pod's start stamp has the runner's timestamp form and sorts before its later calls"
else
  fail "the pod's start stamp has the runner's timestamp form and sorts before its later calls (stamp '$STAMP', later '$LATER')"
fi

# Entrypoint wiring
grep -q '^# --- Repo sessions: stop stragglers and report cost ---$' "$ENTRYPOINT" \
  && ok "entrypoint has the stop-and-report block" || fail "entrypoint has the stop-and-report block"

run_stop_block() {
  # $1 = RS_MODE, $2 = EXECUTOR_TYPE, $3 = SKIP_AGENT_INVOCATION
  local harness="$TESTDIR/stop_block.sh"
  {
    echo 'set -euo pipefail'
    printf 'RS_MODE=%q EXECUTOR_TYPE=%q SKIP_AGENT_INVOCATION=%q\n' "$1" "$2" "$3"
    printf 'REPO_SESSIONS_DIR=%q ROOT_COST_USD=0\n' "$TESTDIR/nostate/none"
    echo 'repo_sessions_stop_all() { echo STOP_ALL; }'
    echo 'repo_sessions_cost_summary() { echo COST_SUMMARY; }'
    awk '/^# --- Repo sessions: stop stragglers/{f=1} /^# --- Failure safety net/{f=0} f' "$ENTRYPOINT"
    echo 'echo STOP_BLOCK_DONE'
  } > "$harness"
  bash "$harness" 2>&1 | tr '\n' ' '
}
OUT=$(run_stop_block multi ai false || true)
[ "$OUT" = 'STOP_ALL COST_SUMMARY STOP_BLOCK_DONE ' ] \
  && ok "stop-and-report runs after a multi-repo AI node" \
  || fail "stop-and-report runs after a multi-repo AI node ($OUT)"
for c in "multi script false" "multi ai true" "off ai false" "one ai false"; do
  # shellcheck disable=SC2086
  OUT=$(run_stop_block $c || true)
  [ "$OUT" = 'STOP_BLOCK_DONE ' ] \
    && ok "stop-and-report stays silent: RS_MODE/executor/skipped = $c" \
    || fail "stop-and-report stays silent: RS_MODE/executor/skipped = $c ($OUT)"
done
# The progress tail, cut by marker: a line a repo session logs reaches the node's log, and the
# exit trap stops the tail.
TAIL_DIR="$TESTDIR/tail"
mkdir -p "$TAIL_DIR"
{
  echo 'set -euo pipefail'
  echo 'RS_MODE=multi'
  printf 'REPO_SESSIONS_DIR=%q\n' "$TAIL_DIR"
  echo 'HEARTBEAT_PID=""'
  awk '/^cleanup_heartbeat\(\) \{/{f=1} f{print} f && /^}/{exit}' "$ENTRYPOINT"
  awk '/^  # Repo-session progress lines reach the node log/{f=1} /^  # Attempt 1:/{f=0} f' "$ENTRYPOINT"
  echo 'sleep 0.5'
  echo 'echo "[alpha]   → Bash npm test" >> "$REPO_SESSIONS_DIR/progress.log"'
  echo 'sleep 1'
  echo 'echo "TAIL_PID:$RS_TAIL_PID"'
  echo 'cleanup_heartbeat'
} > "$TESTDIR/tail.sh"
# To a file, not a pipe: a tail the trap missed would hold a pipe open and hang this suite.
perl -e 'alarm 10; exec @ARGV' bash "$TESTDIR/tail.sh" > "$TESTDIR/tail.out" 2>&1 || true
TAIL_OUT=$(cat "$TESTDIR/tail.out")
TAIL_PID=$(sed -n 's/^TAIL_PID://p' <<< "$TAIL_OUT")
sleep 0.3
if grep -qxF '[alpha]   → Bash npm test' <<< "$TAIL_OUT" && [ -n "$TAIL_PID" ] && ! kill -0 "$TAIL_PID" 2>/dev/null; then
  ok "the progress tail carries repo-session lines to the log, and the exit trap stops it"
else
  fail "the progress tail carries repo-session lines to the log, and the exit trap stops it ($TAIL_OUT)"
  [ -z "$TAIL_PID" ] || kill "$TAIL_PID" 2>/dev/null || true
fi

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
