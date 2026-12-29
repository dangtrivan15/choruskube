#!/bin/bash
# Tests for the `reset` verb of both runtime adapters: nothing the agent remembered survives it.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

CC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CLAUDE="$CC_DIR/agent-runtime-claude-code"
MOCK="$CC_DIR/agent-runtime-mock"

for a in "$CLAUDE" "$MOCK"; do
  bash "$a" describe | jq -e '.capabilities | index("reset")' >/dev/null \
    && ok "$(basename "$a") declares reset" || fail "$(basename "$a") declares reset"
done

# --- claude-code ---
HM="$TESTDIR/home"
ST="$TESTDIR/state"
PROG="$TESTDIR/progress"
mkdir -p "$HM/.claude/projects/-a-b" "$HM/.claude/projects/-c" "$HM/.claude/skills/s1" "$ST" "$PROG/repo-sessions"
echo '{"theme":"x"}' > "$HM/.claude/settings.json"
echo skill > "$HM/.claude/skills/s1/SKILL.md"
echo '{}' > "$HM/.claude/.credentials.json"
echo rules > "$HM/.claude/CLAUDE.md"
echo '{}' > "$HM/.claude/settings.local.json"
for d in todos plans file-history shell-snapshots session-env; do
  mkdir -p "$HM/.claude/$d/sub"
  echo m > "$HM/.claude/$d/sub/x"
  echo m > "$HM/.claude/$d/y"
done
echo h > "$HM/.claude/history.jsonl"
echo t > "$HM/.claude/projects/-a-b/sid.jsonl"
echo t > "$HM/.claude/projects/-c/other.jsonl"
echo t > "$HM/.claude/projects/loose.jsonl"
echo 1 > "$ST/runs"
echo 3 > "$ST/root_cost"
echo '{}' > "$PROG/repo-sessions/state.json"
echo '{}' > "$PROG/repo-sessions/mcp.json"
jq -n --arg p "$PROG/progress.jsonl" '{max_turns: 5, progress_file: $p, repo_sessions: true,
  repos: [{name: "r", local_path: "/workspace/repo/r"}]}' > "$ST/node-request.json"

sleep 300 & PULSE_PID=$!; disown; echo "$PULSE_PID" > "$ST/pulse.pid"
run_claude_reset() { HOME="$HM" CLAUDE_RT_STATE="$ST" bash "$CLAUDE" reset; }
RC=0; OUT=$(run_claude_reset 2>&1) || RC=$?
[ "$RC" = 0 ] && ok "claude reset exits 0" || fail "claude reset exits 0 ($RC)"
for _ in $(seq 50); do kill -0 "$PULSE_PID" 2>/dev/null || break; sleep 0.1; done
kill -0 "$PULSE_PID" 2>/dev/null && { kill "$PULSE_PID" 2>/dev/null || true; fail "claude reset stops a running pulse"; } || ok "claude reset stops a running pulse"
[ -z "$(ls -A "$HM/.claude/projects")" ] && ok "claude transcripts are gone" || fail "claude transcripts are gone"
[ -d "$HM/.claude/projects" ] && ok "claude projects dir stays" || fail "claude projects dir stays"
[ ! -e "$ST" ] && ok "claude adapter state is gone" || fail "claude adapter state is gone"
[ ! -e "$PROG/repo-sessions" ] && ok "claude repo-session state is gone" || fail "claude repo-session state is gone"
for d in todos plans file-history shell-snapshots session-env; do
  [ -d "$HM/.claude/$d" ] && [ -z "$(ls -A "$HM/.claude/$d")" ] && ok "claude $d emptied" || fail "claude $d emptied"
done
[ ! -e "$HM/.claude/history.jsonl" ] && ok "claude history is gone" || fail "claude history is gone"
[ -f "$HM/.claude/CLAUDE.md" ] && [ -f "$HM/.claude/settings.local.json" ] \
  && ok "claude CLAUDE.md and local settings stay" || fail "claude CLAUDE.md and local settings stay"
[ -f "$HM/.claude/settings.json" ] && [ -f "$HM/.claude/skills/s1/SKILL.md" ] && [ -f "$HM/.claude/.credentials.json" ] \
  && ok "claude settings and skills stay" || fail "claude settings and skills stay"
[ -z "$OUT" ] && ok "claude reset prints nothing" || fail "claude reset prints nothing"
RC=0; run_claude_reset >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "claude reset is idempotent" || fail "claude reset is idempotent ($RC)"
RC=0; HOME="$TESTDIR/empty-home" CLAUDE_RT_STATE="$TESTDIR/none" bash "$CLAUDE" reset >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "claude reset with nothing to clear exits 0" || fail "claude reset with nothing to clear ($RC)"
RC=0; bash "$CLAUDE" reset relative/path >/dev/null 2>&1 || RC=$?
[ "$RC" = 64 ] && ok "claude reset with a relative clone path exits 64" || fail "claude reset with a relative clone path ($RC)"

# Clone-local Claude config is a node's, wherever in a clone it sits; .git and link targets are not.
CL="$TESTDIR/clone"
OUTSIDE="$TESTDIR/outside-claude"
mkdir -p "$CL/.claude" "$CL/sub/.claude/agents" "$CL/.git/.claude" "$CL/src" "$OUTSIDE" "$CL/linked"
echo '{"hooks":{}}' > "$CL/.claude/settings.local.json"
echo agent > "$CL/sub/.claude/agents/a.md"
echo rules > "$CL/CLAUDE.md"
echo local > "$CL/sub/CLAUDE.local.md"
echo rules > "$CL/sub/AGENTS.md"
echo '{"mcpServers":{}}' > "$CL/.mcp.json"
echo rules > "$CL/.git/CLAUDE.md"
echo git > "$CL/.git/.claude/x"
echo code > "$CL/src/main.go"
echo '# not config' > "$CL/README.md"
echo keep > "$OUTSIDE/settings.json"
ln -s "$OUTSIDE" "$CL/linked/.claude"
CL2="$TESTDIR/clone2"
mkdir -p "$CL2"
echo rules > "$CL2/CLAUDE.md"
RC=0; HOME="$TESTDIR/h3" CLAUDE_RT_STATE="$TESTDIR/st3" bash "$CLAUDE" reset "$CL/" "$CL2" "$TESTDIR/no-such-clone" >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "claude reset with clone paths exits 0" || fail "claude reset with clone paths ($RC)"
LEFT=""
for f in .claude sub/.claude CLAUDE.md sub/CLAUDE.local.md sub/AGENTS.md .mcp.json linked/.claude; do
  { [ -e "$CL/$f" ] || [ -L "$CL/$f" ]; } && LEFT="$LEFT $f"
done
[ -e "$CL2/CLAUDE.md" ] && LEFT="$LEFT clone2/CLAUDE.md"
[ -z "$LEFT" ] && ok "every .claude dir, CLAUDE.md, CLAUDE.local.md, AGENTS.md and .mcp.json in each clone is gone" \
  || fail "clone-local Claude config left:$LEFT"
[ -f "$CL/src/main.go" ] && [ -f "$CL/README.md" ] && ok "the clone's other files stay" || fail "the clone's other files stay"
[ -f "$CL/.git/CLAUDE.md" ] && [ -f "$CL/.git/.claude/x" ] && ok "nothing under .git is touched" || fail "nothing under .git is touched"
[ -f "$OUTSIDE/settings.json" ] && ok "a symlinked .claude is removed, its target untouched" || fail "a symlinked .claude's target untouched"

# A null progress_file must not turn the repo-session dir into a path under the cwd.
NC="$TESTDIR/cwd"
mkdir -p "$NC/repo-sessions" "$TESTDIR/st2"
echo keep > "$NC/repo-sessions/state.json"
jq -n '{max_turns: 5, progress_file: null, repo_sessions: true, repos: null}' > "$TESTDIR/st2/node-request.json"
RC=0; (cd "$NC" && HOME="$TESTDIR/h2" CLAUDE_RT_STATE="$TESTDIR/st2" bash "$CLAUDE" reset) >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "claude reset with a null progress_file exits 0" || fail "claude reset with a null progress_file ($RC)"
[ -f "$NC/repo-sessions/state.json" ] && ok "a null progress_file removes nothing under the cwd" || fail "a null progress_file removes nothing under the cwd"

# --- mock ---
MS="$TESTDIR/mock-state"
mkdir -p "$MS"
echo x > "$MS/leftover"
RC=0; MOCK_RT_STATE="$MS" bash "$MOCK" reset >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "mock reset exits 0" || fail "mock reset exits 0 ($RC)"
[ ! -e "$MS" ] && ok "mock state is gone" || fail "mock state is gone"
RC=0; MOCK_RT_STATE="$MS" bash "$MOCK" reset >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && ok "mock reset is idempotent" || fail "mock reset is idempotent ($RC)"
RC=0; bash "$MOCK" reset relative/path >/dev/null 2>&1 || RC=$?
[ "$RC" = 64 ] && ok "mock reset with a relative clone path exits 64" || fail "mock reset with a relative clone path ($RC)"
MC="$TESTDIR/mock-clone"
mkdir -p "$MC/.claude"
echo rules > "$MC/CLAUDE.md"
RC=0; MOCK_RT_STATE="$MS" bash "$MOCK" reset "$MC" >/dev/null 2>&1 || RC=$?
[ "$RC" = 0 ] && [ -f "$MC/CLAUDE.md" ] && [ -d "$MC/.claude" ] \
  && ok "mock reset takes clone paths and deletes nothing in them" || fail "mock reset with clone paths ($RC)"

echo "Passed: $PASS Failed: $FAIL"
[ "$FAIL" -eq 0 ]
