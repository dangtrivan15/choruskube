#!/bin/bash
# Tests for repo-session-lib.sh, and the driver blocks that hand repo_sessions to the runtime.
set -euo pipefail
# Inside a warm pod this names the pod's own config, which every fixture here replaces.
unset CHORUSKUBE_CONFIG

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

IMAGE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="$IMAGE_DIR/repo-session-lib.sh"
ENTRYPOINT="$IMAGE_DIR/../agent-base/entrypoint.sh"
ADAPTER="$IMAGE_DIR/agent-runtime-claude-code"
PROMPT_MD="$IMAGE_DIR/repo-session/prompt.md"
SERVER="$IMAGE_DIR/repo-session/server.mjs"

# bash 3.2 exits 0 when `source` fails under an EXIT trap, so check the file first.
if [ ! -f "$LIB" ]; then
  echo "FAIL: repo-session-lib.sh exists"
  exit 1
fi
# shellcheck source=/dev/null
source "$LIB"
# shellcheck source=lib/proc-wait.sh
source "$IMAGE_DIR/test/lib/proc-wait.sh"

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
EXPECTED_ROOT_SETTINGS='{"permissions":{"deny":["Edit(//workspace/repo/**)","Write(//workspace/repo/**)","NotebookEdit(//workspace/repo/**)","Edit(//workspace/worktrees/**)","Write(//workspace/worktrees/**)","NotebookEdit(//workspace/worktrees/**)","Bash(claude:*)"]}}'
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
grep -qF 'pass the worktree' <<< "$SECTION_ONE" && grep -qF 'isolation: "worktree"' <<< "$SECTION_ONE" \
  && ok "section one: subagents get the Task worktree as cwd, not isolation" || fail "section one: worktree hint"
! grep -q 'ask_repos' <<< "$SECTION_ONE" && ok "section: one has no ask_repos" || fail "section: one has no ask_repos"

SECTION_MULTI=$(repo_sessions_system_prompt_section multi "$TWO")
grep -q '^## Repository workspace$' <<< "$SECTION_MULTI" && ok "section: multi has the heading" || fail "section: multi has the heading"
grep -qF '/workspace/repo/alpha' <<< "$SECTION_MULTI" && grep -qF '/workspace/repo/beta' <<< "$SECTION_MULTI" \
  && ok "section: multi lists every repo path" || fail "section: multi lists every repo path"
grep -qF 'under /workspace/repo and /workspace/worktrees' <<< "$SECTION_MULTI" \
  && ok "section multi: edits are blocked in the worktrees too" || fail "section multi: worktrees blocked"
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
grep -qF '`fast`' <<< "$SECTION_MULTI" && grep -qF '`deep`' <<< "$SECTION_MULTI" \
  && ok "root prompt names the deep and fast tiers" || fail "root prompt names the deep and fast tiers"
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
# A warm pod's later node: the base's config path becomes the one this node runs on.
SAVED_BASE="$REPO_SESSION_BASE_PROMPT"
REPO_SESSION_BASE_PROMPT="$TESTDIR/warm-base.md"
printf 'Read /workspace/config.json, then /workspace/config.json.\n' > "$REPO_SESSION_BASE_PROMPT"
CHORUSKUBE_CONFIG=/tmp/node/config.json repo_sessions_write_system_prompt "$SD"
[ "$(head -1 "$SP")" = "Read /tmp/node/config.json, then /tmp/node/config.json." ] \
  && ok "system prompt names the config CHORUSKUBE_CONFIG names" || fail "system prompt names CHORUSKUBE_CONFIG ($(head -1 "$SP"))"
repo_sessions_write_system_prompt "$SD"
[ "$(head -1 "$SP")" = "Read /workspace/config.json, then /workspace/config.json." ] \
  && ok "without CHORUSKUBE_CONFIG the base's config path is kept" || fail "base config path kept ($(head -1 "$SP"))"
REPO_SESSION_BASE_PROMPT="$SAVED_BASE"

# --- Test 6: mcp.json ---
# The adapter exports it from the Worker's base URL before writing mcp.json.
ANTHROPIC_BASE_URL=http://w/api/v1/model/anthropic/r/e
repo_sessions_write_mcp_config "$SD" 150 opus high opus sonnet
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
    "--model", "opus", "--effort", "high", "--deep-model", "opus", "--fast-model", "sonnet", "--system-prompt-file", ($d + "/repo-session-system-prompt.md"),
    "--anthropic-base-url", "http://w/api/v1/model/anthropic/r/e"]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$MCP")" = "$EXPECTED_ARGS" ] \
  && ok "mcp.json: server args with model and effort" \
  || fail "mcp.json: server args with model and effort ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

repo_sessions_write_mcp_config "$SD" 100 "" "" opus sonnet
EXPECTED_ARGS=$(jq -cn --arg s "$SERVER" --arg d "$SD" \
  '[$s, "--config", "/workspace/config.json", "--state-dir", $d, "--max-turns", "100",
    "--deep-model", "opus", "--fast-model", "sonnet", "--system-prompt-file", ($d + "/repo-session-system-prompt.md"),
    "--anthropic-base-url", "http://w/api/v1/model/anthropic/r/e"]')
[ "$(jq -c '.mcpServers["repo-session"].args' "$MCP")" = "$EXPECTED_ARGS" ] \
  && ok "mcp.json: no --model/--effort when unset" \
  || fail "mcp.json: no --model/--effort when unset ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

# No base URL is still written, empty, so the server refuses to start rather than run without the route.
ANTHROPIC_BASE_URL="" repo_sessions_write_mcp_config "$SD" 100 "" "" opus sonnet
[ "$(jq -c '.mcpServers["repo-session"].args[-2:]' "$MCP")" = '["--anthropic-base-url",""]' ] \
  && ok "mcp.json: --anthropic-base-url is written even when ANTHROPIC_BASE_URL is empty" \
  || fail "mcp.json: --anthropic-base-url is written even when ANTHROPIC_BASE_URL is empty ($(jq -c '.mcpServers["repo-session"].args' "$MCP"))"

# The generated command line must be one the real server accepts.
SERVER_CONFIG="$TESTDIR/server-config.json"
jq -n --argjson r "$TWO" '{repos: $r}' > "$SERVER_CONFIG"
REPO_SESSION_CONFIG="$SERVER_CONFIG"
repo_sessions_write_mcp_config "$SD" 100 "" "" opus sonnet
MCP_ARGS=()
while IFS= read -r a; do MCP_ARGS+=("$a"); done < <(jq -r '.mcpServers["repo-session"].args[]' "$MCP")
set +e
SERVER_OUT=$(printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' \
  | JOB_SECRET=js perl -e 'alarm 20; exec @ARGV' "$(jq -r '.mcpServers["repo-session"].command' "$MCP")" "${MCP_ARGS[@]}" 2>&1)
SERVER_RC=$?
set -e
[ "$SERVER_RC" -eq 0 ] && grep -q '"name":"ask_repos"' <<< "$SERVER_OUT" \
  && ok "mcp.json's command line starts the real server and lists ask_repos" \
  || fail "mcp.json's command line starts the real server and lists ask_repos (rc=$SERVER_RC: $SERVER_OUT)"
REPO_SESSION_CONFIG=/workspace/config.json
unset ANTHROPIC_BASE_URL

# --- Test 7: the workspace section follows Step 3's clones; repo sessions put the runtime's there ---
# Step 3, cut at its first unindented fi, then the workspace-section block, with the section the
# runtime's prepare printed stubbed. The adapter suite pins what prepare prints.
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
RT_SECTION_STUB=$(printf '## Repository workspace\nTHE RUNTIME SECTION\n')

run_step3() {
  # $1 = REPO_SESSIONS value, $2 = case dir, $3 = EXECUTOR_TYPE, $4 = "norepos" for a run with
  # no repos. Writes the composed SYSTEM_PROMPT to $2/prompt.
  local case_dir="$2"
  mkdir -p "$case_dir"
  if [ "${4:-}" = norepos ]; then
    echo '{}' > "$case_dir/config.json"
  else
    jq -n --arg ua "file://$TESTDIR/origins/alpha.git" --arg pa "$case_dir/repo/alpha" \
      --arg ub "file://$TESTDIR/origins/beta.git" --arg pb "$case_dir/repo/beta" \
      '{repos: [{name: "alpha", url: $ua, local_path: $pa}, {name: "beta", url: $ub, local_path: $pb}]}' \
      > "$case_dir/config.json"
  fi
  {
    echo 'set -euo pipefail'
    echo 'SYSTEM_PROMPT="BASE"'
    echo 'REPO_URL=""'
    echo 'WORKING_BRANCH=""'
    printf 'REPO_SESSIONS=%q\n' "$1"
    printf 'EXECUTOR_TYPE=%q\n' "$3"
    printf 'RUNTIME_PROMPT_SECTION=%q\n' "$RT_SECTION_STUB"
    echo 'rebase_onto_default() { :; }'
    echo 'finish_repo_bases() { :; }'
    printf 'CONFIG_FILE=%q\n' "$case_dir/config.json"
    awk '/^# --- Step 3:/{f=1} f{print} f && /^fi$/{exit}' "$ENTRYPOINT"
    awk '/^# --- Workspace section of the system prompt ---/{f=1} /^# Narrate the Task identity/{f=0} f' "$ENTRYPOINT"
    printf 'printf "%%s" "$SYSTEM_PROMPT" > %q\n' "$case_dir/prompt"
  } > "$case_dir/step3.sh"
  bash "$case_dir/step3.sh" > "$case_dir/out" 2>&1
}

if run_step3 false "$TESTDIR/s3-off" ai; then
  ok "Step 3, flag off: exits 0"
else
  fail "Step 3, flag off: exits 0 ($(cat "$TESTDIR/s3-off/out"))"
fi
P_OFF=$(cat "$TESTDIR/s3-off/prompt" 2>/dev/null || true)
grep -q '^## Multi-Repository Workspace$' <<< "$P_OFF" && ! grep -q '^## Repository workspace$' <<< "$P_OFF" \
  && grep -qF "$TESTDIR/s3-off/repo/beta" <<< "$P_OFF" \
  && ok "Step 3, flag off: today's Multi-Repository Workspace section only, naming the clones" \
  || fail "Step 3, flag off: today's Multi-Repository Workspace section only, naming the clones ($P_OFF)"
[ -f "$TESTDIR/s3-off/repo/alpha/README" ] && [ -f "$TESTDIR/s3-off/repo/beta/README" ] \
  && ok "Step 3, flag off: both repos cloned" || fail "Step 3, flag off: both repos cloned"

if run_step3 true "$TESTDIR/s3-on" ai; then
  ok "Step 3, flag on: exits 0"
else
  fail "Step 3, flag on: exits 0 ($(cat "$TESTDIR/s3-on/out"))"
fi
# Byte for byte: the base, one blank line, the runtime's section, nothing after it.
[ "$(cat "$TESTDIR/s3-on/prompt" 2>/dev/null; printf x)" = "$(printf 'BASE\n\n%sx' "$RT_SECTION_STUB")" ] \
  && ok "Step 3, flag on: the runtime's section replaces it, after one blank line" \
  || fail "Step 3, flag on: the runtime's section replaces it, after one blank line ($(cat "$TESTDIR/s3-on/prompt" 2>/dev/null))"
[ -f "$TESTDIR/s3-on/repo/alpha/README" ] && [ -f "$TESTDIR/s3-on/repo/beta/README" ] \
  && ok "Step 3, flag on: both repos cloned" || fail "Step 3, flag on: both repos cloned"

# A script node never prepares a runtime, so it has no runtime section to show.
run_step3 true "$TESTDIR/s3-script" script || true
P_SCRIPT=$(cat "$TESTDIR/s3-script/prompt" 2>/dev/null || true)
grep -q '^## Multi-Repository Workspace$' <<< "$P_SCRIPT" && ! grep -qF 'THE RUNTIME SECTION' <<< "$P_SCRIPT" \
  && ok "Step 3, flag on, script node: the Multi-Repository Workspace section" \
  || fail "Step 3, flag on, script node: the Multi-Repository Workspace section ($P_SCRIPT)"
run_step3 true "$TESTDIR/s3-norepos" ai norepos || true
[ "$(cat "$TESTDIR/s3-norepos/prompt" 2>/dev/null)" = BASE ] \
  && ok "Step 3, no repos: no workspace section at all" \
  || fail "Step 3, no repos: no workspace section at all ($(cat "$TESTDIR/s3-norepos/prompt" 2>/dev/null))"

# --- Test 8: Step 3b hands the runtime its workdir, every clone, and the progress file ---
# Step 3b cut by marker, with runtime_prepare stubbed to report what it was handed. The
# adapter suite's mode/cwd/--add-dir matrix pins what the runtime makes of them.
run_step3b() {
  # $1 = REPOS_JSON, $2 = dir standing in for /workspace/repo, $3 = dir standing in for /tmp,
  # $4 = EXECUTOR_TYPE
  local harness="$TESTDIR/step3b.sh"
  {
    echo 'set -euo pipefail'
    printf 'REPOS_JSON=%q\n' "$1"
    printf 'EXECUTOR_TYPE=%q\n' "$4"
    echo 'RUNTIME=fake'
    echo 'fail_node_before_run() { echo "FAIL_NODE:$1"; exit 1; }'
    echo 'runtime_prepare() { echo "PREPARED:$AGENT_WORKDIR|${AGENT_EXTRA_DIRS[*]:-none}|$AGENT_PROGRESS_FILE"; }'
    # Only the driver's own /tmp/agent-* paths move: a temp dir may itself sit under /tmp/.
    grep '^AGENT_RUNTIME_DIR=' "$ENTRYPOINT" | sed "s#/tmp/agent-#$3/agent-#g"
    awk '/^agent_runtime_dir_init\(\) \{/{f=1} f{print} f && /^}/{exit}' "$ENTRYPOINT"
    awk '/^# --- Step 3b:/{f=1} /^# --- Workspace section of the system prompt ---/{f=0} f' "$ENTRYPOINT" \
      | sed -e "s#/tmp/agent-#$3/agent-#g" -e "s#/workspace/repo#$2#g"
    echo 'echo "WORKDIR=$AGENT_WORKDIR"'
    echo 'echo "EXTRA=${AGENT_EXTRA_DIRS[*]:-none}"'
    echo "bash -c 'echo \"CHILD_PROGRESS=\${AGENT_PROGRESS_FILE:-unset}\"'"
  } > "$harness"
  bash "$harness" 2>&1
}

WS="$TESTDIR/ws"
mkdir -p "$WS/alpha" "$WS/beta"
WS_TWO=$(jq -cn --arg a "$WS/alpha" --arg b "$WS/beta" '[{name: "alpha", local_path: $a}, {name: "beta", local_path: $b}]')

T3B="$TESTDIR/tmp-multi"; mkdir -p "$T3B"
OUT=$(run_step3b "$WS_TWO" "$WS" "$T3B" ai || true)
grep -qx "WORKDIR=$WS" <<< "$OUT" && grep -qx "EXTRA=$WS/alpha/ $WS/beta/" <<< "$OUT" \
  && ok "Step 3b, repos: the workdir is the repo root, and every clone is an extra dir with its trailing slash" \
  || fail "Step 3b, repos: the workdir is the repo root, and every clone is an extra dir with its trailing slash ($OUT)"
grep -qx "PREPARED:$WS|$WS/alpha/ $WS/beta/|$T3B/agent-progress/progress.jsonl" <<< "$OUT" \
  && ok "Step 3b: an AI node's runtime is prepared with them" \
  || fail "Step 3b: an AI node's runtime is prepared with them ($OUT)"
grep -qx "CHILD_PROGRESS=$T3B/agent-progress/progress.jsonl" <<< "$OUT" && [ -d "$T3B/agent-progress" ] \
  && ok "Step 3b: the progress file is exported to children and its dir created" \
  || fail "Step 3b: the progress file is exported to children and its dir created ($OUT)"
[ -d "$T3B/agent-runtime" ] && [ "$(stat -c %a "$T3B/agent-runtime" 2>/dev/null || stat -f %Lp "$T3B/agent-runtime")" = 700 ] \
  && ok "Step 3b: the runtime dir is created private" || fail "Step 3b: the runtime dir is created private"

# No repo cloned: the runtime runs in the image's WORKDIR, so a parked session is keyed there.
OUT=$(run_step3b "" "$TESTDIR/no-clone" "$T3B" ai || true)
grep -qx 'WORKDIR=/workspace' <<< "$OUT" && grep -qx 'EXTRA=none' <<< "$OUT" \
  && ok "Step 3b, no repo: workdir /workspace, no extra dir" \
  || fail "Step 3b, no repo: workdir /workspace, no extra dir ($OUT)"

# The legacy single clone is /workspace/repo itself, with no trailing slash.
mkdir -p "$TESTDIR/single-clone"
OUT=$(run_step3b "" "$TESTDIR/single-clone" "$T3B" ai || true)
grep -qx "WORKDIR=$TESTDIR/single-clone" <<< "$OUT" && grep -qx "EXTRA=$TESTDIR/single-clone" <<< "$OUT" \
  && ok "Step 3b, single repo: the clone is the workdir and its one extra dir" \
  || fail "Step 3b, single repo: the clone is the workdir and its one extra dir ($OUT)"

OUT=$(run_step3b "$WS_TWO" "$WS" "$T3B" script || true)
! grep -q '^PREPARED:' <<< "$OUT" && grep -qx "WORKDIR=$WS" <<< "$OUT" \
  && ok "Step 3b, script node: no runtime is prepared" || fail "Step 3b, script node: no runtime is prepared ($OUT)"

: > "$TESTDIR/not-a-dir"
OUT=$(run_step3b "$WS_TWO" "$WS" "$TESTDIR/not-a-dir" ai || true)
grep -q '^FAIL_NODE:agent runtime fake could not prepare this node: ' <<< "$OUT" && ! grep -q '^PREPARED:' <<< "$OUT" \
  && ok "Step 3b: a runtime dir it cannot create fails the node through the callback" \
  || fail "Step 3b: a runtime dir it cannot create fails the node through the callback ($OUT)"

# --- Test 10: the rest of the wiring ---
# The node fails when every stream is silent for its heartbeat timeout, and a foreground Bash
# call is silent: the longest call must end, or move to the background, before that.
DAG_EXECUTOR="$IMAGE_DIR/../../orchestrator/internal/workflow/dag_executor.go"
# || true: a moved source file must fail this test by name, not end the suite.
HEARTBEAT_MIN=$(sed -n 's/^[[:space:]]*heartbeatDuration := \([0-9]*\) \* time.Minute.*/\1/p' "$DAG_EXECUTOR" 2>/dev/null | head -1 || true)
BASH_MAX_MS=$(sed -n 's/.*export BASH_DEFAULT_TIMEOUT_MS=[0-9]* BASH_MAX_TIMEOUT_MS=\([0-9]*\).*/\1/p' "$ADAPTER" | head -1 || true)
[ -n "$HEARTBEAT_MIN" ] && [ -n "$BASH_MAX_MS" ] && [ "$BASH_MAX_MS" -lt $(( HEARTBEAT_MIN * 60000 )) ] \
  && ok "the longest Bash call ($BASH_MAX_MS ms) ends inside the agent heartbeat timeout (${HEARTBEAT_MIN} min)" \
  || fail "the longest Bash call ends inside the agent heartbeat timeout (Bash '$BASH_MAX_MS' ms, heartbeat '$HEARTBEAT_MIN' min)"

grep -q '^source "\$RT_DIR/repo-session-lib.sh"$' "$ADAPTER" \
  && ok "the adapter sources repo-session-lib.sh" || fail "the adapter sources repo-session-lib.sh"
DOCKERFILE="$IMAGE_DIR/Dockerfile"
grep -q '^COPY --chmod=0755 repo-session-lib.sh /usr/local/bin/repo-session-lib.sh$' "$DOCKERFILE" \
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
wait_until filled "$LIFE/child" || true
CHILD_PID=$(cat "$LIFE/child")
printf '{"repos":{},"active":{"alpha":%s}}' "$SLEEP_PID" > "$LIFE/state.json"
repo_sessions_stop_all "$LIFE"
wait_until all_dead "$SLEEP_PID" "$CHILD_PID" && ok "stop_all kills a TERM-ignoring process group, child included" || { fail "stop_all kills a TERM-ignoring process group, child included"; kill -KILL "$SLEEP_PID" "$CHILD_PID" 2>/dev/null || true; }
wait "$SLEEP_PID" 2>/dev/null || true

# TERM alone must reach the whole group, not only its leader. A member that records the TERM it got
# says so however slowly the machine runs; one a leader-only signal missed dies at the KILL escalation.
rm -f "$LIFE/child" "$LIFE/termed" "$LIFE/termed.ready"
cat > "$LIFE/member.sh" <<'MEMBER'
trap 'echo TERM > "$1"; exit 0' TERM
echo ready > "$1.ready"
sleep 30 &
wait
MEMBER
perl -e 'setpgrp(0,0); exec @ARGV' bash -c 'bash "$2" "$3" & echo $! > "$1"; wait' _ "$LIFE/child" "$LIFE/member.sh" "$LIFE/termed" &
SLEEP_PID=$!
wait_until filled "$LIFE/child" || true
CHILD_PID=$(cat "$LIFE/child")
wait_until filled "$LIFE/termed.ready" || true
printf '{"repos":{},"active":{"alpha":%s}}' "$SLEEP_PID" > "$LIFE/state.json"
repo_sessions_stop_all "$LIFE"
wait "$SLEEP_PID" 2>/dev/null || true
if wait_until all_dead "$CHILD_PID" && [ "$(cat "$LIFE/termed" 2> /dev/null)" = TERM ]; then
  ok "stop_all's TERM reaches every member of the group, not only its leader"
else
  fail "stop_all's TERM reaches every member of the group, not only its leader"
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
wait_until filled "$LIFE/child" || true
JOB_PID=$(cat "$LIFE/child")
printf '{"repos":{},"active":{"alpha":%s}}' "$LEADER_PID" > "$LIFE/state.json"
repo_sessions_stop_all "$LIFE"
wait_until all_dead "$JOB_PID" && ok "stop_all's KILL reaches a job in its own process group" \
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
# The adapter's own stamp, run: it must have the runner's toISOString shape, and a call the
# runner starts after it must compare at or after it as a string.
STAMP_DIR="$TESTDIR/stamp"
mkdir -p "$STAMP_DIR/progress"
jq -n --arg d "$STAMP_DIR" '{prompt: null, system_prompt_file: null, tier: null, effort: null, max_turns: 1,
  workdir: "/workspace", extra_dirs: [], repos: null, resume_session: null, repo_sessions: false,
  result_file: ($d + "/result.json"), progress_file: ($d + "/progress/progress.jsonl")}' > "$STAMP_DIR/request.json"
env -i PATH="$PATH" HOME="$STAMP_DIR" CHORUSKUBE_MODEL_BASE_URL=http://w/n JOB_SECRET=tok CLAUDE_RT_STATE="$STAMP_DIR/st" \
  bash "$ADAPTER" prepare --request "$STAMP_DIR/request.json" >/dev/null 2>&1 || true
STAMP=$(cat "$STAMP_DIR/st/pod_started_at" 2>/dev/null || true)
LATER=$(node -e 'console.log(new Date().toISOString())')
if [[ $STAMP =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.000Z$ ]] && [[ ! $LATER < $STAMP ]]; then
  ok "the pod's start stamp has the runner's timestamp form and sorts before its later calls"
else
  fail "the pod's start stamp has the runner's timestamp form and sorts before its later calls (stamp '$STAMP', later '$LATER')"
fi

# --- Summary ---
echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
