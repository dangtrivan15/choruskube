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
  printf '[%s]' "$@"; echo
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
WAIT_MSG='Waiting for another memory-heavy job in this container to finish (one at a time); this command runs as soon as it does...'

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
if [ "$RC" = 3 ] && grep -qF "[--flag][two words]" "$TESTDIR/x.out"; then
  ok "exit code and args are preserved"
else
  fail "exit code and args are preserved (rc=$RC; $(cat "$TESTDIR/x.out"))"
fi

# --- Test 8: lock lists. A tool runs "locked" iff the shim exported HELD (only on the lock path) ---
for n in go npm yarn pnpm npx pytest mvn tsc vitest jest cargo; do
  ln -sf "$SHIM" "$SHIMS/$n"
  printf '#!/bin/bash\nif [ "${CHORUSKUBE_HEAVY_JOB_HELD:-}" = 1 ]; then echo locked; else echo free; fi\n' > "$REAL/$n"
  chmod +x "$REAL/$n"
done
unset HEAVY_SHIM_TEST_ALWAYS
check_lock() { # expected name args...
  local want=$1 name=$2 got
  shift 2
  got=$(guard "$name" "$@" 2>/dev/null)
  if [ "$got" = "$want" ]; then ok "lock list: $name $* -> $want"; else fail "lock list: $name $* -> $want (got $got)"; fi
}
for c in "go build" "go test" "go vet" "go run" "go install" \
         "npm test" "npm t" "npm run build" "npm run-script x" "npm exec x" "npm install" "npm i" "npm ci" "npm --prefix x test" \
         "yarn test" "yarn run b" "yarn install" "pnpm test" "pnpm i" "pnpm exec x" \
         "cargo build" "cargo test" "cargo check" "cargo run" "cargo clippy" \
         "pytest" "pytest -k x" "mvn" "mvn verify" "tsc" "tsc --noEmit" "vitest" "vitest run" "jest" "jest --ci"; do
  # shellcheck disable=SC2086
  check_lock locked $c
done
for c in "go version" "go env" "go fmt" "go mod tidy" "go" \
         "npm view x" "npm --version" "npm config get x" "npm" "yarn --version" "yarn add x" "pnpm --version" "pnpm add x" \
         "cargo fmt" "cargo --version" "cargo fetch" "cargo"; do
  # shellcheck disable=SC2086
  check_lock free $c
done

# npx locks only for a known heavy package: a long-lived npx process (an MCP server, a
# formatter) holding the lock would stall every heavy job behind it.
for c in "npx playwright test" "npx @playwright/test test" "npx @playwright/test@1.40.0 test" \
         "npx vitest" "npx vitest@1.2.3 run" "npx jest --ci" "npx tsc --noEmit" "npx vite build" \
         "npx next build" "npx webpack" "npx eslint ." "npx ts-node x.ts" "npx tsx x.ts" \
         "npx -y vitest run" "npx --yes jest" "npx -p vitest vitest run" "npx --package vitest vitest" \
         "npx --package=@playwright/test playwright test" "npx -p typescript tsc" "npx -- vitest run"; do
  # shellcheck disable=SC2086
  check_lock locked $c
done
check_lock locked npx -c "vitest run"
for c in "npx" "npx @playwright/mcp" "npx @playwright/mcp@latest --headless" "npx -y @playwright/mcp@latest" \
         "npx prettier --write ." "npx -y prettier" "npx foo bar" "npx foo vitest" "npx @scope/vitest" "npx vitest-mcp" \
         "npx --package @playwright/mcp mcp-server-playwright" "npx -p prettier prettier" "npx --package=prettier prettier"; do
  # shellcheck disable=SC2086
  check_lock free $c
done

echo "Passed: $PASS Failed: $FAIL"
[ "$FAIL" -eq 0 ]
