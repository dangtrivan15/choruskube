#!/bin/bash
# Every shipped runtime's catalog entry must agree with what its adapter's `describe` reports.
set -euo pipefail

PASS=0
FAIL=0
ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
SCRATCH=$(mktemp -d)
trap 'rm -rf "$SCRATCH"' EXIT

# Entries are listed in $CATALOG_FILES (space-separated); the default is the two real property files.
: "${CATALOG_FILES:=$ROOT/api-server/src/main/resources/application.properties $ROOT/api-server/src/e2e/resources/application-e2e.properties}"

# Accepted format: `key=value` at column 0, no spaces around `=`; a trailing CR is stripped.
# catalog_names: one runtime name per line (repeated if defined in several files).
catalog_names() {
  local f
  for f in $CATALOG_FILES; do
    [ -f "$f" ] || continue
    tr -d '\r' <"$f" | sed -n 's/^executor\.runtimes\.\([a-z0-9-]*\)\.capabilities=.*/\1/p'
  done
}

# catalog_caps <name>: the entry's capabilities, sorted, one per line.
catalog_caps() {
  local f line
  for f in $CATALOG_FILES; do
    [ -f "$f" ] || continue
    line=$(tr -d '\r' <"$f" | sed -n "s/^executor\.runtimes\.$1\.capabilities=//p" | tail -n 1)
    if [ -n "$line" ]; then
      printf '%s\n' "$line" | tr ',' '\n' | sed 's/^ *//; s/ *$//' | sort
      return 0
    fi
  done
  return 1
}

# check_adapters <adapter-file>...: prints one PASS/FAIL line per adapter and per orphan entry.
check_adapters() {
  local adapter name desc dname dcaps ccaps
  : >"$SCRATCH/seen"
  for adapter in "$@"; do
    name=${adapter##*/agent-runtime-}
    echo "$name" >>"$SCRATCH/seen"
    if ! catalog_caps "$name" >"$SCRATCH/ccaps"; then fail "$name has no catalog entry"; continue; fi
    if ! desc=$(bash "$adapter" describe); then fail "$name describe failed"; continue; fi
    dname=$(printf '%s' "$desc" | jq -r '.name')
    dcaps=$(printf '%s' "$desc" | jq -r '.capabilities[]' | sort)
    ccaps=$(cat "$SCRATCH/ccaps")
    if [ "$dname" != "$name" ]; then fail "$name describe reports name $dname"
    elif [ "$dcaps" != "$ccaps" ]; then fail "$name catalog [$(echo $ccaps)] differs from describe [$(echo $dcaps)]"
    else ok "$name catalog and describe agree"; fi
  done
  # The e2e profile overrides main in Spring, so a name in both files would hide one definition.
  for name in $(catalog_names | sort | uniq -d); do
    fail "$name is defined in both catalogs"
  done
  for name in $(catalog_names | sort -u); do
    grep -qx "$name" "$SCRATCH/seen" || fail "$name has a catalog entry but no adapter"
  done
}

# Test fixtures live under test/, so this glob never meets them.
ADAPTERS=$(ls "$ROOT"/agent-images/*/agent-runtime-* 2>/dev/null || true)

# Parser self-check: a catalog that disagrees with the adapter must be reported as a failure.
BAD="$SCRATCH/bad.properties"
printf 'executor.runtimes.mock.capabilities=resume\n' >"$BAD"
SELF=$(CATALOG_FILES="$BAD" check_adapters "$ROOT/agent-images/claude-code/agent-runtime-mock" 2>&1 || true)
# Counters live in the subshell above, so judge by the text.
case "$SELF" in
  *"FAIL: mock catalog [resume] differs"*) ok "parser self-check flags a disagreeing catalog" ;;
  *) fail "parser self-check did not flag a disagreeing catalog: $SELF" ;;
esac

# Same runtime in two catalog files must fail, whatever the capabilities say.
printf 'executor.runtimes.mock.capabilities=quota_park,repo_sessions,reset,resume\r\n' >"$SCRATCH/a.properties"
cp "$SCRATCH/a.properties" "$SCRATCH/b.properties"
SELF=$(CATALOG_FILES="$SCRATCH/a.properties $SCRATCH/b.properties" check_adapters "$ROOT/agent-images/claude-code/agent-runtime-mock" 2>&1 || true)
case "$SELF" in
  *"FAIL: mock is defined in both catalogs"*) ok "parser self-check flags a runtime defined in both catalogs" ;;
  *) fail "parser self-check did not flag a duplicate: $SELF" ;;
esac
case "$SELF" in
  *"PASS: mock catalog and describe agree"*) ok "parser self-check reads a CRLF catalog" ;;
  *) fail "parser self-check misread a CRLF catalog: $SELF" ;;
esac

# shellcheck disable=SC2086
check_adapters $ADAPTERS

echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
