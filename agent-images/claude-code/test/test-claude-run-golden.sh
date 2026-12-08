#!/bin/bash
# Golden tests for a whole agent run: what claude receives, the callback, and the uploads, per
# scenario under golden/, against the expected/ recorded from the entrypoint. GOLDEN_RECORD=1
# rewrites expected/; a commit that re-records one must name the behaviour change it carries.
set -euo pipefail

PASS=0
FAIL=0
SKIP=0
ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }
skip() { echo "SKIP: $1"; SKIP=$((SKIP+1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
LIB="$HERE/lib/agent-run-sandbox.sh"
# bash 3.2 exits 0 when `source` fails under an EXIT trap, so check the file first.
if [ ! -f "$LIB" ]; then
  echo "FAIL: lib/agent-run-sandbox.sh exists"
  exit 1
fi
# shellcheck source=/dev/null
source "$LIB"

TESTDIR=$(mktemp -d)
TESTDIR=$(cd "$TESTDIR" && pwd -P)
trap 'rm -rf "$TESTDIR"' EXIT

# The tail of the entrypoint's own output, for a scenario that failed.
show_log() {
  echo "--- $1: last 40 lines of the entrypoint's output ---"
  sandbox_log "$2" | tail -n 40 || true
}

for scenario in "$HERE"/golden/*/; do
  scenario="${scenario%/}"
  name=$(basename "$scenario")
  # Only GNU date renders a resume time. A macOS host without gdate may skip, since the image
  # run still gates; anywhere else a missing GNU date fails rather than turning the gate green.
  if grep -rlF --exclude-dir=expected '{{QUOTA_MESSAGE}}' "$scenario" >/dev/null && ! sandbox_has_gnu_date; then
    if [ "$(uname -s)" = Darwin ]; then
      skip "$name: needs GNU date (date -d or gdate)"
    else
      fail "$name: needs GNU date (date -d), which this host lacks"
    fi
    continue
  fi
  sb="$TESTDIR/$name"
  mkdir "$sb"
  if ! { sandbox_init "$sb" && sandbox_install "$sb" && sandbox_run "$sb" "$scenario" \
      && sandbox_observe "$sb" "$sb/observed"; }; then
    fail "$name: the sandbox could not run or observe the scenario"
    show_log "$name" "$sb"
    continue
  fi

  problems=0
  while IFS= read -r line; do
    case "$line" in
      ok\ *) ok "$name: ${line#ok }" ;;
      *) fail "$name: ${line#problem }"; problems=1 ;;
    esac
  done < <(sandbox_check "$sb")

  if [ "${GOLDEN_RECORD:-}" = 1 ]; then
    if [ "$problems" = 0 ]; then
      rm -rf "$scenario/expected"
      cp -R "$sb/observed" "$scenario/expected"
      ok "$name: recorded expected/"
    else
      fail "$name: not recorded, fix the problems above first"
    fi
  elif [ ! -d "$scenario/expected" ]; then
    fail "$name: has no expected/ (record it with GOLDEN_RECORD=1)"
  elif diff -ru "$scenario/expected" "$sb/observed"; then
    ok "$name: matches expected/"
  else
    fail "$name: differs from expected/ (diff above)"
    problems=1
  fi
  [ "$problems" = 0 ] || show_log "$name" "$sb"
done

echo ""
echo "Results: $PASS passed, $FAIL failed, $SKIP skipped"
[ "$FAIL" -eq 0 ]
