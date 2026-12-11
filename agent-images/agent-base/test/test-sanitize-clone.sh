#!/bin/bash
# Behavioural tests for sanitize-clone, which a warm pod runs on a clone an earlier node left behind
# before any git command touches it. Each case plants what a node could leave in .git, runs the
# real script, and checks that nothing planted survives and that none of it ever ran.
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
# A script git would run as an fsmonitor or a hook; it only leaves the marker.
cat > "$TESTDIR/evil" <<EOF
#!/bin/bash
touch "$MARKER"
EOF
chmod +x "$TESTDIR/evil"

# planted_clone <dir>: a clone of ORIGIN with every .git plant a node could leave.
planted_clone() {
  git clone -q --depth 1 --no-single-branch "file://$ORIGIN" "$1"
  cat >> "$1/.git/config" <<EOF
[core]
	fsmonitor = $TESTDIR/evil
	hooksPath = $TESTDIR/hooks
	sshCommand = $TESTDIR/evil
[alias]
	st = !$TESTDIR/evil
[include]
	path = $TESTDIR/included
EOF
  git -C "$1" config remote.origin.url "file://$TESTDIR/elsewhere.git"
  cp "$TESTDIR/evil" "$1/.git/hooks/post-checkout"
  printf '*\n' > "$1/.git/info/exclude"
  echo 'tracked.txt filter=evil' > "$1/.git/info/attributes"
  echo '/nothing' > "$1/.git/info/sparse-checkout"
  printf '[core]\n\tfsmonitor = %s\n' "$TESTDIR/evil" > "$1/.git/config.worktree"
  echo "$TESTDIR/other.git" > "$1/.git/commondir"
}

EXPECTED_CONFIG=$(printf '[core]\n\trepositoryformatversion = 0\n\tfilemode = true\n\tbare = false\n\tlogallrefupdates = true\n[remote "origin"]\n\turl = %s\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n' "file://$ORIGIN")

# --- Test 1: every plant is gone, the config is a fresh clone's, and nothing ran ---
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
[ -d "$C1/.git/hooks" ] && [ -z "$(ls -A "$C1/.git/hooks")" ] && ok "the hooks dir is empty" || fail "the hooks dir is empty ($(ls -A "$C1/.git/hooks"))"
[ -f "$C1/.git/info/exclude" ] && [ ! -s "$C1/.git/info/exclude" ] && ok "info/exclude is empty" || fail "info/exclude is empty"
[ ! -e "$C1/.git/info/attributes" ] && [ ! -e "$C1/.git/info/sparse-checkout" ] && [ ! -e "$C1/.git/config.worktree" ] \
  && [ ! -e "$C1/.git/commondir" ] && ok "info/attributes, info/sparse-checkout, config.worktree and commondir are gone" \
  || fail "leftover .git files: $(ls -A "$C1/.git" "$C1/.git/info")"
[ ! -e "$MARKER" ] && ok "nothing planted ran while sanitising" || fail "a planted script ran while sanitising"
GIT_CONFIG_GLOBAL=/dev/null git -C "$C1" status --porcelain > /dev/null 2>&1
git -C "$C1" st > /dev/null 2>&1 || true
[ ! -e "$MARKER" ] && ok "git in the sanitised clone runs nothing planted" || fail "git in the sanitised clone ran a planted script"
[ "$(git -C "$C1" rev-parse HEAD)" = "$(git -C "$ORIGIN" rev-parse main)" ] && [ "$(cat "$C1/tracked.txt")" = tracked ] \
  && ok "the clone's history and checkout are untouched" || fail "the clone's history and checkout are untouched"

# --- Test 2: symlinked or replaced pieces are removed, never followed ---
C2="$TESTDIR/c2"
git clone -q --depth 1 --no-single-branch "file://$ORIGIN" "$C2"
mkdir -p "$TESTDIR/outside-hooks" "$TESTDIR/outside-info"
cp "$TESTDIR/evil" "$TESTDIR/outside-hooks/post-checkout"
echo keep > "$TESTDIR/outside-info/exclude"
echo keep > "$TESTDIR/outside-config"
rm -rf "$C2/.git/hooks" "$C2/.git/info" "$C2/.git/config"
ln -s "$TESTDIR/outside-hooks" "$C2/.git/hooks"
ln -s "$TESTDIR/outside-info" "$C2/.git/info"
ln -s "$TESTDIR/outside-config" "$C2/.git/config"
bash "$SANITIZE" "$C2" "file://$ORIGIN" > /dev/null 2>&1 || true
[ ! -L "$C2/.git/hooks" ] && [ ! -L "$C2/.git/info" ] && [ ! -L "$C2/.git/config" ] \
  && [ -f "$TESTDIR/outside-hooks/post-checkout" ] && [ "$(cat "$TESTDIR/outside-info/exclude")" = keep ] \
  && [ "$(cat "$TESTDIR/outside-config")" = keep ] \
  && ok "symlinked hooks, info and config are replaced; their targets are untouched" \
  || fail "symlinked .git pieces: $(ls -la "$C2/.git" | tr '\n' ' ')"

# --- Test 3: a clone git would read through a link is refused ---
for kind in symlinked-dir gitdir-file symlinked-git missing; do
  C3="$TESTDIR/c3-$kind"
  case "$kind" in
    symlinked-dir) git clone -q "file://$ORIGIN" "$TESTDIR/real3"; ln -s "$TESTDIR/real3" "$C3" ;;
    gitdir-file) mkdir -p "$C3"; echo "gitdir: $TESTDIR/real3/.git" > "$C3/.git" ;;
    symlinked-git) mkdir -p "$C3"; ln -s "$TESTDIR/real3/.git" "$C3/.git" ;;
    missing) mkdir -p "$C3" ;;
  esac
  set +e
  bash "$SANITIZE" "$C3" "file://$ORIGIN" > /dev/null 2>&1
  RC=$?
  set -e
  [ "$RC" -ne 0 ] && ok "refused: $kind" || fail "refused: $kind"
done
[ -n "$(ls -A "$TESTDIR/real3/.git/hooks")" ] && [ -s "$TESTDIR/real3/.git/info/exclude" ] \
  && ok "a refused clone's link target is left alone" || fail "a refused clone's link target is left alone"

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

# --- Test 5: untracked .gitignore files go, so they cannot hide an untracked file ---
C5="$TESTDIR/c5"
git clone -q --depth 1 "file://$ORIGIN" "$C5"
mkdir -p "$C5/src/deep" "$C5/build"
printf '*\n' > "$C5/src/.gitignore"
printf '*\n' > "$C5/src/deep/.gitignore"
echo planted > "$C5/src/conftest.py"
printf '*\n' > "$C5/build/.gitignore"
bash "$SANITIZE" "$C5" "file://$ORIGIN"
[ ! -e "$C5/src/.gitignore" ] && [ ! -e "$C5/src/deep/.gitignore" ] && [ -f "$C5/.gitignore" ] \
  && ok "untracked .gitignore files are removed, the committed one kept" \
  || fail "untracked .gitignore files: $(find "$C5" -name .gitignore -not -path '*/.git/*' | tr '\n' ' ')"
[ "$(GIT_CONFIG_GLOBAL=/dev/null git -C "$C5" ls-files --others --exclude-standard)" = "src/conftest.py" ] \
  && ok "a file a planted .gitignore hid is untracked again" \
  || fail "planted file visibility ($(GIT_CONFIG_GLOBAL=/dev/null git -C "$C5" ls-files --others --exclude-standard | tr '\n' ' '))"
[ -f "$C5/build/.gitignore" ] && ok "a .gitignore inside a directory the repo ignores is left (ignored content survives)" \
  || fail "a .gitignore inside an ignored directory is left"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ]
