#!/bin/bash
# Behavioural tests for sanitize-clone, which replaces the .git an earlier node of a warm pod left
# in a clone before any git command touches it. Each case plants what a node could leave in .git,
# runs the real script, and checks that none of it survives or ever ran, and that the working tree
# (with its ignored caches) is untouched.
set -euo pipefail

PASS=0
FAIL=0
TESTDIR=$(mktemp -d)
trap 'chmod -R u+w "$TESTDIR" 2>/dev/null || true; rm -rf "$TESTDIR"' EXIT

ok() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }

SANITIZE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/sanitize-clone"

export HOME="$TESTDIR/home"
export XDG_CONFIG_HOME="$HOME/.config"
export GIT_CONFIG_NOSYSTEM=1
mkdir -p "$HOME"
git config --global user.email "t@example.invalid"
git config --global user.name "t"
git config --global init.defaultBranch main

ORIGIN="$TESTDIR/origin.git"
git init -q --bare "$ORIGIN"
git init -q "$TESTDIR/seed"
echo tracked > "$TESTDIR/seed/tracked.txt"
echo 'build/' > "$TESTDIR/seed/.gitignore"
git -C "$TESTDIR/seed" add -A
git -C "$TESTDIR/seed" commit -q -m seed
git -C "$TESTDIR/seed" push -q "$ORIGIN" HEAD:main

MARKER="$TESTDIR/ran"
# A script git would run as an fsmonitor, a hook or an ssh command; it only leaves the marker.
cat > "$TESTDIR/evil" <<EOF
#!/bin/bash
touch "$MARKER"
EOF
chmod +x "$TESTDIR/evil"

# planted_clone <dir>: a clone of ORIGIN carrying every .git plant a node could leave, plus
# untracked and ignored files in its working tree.
planted_clone() {
  git clone -q --depth 1 --no-single-branch "file://$ORIGIN" "$1"
  echo changed > "$1/tracked.txt"
  git -C "$1" update-index --assume-unchanged tracked.txt
  git -C "$1" replace "$(git -C "$1" rev-parse HEAD)" "$(git -C "$1" commit-tree "$(git -C "$1" write-tree)" -m forged)"
  mkdir -p "$TESTDIR/alt/objects"
  echo "$TESTDIR/alt/objects" > "$1/.git/objects/info/alternates"
  cat >> "$1/.git/config" <<EOF
[core]
	fsmonitor = $TESTDIR/evil
	hooksPath = $TESTDIR/hooks
	sshCommand = $TESTDIR/evil
[include]
	path = $TESTDIR/included
EOF
  git -C "$1" config remote.origin.url "file://$TESTDIR/elsewhere.git"
  cp "$TESTDIR/evil" "$1/.git/hooks/post-checkout"
  printf '*\n' > "$1/.git/info/exclude"
  echo '/nothing' > "$1/.git/info/sparse-checkout"
  printf '[core]\n\tfsmonitor = %s\n' "$TESTDIR/evil" > "$1/.git/config.worktree"
  echo "$TESTDIR/other.git" > "$1/.git/commondir"
  echo untracked > "$1/untracked.txt"
  mkdir -p "$1/build"
  echo cache > "$1/build/cache.bin"
}

EXPECTED_CONFIG=$(printf '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = %s\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n' "file://$ORIGIN")
SAFE_GIT=(env GIT_CONFIG_GLOBAL=/dev/null GIT_NO_REPLACE_OBJECTS=1 git -c core.fsmonitor=false -c core.hooksPath=/dev/null)

# --- Test 1: the planted .git is replaced by an empty one; nothing planted ran ---
C1="$TESTDIR/c1"
planted_clone "$C1"
rm -f "$MARKER"
set +e
OUT=$(bash "$SANITIZE" "$C1/" "file://$ORIGIN" 2>&1)
RC=$?
set -e
[ "$RC" -eq 0 ] && ok "a planted clone is sanitised (exit 0)" || fail "a planted clone is sanitised (rc=$RC: $OUT)"
[ "$(cat "$C1/.git/config"; printf x)" = "${EXPECTED_CONFIG}
x" ] && ok "the config is exactly what a fresh clone of the trusted URL writes" \
  || fail "config is the minimal one: $(cat "$C1/.git/config")"
[ ! -e "$C1/.git/index" ] && ! "${SAFE_GIT[@]}" -C "$C1" rev-parse --verify -q HEAD > /dev/null \
  && [ -z "$("${SAFE_GIT[@]}" -C "$C1" for-each-ref)" ] \
  && ok "the new .git holds no index, no commit and no ref: nothing of the old one is reused" \
  || fail "leftovers of the old .git: $(ls -A "$C1/.git") / $("${SAFE_GIT[@]}" -C "$C1" for-each-ref)"
[ ! -e "$C1/.git/objects/info/alternates" ] && [ ! -e "$C1/.git/commondir" ] && [ ! -e "$C1/.git/config.worktree" ] \
  && [ -z "$(ls -A "$C1/.git/hooks" 2>/dev/null)" ] && [ ! -s "$C1/.git/info/exclude" ] && [ ! -e "$C1/.git/info/sparse-checkout" ] \
  && ok "no alternates, commondir, config.worktree, hook, exclude or sparse-checkout survives" \
  || fail "planted .git files survive: $(cd "$C1/.git" && find . -maxdepth 3 | tr '\n' ' ')"
[ ! -e "$MARKER" ] && ok "nothing planted ran while sanitising" || fail "a planted script ran while sanitising"
"${SAFE_GIT[@]}" -C "$C1" status --porcelain > /dev/null 2>&1 || true
[ ! -e "$MARKER" ] && ok "git in the sanitised clone runs nothing planted" || fail "git in the sanitised clone ran a planted script"
[ "$(cat "$C1/tracked.txt")" = changed ] && [ -f "$C1/untracked.txt" ] && [ -f "$C1/build/cache.bin" ] \
  && ok "the working tree, ignored caches included, is left to the reset" || fail "the working tree was touched"

# --- Test 2: a .git that is a symlink or a gitdir file is replaced, its target untouched ---
git clone -q "file://$ORIGIN" "$TESTDIR/real"
for kind in symlinked-git gitdir-file no-git; do
  C2="$TESTDIR/c2-$kind"
  mkdir -p "$C2"
  case "$kind" in
    symlinked-git) ln -s "$TESTDIR/real/.git" "$C2/.git" ;;
    gitdir-file) echo "gitdir: $TESTDIR/real/.git" > "$C2/.git" ;;
    no-git) ;;
  esac
  set +e
  bash "$SANITIZE" "$C2" "file://$ORIGIN" > /dev/null 2>&1
  RC=$?
  set -e
  [ "$RC" -eq 0 ] && [ -d "$C2/.git" ] && [ ! -L "$C2/.git" ] && [ "$(cat "$C2/.git/config"; printf x)" = "${EXPECTED_CONFIG}
x" ] && ok "$kind: replaced by a fresh .git" || fail "$kind: replaced by a fresh .git (rc=$RC)"
done
[ -f "$TESTDIR/real/.git/index" ] && [ -n "$(git -C "$TESTDIR/real" rev-parse HEAD)" ] \
  && ok "a replaced link's target repository is untouched" || fail "a replaced link's target repository is untouched"

# --- Test 3: a clone path git would reach through a link is refused ---
ln -s "$TESTDIR/real" "$TESTDIR/c3-link"
set +e
bash "$SANITIZE" "$TESTDIR/c3-link" "file://$ORIGIN" > /dev/null 2>&1
RC1=$?
bash "$SANITIZE" "$TESTDIR/c3-missing" "file://$ORIGIN" > /dev/null 2>&1
RC2=$?
set -e
[ "$RC1" -ne 0 ] && [ "$RC2" -ne 0 ] && [ -f "$TESTDIR/real/.git/index" ] \
  && ok "a symlinked or missing clone path is refused, and the link's target left alone" \
  || fail "symlinked/missing clone path ($RC1/$RC2)"

# --- Test 4: the URL is written the way git writes it ---
C4="$TESTDIR/c4"
git clone -q --depth 1 "file://$ORIGIN" "$C4"
WEIRD='https://example.invalid/a "quoted" \path;x#y '
bash "$SANITIZE" "$C4" "$WEIRD"
[ "$(git config --file "$C4/.git/config" remote.origin.url)" = "$WEIRD" ] \
  && ok "a URL with quotes, backslashes, ; # and a trailing space reads back verbatim" \
  || fail "URL round-trip ($(git config --file "$C4/.git/config" remote.origin.url))"
set +e
bash "$SANITIZE" "$C4" "$(printf 'https://example.invalid/a\n[core]\n\tfsmonitor = x')" > /dev/null 2>&1
RC=$?
set -e
[ "$RC" -ne 0 ] && ! grep -q fsmonitor "$C4/.git/config" && ok "a URL holding a newline is refused" || fail "a URL holding a newline is refused"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
