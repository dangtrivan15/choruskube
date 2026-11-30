#!/bin/bash
# Tests for heavy-job-shim: memory-heavy tools serialize across processes in a pod.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

SHIM="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/heavy-job-shim"
SHIMS="$TESTDIR/shims"
REAL="$TESTDIR/real"
mkdir -p "$SHIMS" "$REAL"
ln -s "$SHIM" "$SHIMS/fake-tool"
ln -s "$SHIM" "$SHIMS/go"
ln -s "$SHIM" "$SHIMS/fake-missing"

# Fake real fake-tool: slow, prints its end epoch. FAKE_NEST makes it call the shim once more.
cat > "$REAL/fake-tool" <<'TOOL'
#!/bin/bash
if [ -n "${FAKE_NEST:-}" ] && [ -z "${FAKE_INNER:-}" ]; then
  FAKE_INNER=1 fake-tool
  exit $?
fi
sleep 2
date +%s
if [ -n "${FAKE_EXIT:-}" ]; then
  echo "args:$*"
  exit "$FAKE_EXIT"
fi
TOOL
cat > "$REAL/go" <<'TOOL'
#!/bin/bash
sleep 1
echo "real go $*"
TOOL
chmod +x "$REAL/fake-tool" "$REAL/go"

export PATH="$SHIMS:$REAL:$PATH"
export CHORUSKUBE_HEAVY_JOB_LOCK="$TESTDIR/heavy.lock"
export HEAVY_SHIM_TEST_ALWAYS="fake-tool"
unset CHORUSKUBE_HEAVY_JOB_HELD || true
WAIT_MSG='Waiting for another memory-heavy job in this container to finish (one at a time)...'

# Guard against a deadlocked shim hanging the suite.
guard() { perl -e 'alarm 15; exec @ARGV' "$@"; }

# --- Test 1: two shimmed jobs serialize ---
guard fake-tool >"$TESTDIR/a.out" 2>"$TESTDIR/a.err" &
PA=$!
sleep 0.3
guard fake-tool >"$TESTDIR/b.out" 2>"$TESTDIR/b.err" &
PB=$!
wait "$PA" "$PB" || true
D=$(( $(cat "$TESTDIR/b.out") - $(cat "$TESTDIR/a.out") ))
D=${D#-}  # either job may win the lock
[ "$D" -ge 2 ] && ok "two shimmed jobs serialize" || fail "two shimmed jobs serialize (gap ${D}s)"

# --- Test 2: the waiting job says so ---
N=$(cat "$TESTDIR/a.err" "$TESTDIR/b.err" | grep -cF "$WAIT_MSG" || true)
if [ "$N" = 1 ]; then
  ok "waiting job prints the waiting message"
else
  fail "waiting job prints the waiting message"
fi

# --- Test 3: held env passes through (no serialization) ---
CHORUSKUBE_HEAVY_JOB_HELD=1 guard fake-tool >"$TESTDIR/c.out" 2>&1 &
PC=$!
CHORUSKUBE_HEAVY_JOB_HELD=1 guard fake-tool >"$TESTDIR/d.out" 2>&1 &
PD=$!
wait "$PC" "$PD" || true
D=$(( $(cat "$TESTDIR/d.out") - $(cat "$TESTDIR/c.out") ))
[ "${D#-}" -le 1 ] && ok "held env passes through" || fail "held env passes through (gap ${D}s)"

# --- Test 4: nested shimmed tool does not deadlock ---
START=$(date +%s)
if FAKE_NEST=1 guard fake-tool >"$TESTDIR/e.out" 2>&1 && [ $(( $(date +%s) - START )) -lt 5 ]; then
  ok "nested shimmed tool does not deadlock"
else
  fail "nested shimmed tool does not deadlock"
fi

# --- Test 5: light subcommand passes through without taking the lock ---
go version >"$TESTDIR/g.out" 2>&1 &
PG=$!
sleep 0.4
if flock -n "$CHORUSKUBE_HEAVY_JOB_LOCK" true; then PROBE=free; else PROBE=held; fi
wait "$PG" || true
if [ "$PROBE" = free ] && grep -q "real go version" "$TESTDIR/g.out"; then
  ok "light subcommand passes through"
else
  fail "light subcommand passes through (lock $PROBE; $(cat "$TESTDIR/g.out"))"
fi

# --- Test 6: missing real binary exits 127 ---
HEAVY_SHIM_TEST_ALWAYS="fake-missing" fake-missing x >/dev/null 2>"$TESTDIR/m.err" && RC=0 || RC=$?
if [ "$RC" = 127 ] && grep -qF "fake-missing: command not found" "$TESTDIR/m.err"; then
  ok "missing real binary exits 127"
else
  fail "missing real binary exits 127 (rc=$RC)"
fi

# --- Test 7: exit code and args are preserved ---
FAKE_EXIT=3 fake-tool --flag "two words" >"$TESTDIR/x.out" 2>&1 && RC=0 || RC=$?
if [ "$RC" = 3 ] && grep -qF "args:--flag two words" "$TESTDIR/x.out"; then
  ok "exit code and args are preserved"
else
  fail "exit code and args are preserved (rc=$RC; $(cat "$TESTDIR/x.out"))"
fi

echo "Passed: $PASS Failed: $FAIL"
[ "$FAIL" -eq 0 ]
