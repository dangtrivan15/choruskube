#!/bin/bash
# Tests for heavy-job-shim: memory-heavy tools serialize across processes in a pod.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS+1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL+1)); }

# The shim runs every job under flock, and guard() below needs perl.
for tool in flock perl; do
  if ! command -v "$tool" >/dev/null; then
    echo "FAIL: $tool is on PATH (the shim and this suite need it)"
    exit 1
  fi
done

# Prints the file's one number, or nothing: an empty or garbled file must fail a test, not the suite.
epoch() { grep -E '^[0-9]+$' "$1" 2>/dev/null | head -1 || true; }
# Prints the absolute gap between two epochs, or nothing when either is missing.
gap() { if [ -n "$1" ] && [ -n "$2" ]; then local d=$(( $2 - $1 )); echo "${d#-}"; fi; }

SHIM="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)/heavy-job-shim"
SHIMS="$TESTDIR/shims"
REAL="$TESTDIR/real"
mkdir -p "$SHIMS" "$REAL"
ln -s "$SHIM" "$SHIMS/mvn"
ln -s "$SHIM" "$SHIMS/go"
ln -s "$SHIM" "$SHIMS/jest"

# mvn always locks. The fake one is slow and prints its end epoch; FAKE_NEST makes it call
# the shim once more.
cat > "$REAL/mvn" <<'TOOL'
#!/bin/bash
if [ -n "${FAKE_NEST:-}" ] && [ -z "${FAKE_INNER:-}" ]; then
  FAKE_INNER=1 mvn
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
chmod +x "$REAL/mvn" "$REAL/go"

export PATH="$SHIMS:$REAL:$PATH"
export CHORUSKUBE_HEAVY_JOB_LOCK="$TESTDIR/heavy.lock"
unset CHORUSKUBE_HEAVY_JOB_HELD || true
WAIT_MSG='Waiting for another memory-heavy job in this container to finish (one at a time); this command runs as soon as it does...'

# Guard against a deadlocked shim hanging the suite.
guard() { perl -e 'alarm 15; exec @ARGV' "$@"; }

# --- Test 1: two shimmed jobs serialize ---
guard mvn >"$TESTDIR/a.out" 2>"$TESTDIR/a.err" &
PA=$!
sleep 0.3
guard mvn >"$TESTDIR/b.out" 2>"$TESTDIR/b.err" &
PB=$!
wait "$PA" "$PB" || true
D=$(gap "$(epoch "$TESTDIR/a.out")" "$(epoch "$TESTDIR/b.out")")  # either job may win the lock
[ -n "$D" ] && [ "$D" -ge 2 ] && ok "two shimmed jobs serialize" || fail "two shimmed jobs serialize (gap '${D}'s)"

# --- Test 2: the waiting job says so ---
N=$(cat "$TESTDIR/a.err" "$TESTDIR/b.err" | grep -cF "$WAIT_MSG" || true)
if [ "$N" = 1 ]; then
  ok "waiting job prints the waiting message"
else
  fail "waiting job prints the waiting message"
fi

# --- Test 3: held env passes through (no serialization) ---
CHORUSKUBE_HEAVY_JOB_HELD=1 guard mvn >"$TESTDIR/c.out" 2>&1 &
PC=$!
CHORUSKUBE_HEAVY_JOB_HELD=1 guard mvn >"$TESTDIR/d.out" 2>&1 &
PD=$!
wait "$PC" "$PD" || true
D=$(gap "$(epoch "$TESTDIR/c.out")" "$(epoch "$TESTDIR/d.out")")
[ -n "$D" ] && [ "$D" -le 1 ] && ok "held env passes through" || fail "held env passes through (gap '${D}'s)"

# --- Test 4: nested shimmed tool does not deadlock ---
START=$(date +%s)
if FAKE_NEST=1 guard mvn >"$TESTDIR/e.out" 2>&1 && [ $(( $(date +%s) - START )) -lt 5 ]; then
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
# Only the shim and the two tools it needs: no real jest anywhere on this PATH.
mkdir -p "$TESTDIR/sysbin"
ln -s "$(command -v basename)" "$TESTDIR/sysbin/basename"
ln -s "$(command -v dirname)" "$TESTDIR/sysbin/dirname"
PATH="$SHIMS:$TESTDIR/sysbin" jest x >/dev/null 2>"$TESTDIR/m.err" && RC=0 || RC=$?
if [ "$RC" = 127 ] && grep -qF "jest: command not found" "$TESTDIR/m.err"; then
  ok "missing real binary exits 127"
else
  fail "missing real binary exits 127 (rc=$RC; $(cat "$TESTDIR/m.err"))"
fi

# --- Test 7: exit code and args are preserved ---
FAKE_EXIT=3 mvn --flag "two words" >"$TESTDIR/x.out" 2>&1 && RC=0 || RC=$?
if [ "$RC" = 3 ] && grep -qF "[--flag][two words]" "$TESTDIR/x.out"; then
  ok "exit code and args are preserved"
else
  fail "exit code and args are preserved (rc=$RC; $(cat "$TESTDIR/x.out"))"
fi

# --- Test 7b: a lock the shim cannot open is not reported as a wait ---
CHORUSKUBE_HEAVY_JOB_LOCK="$TESTDIR/no/such/dir/heavy.lock" guard mvn >/dev/null 2>"$TESTDIR/n.err" && RC=0 || RC=$?
if [ "$RC" != 0 ] && ! grep -qF "$WAIT_MSG" "$TESTDIR/n.err" && grep -q 'heavy.lock' "$TESTDIR/n.err"; then
  ok "an unopenable lock fails with flock's error, not the waiting message"
else
  fail "an unopenable lock fails with flock's error, not the waiting message (rc=$RC; $(cat "$TESTDIR/n.err"))"
fi

# --- Test 8: lock lists. A tool runs "locked" iff the shim exported HELD (only on the lock path) ---
for n in go npm yarn pnpm npx pytest mvn tsc vitest jest cargo; do
  ln -sf "$SHIM" "$SHIMS/$n"
  printf '#!/bin/bash\nif [ "${CHORUSKUBE_HEAVY_JOB_HELD:-}" = 1 ]; then echo locked; else echo free; fi\n' > "$REAL/$n"
  chmod +x "$REAL/$n"
done
check_lock() { # expected name args...
  local want=$1 name=$2 got
  shift 2
  got=$(guard "$name" "$@" 2>/dev/null)
  if [ "$got" = "$want" ]; then ok "lock list: $name $* -> $want"; else fail "lock list: $name $* -> $want (got $got)"; fi
}
for c in "go build" "go test" "go vet" "go run" "go install" "go -C dir build" \
         "npm test" "npm t" "npm tst" "npm run build" "npm run-script x" "npm install" "npm i" "npm add x" \
         "npm ci" "npm clean-install" "npm install-test" "npm it" "npm cit" "npm update" "npm rebuild" \
         "npm --prefix x test" \
         "yarn" "yarn --frozen-lockfile" "yarn --cwd web" "yarn --cwd=web" "yarn --cwd web test" "yarn test" "yarn run b" "yarn install" "yarn add x" "yarn up x" "yarn rebuild" \
         "pnpm test" "pnpm tst" "pnpm i" "pnpm add x" "pnpm install-test" "pnpm update" "pnpm rb" \
         "pnpm --filter x test" "pnpm -r run build" \
         "cargo build" "cargo test" "cargo check" "cargo run" "cargo clippy" \
         "pytest" "pytest -k x" "mvn" "mvn verify" "tsc" "tsc --noEmit" "vitest" "vitest run" "jest" "jest --ci"; do
  # shellcheck disable=SC2086
  check_lock locked $c
done
# The old test-only switch that made any named tool lock is gone from the production shim.
export HEAVY_SHIM_TEST_ALWAYS="go npm"
check_lock free go version
check_lock free npm view x
unset HEAVY_SHIM_TEST_ALWAYS
for c in "go version" "go env" "go fmt" "go mod tidy" "go" \
         "npm view x" "npm --version" "npm config get x" "npm" "yarn --version" "yarn -v" "yarn --help" \
         "yarn why x" "yarn --cwd web --version" "pnpm --version" "pnpm" "pnpm why x" \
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
check_lock locked npx --call "vitest run"
check_lock locked npx --call="vitest run"
# A -c string's leading whitespace and NAME=value assignments come before the command it runs.
check_lock locked npx -c "  vitest run"
check_lock locked npx -c "CI=1 vitest run"
check_lock locked npx -c "CI=1 NODE_OPTIONS=--max-old-space-size=4096 jest --ci"
check_lock free npx -c "CI=1 prettier --write ."
check_lock free npx -c "  "
for c in "npx" "npx @playwright/mcp" "npx @playwright/mcp@latest --headless" "npx -y @playwright/mcp@latest" \
         "npx prettier --write ." "npx -y prettier" "npx foo bar" "npx foo vitest" "npx @scope/vitest" "npx vitest-mcp" \
         "npx --package @playwright/mcp mcp-server-playwright" "npx -p prettier prettier" "npx --package=prettier prettier"; do
  # shellcheck disable=SC2086
  check_lock free $c
done

# npm/pnpm/yarn exec and dlx run a package or command the way npx does, so they are judged
# the same way: an MCP server started through them must not hold the lock for its life.
for c in "npm exec vitest" "npm exec -- vitest run" "npm exec --package=vitest -- vitest" "npm x jest --ci" \
         "npm --prefix x exec vitest" "pnpm exec vitest run" "pnpm --filter x exec jest" "pnpm dlx vitest" \
         "yarn exec tsc" "yarn dlx -p @playwright/test playwright test"; do
  # shellcheck disable=SC2086
  check_lock locked $c
done
check_lock locked npm exec -c "CI=1 vitest run"
check_lock locked pnpm exec -c "vitest run"
check_lock locked pnpm exec -c -- vitest
check_lock locked pnpm exec --shell-mode -- "CI=1 jest"
for c in "npm exec @playwright/mcp" "npm exec -- @playwright/mcp@latest" "npm x prettier --write ." "npm exec" \
         "pnpm exec prettier" "pnpm dlx @playwright/mcp@latest" "yarn exec prettier" "yarn dlx @playwright/mcp"; do
  # shellcheck disable=SC2086
  check_lock free $c
done

echo "Passed: $PASS Failed: $FAIL"
[ "$FAIL" -eq 0 ]
