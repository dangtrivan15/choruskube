#!/bin/bash
# Tests for send-heartbeat: the count that gates a heartbeat is every *.jsonl under the progress dir.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/send-heartbeat"

FAKE_BIN="$TESTDIR/bin"
mkdir -p "$FAKE_BIN"
CURL_LOG="$TESTDIR/curl_argv"
cat >"$FAKE_BIN/curl" <<STUB
#!/bin/bash
printf '%s\n' "\$*" >>"$CURL_LOG"
STUB
chmod +x "$FAKE_BIN/curl"

PROGRESS="$TESTDIR/progress"
ROOT="$PROGRESS/progress.jsonl"
NESTED="$PROGRESS/repo-sessions"
mkdir -p "$NESTED"
export HEARTBEAT_COUNTER_FILE="$TESTDIR/counter"

# beat <progress-file>: runs once with only AGENT_PROGRESS_FILE set, sets POSTED.
beat() {
  : >"$CURL_LOG"
  env -u REPO_SESSIONS_DIR PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s \
    NODE_EXECUTION_ID=n RUN_ID=r AGENT_PROGRESS_FILE="$1" bash "$SCRIPT" >/dev/null 2>&1
  if [ -s "$CURL_LOG" ]; then POSTED=yes; else POSTED=no; fi
}

echo a >"$ROOT"
rm -f "$HEARTBEAT_COUNTER_FILE"
beat "$ROOT"
[ "$POSTED" = yes ] && ok "posts on the first tick" || fail "posts on the first tick"
# The override is where the count goes, so the next tick compares against it.
[ "$(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null)" = 1 ] \
  && ok "the count is kept in HEARTBEAT_COUNTER_FILE" || fail "the count is kept in HEARTBEAT_COUNTER_FILE"

beat "$ROOT"
[ "$POSTED" = no ] && ok "skips when nothing grows" || fail "skips when nothing grows"

# A repo session's stream sits below the progress dir: the root's stream is silent while a
# blocking call into it runs, so a healthy long call must not look hung.
echo x >"$NESTED/stream-alpha.jsonl"
beat "$ROOT"
[ "$POSTED" = yes ] && ok "posts when only a *.jsonl below the progress dir grows" \
  || fail "posts when only a *.jsonl below the progress dir grows"
[ "$(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null)" = 2 ] \
  && ok "the count sums every *.jsonl under the progress dir" \
  || fail "the count sums every *.jsonl under the progress dir (got $(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null))"

beat "$ROOT"
[ "$POSTED" = no ] && ok "skips again once the nested stream stops growing" \
  || fail "skips again once the nested stream stops growing"

echo line >>"$NESTED/progress.log"
beat "$ROOT"
[ "$POSTED" = no ] && ok "a growing .log under the progress dir does not count" \
  || fail "a growing .log under the progress dir does not count"
echo '{"repos":{}}' >"$NESTED/state.json"
beat "$ROOT"
[ "$POSTED" = no ] && ok "a growing .json under the progress dir does not count" \
  || fail "a growing .json under the progress dir does not count"

# A name with a space or a newline is still one file to wc, not several to the shell.
printf 'y\nz\n' >"$NESTED/stream with space.jsonl"
beat "$ROOT"
[ "$POSTED" = yes ] && [ "$(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null)" = 4 ] \
  && ok "a stream whose name holds a space is counted" \
  || fail "a stream whose name holds a space is counted (count $(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null))"

# Outside the progress dir nothing counts, whatever REPO_SESSIONS_DIR says.
ELSEWHERE="$TESTDIR/elsewhere"
mkdir -p "$ELSEWHERE"
beat "$ROOT"
echo w >"$ELSEWHERE/stream-beta.jsonl"
: >"$CURL_LOG"
PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s NODE_EXECUTION_ID=n RUN_ID=r \
  AGENT_PROGRESS_FILE="$ROOT" REPO_SESSIONS_DIR="$ELSEWHERE" bash "$SCRIPT" >/dev/null 2>&1
[ ! -s "$CURL_LOG" ] && ok "a stream outside the progress dir does not count, REPO_SESSIONS_DIR or not" \
  || fail "a stream outside the progress dir does not count, REPO_SESSIONS_DIR or not"

beat "$PROGRESS/missing.jsonl"
[ "$POSTED" = yes ] && ok "posts unconditionally while the progress file does not exist" \
  || fail "posts unconditionally while the progress file does not exist"
beat "$PROGRESS/missing.jsonl"
[ "$POSTED" = yes ] && ok "keeps posting unconditionally on later ticks" || fail "keeps posting unconditionally on later ticks"

# Unset, not empty: a script node's pod before the runtime ever ran.
printf '%s\n' 4 >"$HEARTBEAT_COUNTER_FILE"; : >"$CURL_LOG"
env -u AGENT_PROGRESS_FILE -u REPO_SESSIONS_DIR PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb \
  JOB_SECRET=s NODE_EXECUTION_ID=n RUN_ID=r bash "$SCRIPT" >/dev/null 2>&1 && RC=0 || RC=$?
[ "$RC" = 0 ] && [ -s "$CURL_LOG" ] && ok "an unset AGENT_PROGRESS_FILE posts unconditionally" \
  || fail "an unset AGENT_PROGRESS_FILE posts unconditionally (rc=$RC)"

# Primed to the file's line count: a script gated on CLAUDE_STREAM_FILE would skip;
# one that ignores it posts unconditionally.
printf '%s\n' "$(wc -l <"$ROOT" | tr -d ' ')" >"$HEARTBEAT_COUNTER_FILE"; : >"$CURL_LOG"
env -u AGENT_PROGRESS_FILE PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s NODE_EXECUTION_ID=n RUN_ID=r \
  CLAUDE_STREAM_FILE="$ROOT" bash "$SCRIPT" >/dev/null 2>&1
[ -s "$CURL_LOG" ] && ok "the old variable name no longer gates the heartbeat" || fail "the old variable name no longer gates the heartbeat"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
