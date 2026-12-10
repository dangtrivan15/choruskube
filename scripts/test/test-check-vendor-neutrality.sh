#!/bin/bash
# scripts/test/test-check-vendor-neutrality.sh — scripts/check-vendor-neutrality.sh against
# a throwaway git repo holding the four scoped directories and its own allowlist.
set -euo pipefail

PASS=0
FAIL=0
ok()   { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/../check-vendor-neutrality.sh"
TAB=$'\t'

# fresh_repo builds a clean tracked tree; every case then adds what it needs.
fresh_repo() {
  REPO=$(mktemp -d)
  mkdir -p "$REPO/scripts" "$REPO/api-server/src/main/java/x" "$REPO/orchestrator/internal" \
    "$REPO/worker/anthropic" "$REPO/worker/cmd/model-proxy-dev" "$REPO/worker/pkg" "$REPO/agent-images/agent-base/test"
  cp "$SCRIPT" "$REPO/scripts/check-vendor-neutrality.sh"
  : > "$REPO/scripts/vendor-neutrality-allowlist.txt"
  echo 'public class Neutral {}' > "$REPO/api-server/src/main/java/x/Neutral.java"
  ( cd "$REPO" && git init -q . )
}

# run_check stages everything, runs the check and leaves its output and status behind.
run_check() {
  ( cd "$REPO" && git add -A >/dev/null )
  STATUS=0
  OUT=$(cd "$REPO" && bash scripts/check-vendor-neutrality.sh 2>&1) || STATUS=$?
}

fresh_repo
printf '%s\n' 'package x;' '// talks to Claude' > "$REPO/orchestrator/internal/a.go"
run_check
if [ "$STATUS" -eq 1 ] && printf '%s' "$OUT" | grep -qF 'orchestrator/internal/a.go:2:'; then
  ok "unlisted hit fails, naming path:line"
else
  fail "unlisted hit fails, naming path:line (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

fresh_repo
printf '%s\n' 'package x;' '// talks to Claude' > "$REPO/orchestrator/internal/a.go"
printf 'orchestrator/internal/a\\.go%stalks to Claude%sdata: a vendor id as a value\n' "$TAB" "$TAB" \
  > "$REPO/scripts/vendor-neutrality-allowlist.txt"
run_check
if [ "$STATUS" -eq 0 ]; then
  ok "listed hit passes"
else
  fail "listed hit passes (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

fresh_repo
printf 'orchestrator/internal/gone\\.go%sClaude%sdata: nothing matches this any more\n' "$TAB" "$TAB" \
  > "$REPO/scripts/vendor-neutrality-allowlist.txt"
run_check
if [ "$STATUS" -eq 1 ] && printf '%s' "$OUT" | grep -qF 'stale allowlist entry'; then
  ok "stale entry fails"
else
  fail "stale entry fails (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

fresh_repo
printf '%s\n' 'package x;' '// Claude' > "$REPO/orchestrator/internal/a_test.go"
printf '%s\n' 'package anthropic' '// Anthropic' > "$REPO/worker/anthropic/a.go"
printf '%s\n' '# Claude' > "$REPO/agent-images/agent-base/test/t.sh"
printf '%s\n' 'package main' '// Anthropic' > "$REPO/worker/cmd/model-proxy-dev/main.go"
printf '%s\n' '// Claude' > "$REPO/worker/pkg/b_test.go"
run_check
if [ "$STATUS" -eq 0 ]; then
  ok "test files, worker/anthropic and the model-proxy dev harness are out of scope"
else
  fail "test files, worker/anthropic and the model-proxy dev harness are out of scope (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

fresh_repo
printf '%s\n' 'package x;' '// talks to Claude' > "$REPO/orchestrator/internal/a.go"
printf 'orchestrator/internal/a\\.go%stalks to Claude%sbecause I said so\n' "$TAB" "$TAB" \
  > "$REPO/scripts/vendor-neutrality-allowlist.txt"
run_check
if [ "$STATUS" -eq 1 ] && printf '%s' "$OUT" | grep -qF 'reason'; then
  ok "a reason without a known prefix fails"
else
  fail "a reason without a known prefix fails (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

for prefix in shim template; do
  fresh_repo
  printf '%s\n' 'package x;' '// talks to Claude' > "$REPO/orchestrator/internal/a.go"
  printf 'orchestrator/internal/a\\.go%stalks to Claude%s%s: retired prefix\n' "$TAB" "$TAB" "$prefix" \
    > "$REPO/scripts/vendor-neutrality-allowlist.txt"
  run_check
  if [ "$STATUS" -eq 1 ] && printf '%s' "$OUT" | grep -qF 'without a known prefix'; then
    ok "a $prefix: reason is refused as an unknown prefix"
  else
    fail "a $prefix: reason is refused as an unknown prefix (status $STATUS, out: $OUT)"
  fi
  rm -rf "$REPO"
done

fresh_repo
printf '%s\n' 'package x;' '// picks Opus' '// or SONNET' '// or haiku' 'MODEL_OPUS = 1' > "$REPO/orchestrator/internal/a.go"
printf '%s\n' 'package x;' '// the octopus and a sonneteer' > "$REPO/orchestrator/internal/b.go"
run_check
if [ "$STATUS" -eq 1 ] && [ "$(printf '%s' "$OUT" | grep -c 'orchestrator/internal/a.go:')" -eq 4 ] \
  && ! printf '%s' "$OUT" | grep -qF 'b.go'; then
  ok "each tier name is flagged between non-letters, in any case, and not inside a longer word"
else
  fail "each tier name is flagged between non-letters, in any case, and not inside a longer word (status $STATUS, out: $OUT)"
fi
rm -rf "$REPO"

echo "passed=$PASS failed=$FAIL"
[ "$FAIL" -eq 0 ]
