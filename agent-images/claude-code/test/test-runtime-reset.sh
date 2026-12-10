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

run_claude_reset() { HOME="$HM" CLAUDE_RT_STATE="$ST" bash "$CLAUDE" reset; }
RC=0; OUT=$(run_claude_reset 2>&1) || RC=$?
[ "$RC" = 0 ] && ok "claude reset exits 0" || fail "claude reset exits 0 ($RC)"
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
RC=0; bash "$CLAUDE" reset extra >/dev/null 2>&1 || RC=$?
[ "$RC" = 64 ] && ok "claude reset with arguments exits 64" || fail "claude reset with arguments ($RC)"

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
RC=0; bash "$MOCK" reset extra >/dev/null 2>&1 || RC=$?
[ "$RC" = 64 ] && ok "mock reset with arguments exits 64" || fail "mock reset with arguments ($RC)"

echo "Passed: $PASS Failed: $FAIL"
[ "$FAIL" -eq 0 ]
