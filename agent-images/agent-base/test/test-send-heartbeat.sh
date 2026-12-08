#!/bin/bash
# Tests for send-heartbeat: the count that gates a heartbeat includes repo-session streams.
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

ROOT="$TESTDIR/root.jsonl"
RS="$TESTDIR/rs"
mkdir -p "$RS"
export HEARTBEAT_COUNTER_FILE="$TESTDIR/counter"

# beat <stream-file-or-empty> <repo-dir-or-empty>: runs once, sets POSTED.
beat() {
  : >"$CURL_LOG"
  PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s \
    NODE_EXECUTION_ID=n RUN_ID=r AGENT_PROGRESS_FILE="$1" REPO_SESSIONS_DIR="$2" \
    bash "$SCRIPT" >/dev/null 2>&1
  if [ -s "$CURL_LOG" ]; then POSTED=yes; else POSTED=no; fi
}

echo a >"$ROOT"
rm -f "$HEARTBEAT_COUNTER_FILE"
beat "$ROOT" "$RS"
[ "$POSTED" = yes ] && ok "posts on the first tick" || fail "posts on the first tick"
# The override is where the count goes, so the next tick compares against it.
[ "$(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null)" = 1 ] \
  && ok "the count is kept in HEARTBEAT_COUNTER_FILE" || fail "the count is kept in HEARTBEAT_COUNTER_FILE"

beat "$ROOT" "$RS"
[ "$POSTED" = no ] && ok "skips when nothing grows" || fail "skips when nothing grows"

echo x >"$RS/stream-alpha.jsonl"
beat "$ROOT" "$RS"
[ "$POSTED" = yes ] && ok "posts when only a repo stream grows" || fail "posts when only a repo stream grows"

beat "$ROOT" "$RS"
[ "$POSTED" = no ] && ok "skips again once the repo stream stops growing" || fail "skips again once the repo stream stops growing"

# Without repo sessions the variable is unset, not empty: only the root's stream counts.
printf 'b\nc\n' >>"$ROOT"
: >"$CURL_LOG"
env -u REPO_SESSIONS_DIR PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s \
  NODE_EXECUTION_ID=n RUN_ID=r AGENT_PROGRESS_FILE="$ROOT" bash "$SCRIPT" >/dev/null 2>&1 && RC=0 || RC=$?
[ "$RC" = 0 ] && [ -s "$CURL_LOG" ] && [ "$(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null)" = 3 ] \
  && ok "an unset REPO_SESSIONS_DIR counts the root's stream alone" \
  || fail "an unset REPO_SESSIONS_DIR counts the root's stream alone (rc=$RC, count $(cat "$HEARTBEAT_COUNTER_FILE" 2>/dev/null))"

beat "$TESTDIR/missing.jsonl" ""
[ "$POSTED" = yes ] && ok "posts unconditionally without a stream file" || fail "posts unconditionally without a stream file"
beat "$TESTDIR/missing.jsonl" ""
[ "$POSTED" = yes ] && ok "keeps posting unconditionally on later ticks" || fail "keeps posting unconditionally on later ticks"

# The counter is primed to the file's line count, so only a script that reads the old
# variable name would skip; the current one ignores it and posts unconditionally.
printf '%s\n' "$(wc -l <"$ROOT" | tr -d ' ')" >"$HEARTBEAT_COUNTER_FILE"; : >"$CURL_LOG"
env -u AGENT_PROGRESS_FILE PATH="$FAKE_BIN:$PATH" HEARTBEAT_URL=http://api.example/hb JOB_SECRET=s NODE_EXECUTION_ID=n RUN_ID=r \
  CLAUDE_STREAM_FILE="$ROOT" bash "$SCRIPT" >/dev/null 2>&1
[ -s "$CURL_LOG" ] && ok "the old variable name no longer gates the heartbeat" || fail "the old variable name no longer gates the heartbeat"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
