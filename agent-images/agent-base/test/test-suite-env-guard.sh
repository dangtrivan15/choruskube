#!/bin/bash
# Every agent-images suite that runs docker, or a stub of it, or the session loop clears the caller's
# docker, proxy and curl settings before its first case: a CI runner's DinD or proxy would otherwise
# reach the scripts under test, and a case that wants one sets its own.
set -euo pipefail

PASS=0
FAIL=0
ok() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
GUARDED="DOCKER_HOST DOCKER_TLS_VERIFY DOCKER_TLS DOCKER_CERT_PATH DOCKER_CONFIG DOCKER_CONTEXT DOCKER_API_VERSION
  http_proxy https_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY all_proxy NO_PROXY no_proxy CURL_HOME"

# runs_docker_or_loop <file>: whether a line that is no comment names docker as a command or runs the
# loop. A count, not grep -q: under pipefail, -q's early exit can kill the writer and fail the pipe.
runs_docker_or_loop() {
  [ "$(grep -v '^[[:space:]]*#' "$1" \
    | grep -c -E '(^|[^A-Za-z0-9_.-])docker([^A-Za-z0-9_.-]|$)|bash[[:space:]]+"?[^[:space:]"]*session-loop')" != 0 ]
}

# unset_names <file>: one per line, every name the file's unset commands clear.
unset_names() {
  local line joined=""
  while IFS= read -r line || [ -n "$line" ]; do
    joined="$joined$line"
    case "$joined" in *\\) joined="${joined%\\} " && continue ;; esac
    if [[ "$joined" =~ ^[[:space:]]*unset[[:space:]] ]]; then
      # shellcheck disable=SC2086
      printf '%s\n' $joined
    fi
    joined=""
  done < "$1"
}

FOUND=""
for f in "$ROOT"/agent-base/test/test-*.sh "$ROOT"/claude-code/test/test-*.sh "$ROOT"/choruskube-dind/test/test-*.sh; do
  [ "$f" != "$HERE/test-suite-env-guard.sh" ] || continue
  runs_docker_or_loop "$f" || continue
  rel="${f#"$ROOT"/}"
  FOUND="$FOUND $rel"
  names=$(unset_names "$f")
  missing=""
  for n in $GUARDED; do
    grep -q -x -F "$n" <<< "$names" || missing="$missing $n"
  done
  [ -z "$missing" ] && ok "$rel clears the caller's docker, proxy and curl settings" \
    || fail "$rel runs docker or the session loop but leaves the caller's:$missing"
done
case "$FOUND" in
  *agent-base/test/test-session-loop.sh*) ok "the check finds the suites that run docker or the loop:$FOUND" ;;
  *) fail "the check finds no suite that runs docker or the loop, not even the session loop's ($FOUND)" ;;
esac

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
