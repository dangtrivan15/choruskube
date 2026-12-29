#!/bin/bash
# Sandbox test for scripts/check-agents-md.sh.
#
# Copies the guard into a throwaway repo inside a throwaway home, so its walk above the repo meets
# only the files a case puts there. Git reads no global or system config, so core.quotePath and
# friends are at their defaults, as on a fresh machine.
#
# Usage: scripts/test/test-check-agents-md.sh   (exit 0 = all passed)
set -uo pipefail

REAL_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# A pre-commit hook inherits GIT_DIR, GIT_INDEX_FILE and the like for the real repo.
# shellcheck disable=SC2046
unset $(git rev-parse --local-env-vars)
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null

SANDBOX="$(cd "$(mktemp -d)" && pwd -P)"
trap 'rm -rf "$SANDBOX"' EXIT
H="$SANDBOX/home"
R="$H/repo"
mkdir -p "$R/scripts" "$H/.claude"
cp "$REAL_ROOT/scripts/check-agents-md.sh" "$R/scripts/"
printf '# rules\n' >"$R/AGENTS.md"
git -C "$R" init -q
git -C "$R" add -A
git -C "$R" -c user.name=test -c user.email=test@example.invalid commit -qm init

PASS=0
FAIL=0
section() { printf '\n%s\n' "$1"; }
check() {
  local name="$1"
  shift
  if "$@"; then PASS=$((PASS + 1)); printf '  ok   %s\n' "$name"
  else FAIL=$((FAIL + 1)); printf '  FAIL %s\n' "$name"; fi
}

# run [env args...]: run the guard under `env`, capturing its exit status and stderr into RC/ERR.
run() {
  env "$@" "$R/scripts/check-agents-md.sh" >/dev/null 2>"$SANDBOX/err"
  RC=$?
  ERR="$(cat "$SANDBOX/err")"
}
rc_is() { [ "$RC" -eq "$1" ]; }
lists() { grep -qF -- "$1" <<<"$ERR"; }
no_err() { [ -z "$ERR" ]; }

section "clean repo"
run HOME="$H"
check "passes" rc_is 0
run -u HOME
check "passes with HOME unset" rc_is 0
check "prints nothing with HOME unset" no_err

section "user scope: ~/.claude/CLAUDE.md is not a shadow"
touch "$H/.claude/CLAUDE.md"
run HOME="$H"
check "passes" rc_is 0
ln -s "$H" "$SANDBOX/home-link"
run HOME="$SANDBOX/home-link"
check "passes with HOME reached through a symlink" rc_is 0
run HOME="$H/"
check "passes with HOME ending in a slash" rc_is 0
rm "$H/.claude/CLAUDE.md"

section "shadows above the repo"
touch "$H/CLAUDE.md"
run HOME="$H"
check "fails on CLAUDE.md in a parent" rc_is 1
check "names it" lists "$H/CLAUDE.md"
rm "$H/CLAUDE.md"
mkdir -p "$SANDBOX/.claude"
touch "$SANDBOX/.claude/CLAUDE.md"
run HOME="$H"
check "fails on .claude/CLAUDE.md in a parent that is not HOME" rc_is 1
rm -r "$SANDBOX/.claude"

section "shadows in the tree"
mkdir -p "$R/sub"
touch "$R/sub/CLAUDE.md"
git -C "$R" add sub/CLAUDE.md
run HOME="$H"
check "fails on a tracked CLAUDE.md" rc_is 1
check "names it" lists "sub/CLAUDE.md"
git -C "$R" rm -q --cached sub/CLAUDE.md
rm -r "$R/sub"

printf 'ignored/\n' >"$R/.gitignore"
mkdir -p "$R/ignored"
touch "$R/ignored/CLAUDE.local.md"
run HOME="$H"
check "fails on an ignored CLAUDE.local.md" rc_is 1
rm -r "$R/ignored" "$R/.gitignore"

printf 'node_modules/\n' >"$R/.gitignore"
mkdir -p "$R/node_modules/pkg" "$R/web/node_modules/pkg"
touch "$R/node_modules/pkg/CLAUDE.md" "$R/web/node_modules/pkg/CLAUDE.md"
run HOME="$H"
check "passes a package's CLAUDE.md under any node_modules/" rc_is 0
rm -r "$R/node_modules" "$R/web" "$R/.gitignore"

mkdir -p "$R/café"
touch "$R/café/CLAUDE.md"
git -C "$R" add café/CLAUDE.md
run HOME="$H"
check "fails on a CLAUDE.md under a non-ASCII directory" rc_is 1
check "names it unquoted" lists "café/CLAUDE.md"
git -C "$R" rm -q --cached café/CLAUDE.md
rm -r "$R/café"

mkdir -p "$R/ sp"
touch "$R/ sp/CLAUDE.md"
run HOME="$H"
check "fails on a CLAUDE.md under a directory starting with a space" rc_is 1
rm -r "$R/ sp"

# claude.md shadows only where the disk answers CLAUDE.md with it: case-insensitive APFS, not
# a Linux agent pod.
mkdir -p "$R/lower"
touch "$R/lower/claude.md"
run HOME="$H"
if [ -e "$R/lower/CLAUDE.md" ]; then
  check "fails on claude.md (case-insensitive disk)" rc_is 1
else
  check "passes claude.md (case-sensitive disk)" rc_is 0
fi
rm -r "$R/lower"

section "size budget"
head -c 24000 /dev/zero | tr '\0' a >"$R/AGENTS.md"
run HOME="$H"
check "passes at 24,000 bytes" rc_is 0
head -c 24001 /dev/zero | tr '\0' a >"$R/AGENTS.md"
run HOME="$H"
check "fails at 24,001 bytes" rc_is 1
check "says by how much" lists "by 1."

printf '\n%d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
