#!/bin/bash
# Unit tests for session-tree-lib.sh, the session loop's file-tree helpers, called directly on
# fixture trees. test-session-loop.sh covers the same helpers through whole clean-ups.
set -euo pipefail

PASS=0
FAIL=0
SKIPPED=0
TESTDIR=$(mktemp -d)
cleanup() {
  chmod -R u+rwx "$TESTDIR" 2> /dev/null || true
  rm -rf "$TESTDIR"
}
trap cleanup EXIT

ok() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }
skip() { echo "SKIP: $1"; SKIPPED=$((SKIPPED + 1)); }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# The loop's globals the helpers read.
LOGGED=""
log() { LOGGED="$LOGGED$*;"; }
MOUNTINFO="$TESTDIR/mountinfo"
NODE_UID=$(id -u)
AS_ROOT=0
HOME_DIR=""
# shellcheck source=../session-tree-lib.sh
. "$HERE/../session-tree-lib.sh"

IS_ROOT=0
[ "$(id -u)" != 0 ] || IS_ROOT=1

# --- read_mounts ---
printf '36 35 98:0 / %s rw - ext4 /dev/x rw\n37 35 98:0 / %s rw - tmpfs tmpfs rw\n' \
  "$TESTDIR/plain" "$TESTDIR/with\\040space" > "$MOUNTINFO"
read_mounts
[ "${#MOUNTS[@]}" = 2 ] && [ "${MOUNTS[0]}" = "$TESTDIR/plain" ] && [ "${MOUNTS[1]}" = "$TESTDIR/with space" ] \
  && ok "read_mounts lists every mount point, an octal-escaped space decoded" \
  || fail "read_mounts (${MOUNTS[*]-})"
MOUNTINFO="$TESTDIR/no-such-mountinfo"
read_mounts
[ "${#MOUNTS[@]}" = 0 ] && ok "read_mounts with no mountinfo lists none" || fail "read_mounts without mountinfo (${MOUNTS[*]})"
MOUNTINFO="$TESTDIR/mountinfo"

# --- mount_role, in_mount_below ---
MOUNTS=(/c/vol /c/mm)
ROLES=""
for p in /c/vol /c /c/vol/f /c/m /c/v /d; do
  mount_role "$p"
  ROLES="$ROLES $p=$MROLE"
done
[ "$ROLES" = " /c/vol=mount /c=ancestor /c/vol/f=none /c/m=none /c/v=none /d=none" ] \
  && ok "mount_role: a mount point, a directory above one, and paths that only share a prefix" \
  || fail "mount_role ($ROLES)"
BELOW=""
for p in /c/vol/f /c/vol /c/other /c/vol2/f; do
  in_mount_below /c "$p" && BELOW="$BELOW $p=in" || BELOW="$BELOW $p=out"
done
[ "$BELOW" = " /c/vol/f=in /c/vol=out /c/other=out /c/vol2/f=out" ] \
  && ok "in_mount_below: only paths inside a mount below the directory" || fail "in_mount_below ($BELOW)"

# --- keep_role ---
ROLES=""
for r in a a/b ab a/b/c; do
  keep_role "$r" a/b x
  ROLES="$ROLES $r=$ROLE"
done
[ "$ROLES" = " a=ancestor a/b=keep ab=other a/b/c=other" ] \
  && ok "keep_role: a kept path, a directory above one, and a name that only shares a prefix" \
  || fail "keep_role ($ROLES)"

# --- mode_of, owner_of, owned_like ---
echo x > "$TESTDIR/moded"
chmod 640 "$TESTDIR/moded"
[ "$(mode_of "$TESTDIR/moded")" = 640 ] && [ "$(owner_of "$TESTDIR/moded")" = "$(id -u)" ] \
  && ok "mode_of and owner_of read a file's octal mode and uid" \
  || fail "mode_of/owner_of ($(mode_of "$TESTDIR/moded") $(owner_of "$TESTDIR/moded"))"
mkdir "$TESTDIR/ref" "$TESTDIR/made"
owned_like "$TESTDIR/ref" "$TESTDIR/made" && ok "owned_like changes nothing for a loop that is not root" \
  || fail "owned_like as a same-uid loop"
if [ "$IS_ROOT" != 1 ]; then
  skip "owned_like gives a root loop's new directory its original's owner (needs root)"
else
  chown 1000:1000 "$TESTDIR/ref"
  AS_ROOT=1 owned_like "$TESTDIR/ref" "$TESTDIR/made"
  [ "$(owner_of "$TESTDIR/made")" = 1000 ] && ok "owned_like gives a root loop's new directory its original's owner" \
    || fail "owned_like as root ($(owner_of "$TESTDIR/made"))"
fi

# --- remove_path ---
R="$TESTDIR/rm"
mkdir -p "$R/target/sub" "$R/locked/inner"
echo keep > "$R/target/sub/f"
ln -s "$R/target" "$R/link"
echo f > "$R/locked/inner/f"
chmod 000 "$R/locked/inner"
chmod 500 "$R/locked"
echo f > "$R/file"
RC=0
remove_path "$R/link" && remove_path "$R/file" && remove_path "$R/locked" || RC=$?
[ "$RC" = 0 ] && [ ! -e "$R/link" ] && [ ! -L "$R/link" ] && [ ! -e "$R/file" ] && [ ! -e "$R/locked" ] \
  && [ "$(cat "$R/target/sub/f")" = keep ] \
  && ok "remove_path removes a file, a symlink without following it, and a tree the node made unwritable" \
  || fail "remove_path (rc=$RC: $(ls -A "$R" | tr '\n' ' '))"
if [ "$IS_ROOT" = 1 ]; then
  skip "remove_path reports what it cannot remove (root removes anything here)"
else
  mkdir -p "$R/ro"
  echo f > "$R/ro/f"
  chmod 500 "$R/ro"
  LOGGED=""
  RC=0
  remove_path "$R/ro/f" || RC=$?
  chmod 700 "$R/ro"
  [ "$RC" = 1 ] && [ -e "$R/ro/f" ] && [ "$LOGGED" = "could not remove $R/ro/f;" ] \
    && ok "remove_path fails, naming the path, when it cannot remove it" \
    || fail "remove_path failure (rc=$RC, logged '$LOGGED')"
fi

# --- prune ---
P="$TESTDIR/prune"
mkdir -p "$P/keep" "$P/a/b/kept" "$P/a/b/drop" "$P/mnt" "$TESTDIR/outside"
echo k > "$P/keep/k"
echo k > "$P/a/b/kept/k"
echo d > "$P/a/b/drop/d"
echo d > "$P/a/drop2"
echo d > "$P/top"
echo d > "$P/.hidden"
echo d > "$P/..dots"
echo m > "$P/mnt/inner"
echo keep > "$TESTDIR/outside/f"
ln -s "$TESTDIR/outside" "$P/linked"
chmod 500 "$P/a"
printf '36 35 98:0 / %s rw - ext4 /dev/x rw\n' "$P/mnt" > "$MOUNTINFO"
read_mounts
RC=0
prune "$P" "" keep a/b/kept linked/x || RC=$?
LEFT=$(cd "$P" && find . | LC_ALL=C sort | tr '\n' ' ')
[ "$RC" = 0 ] && [ "$LEFT" = ". ./a ./a/b ./a/b/kept ./a/b/kept/k ./keep ./keep/k ./mnt ./mnt/inner " ] \
  && [ "$(cat "$TESTDIR/outside/f")" = keep ] \
  && ok "prune keeps the kept paths, the directories above them and a mount; removes the rest, a symlinked ancestor without following it" \
  || fail "prune (rc=$RC, left: $LEFT)"
if [ "$IS_ROOT" != 1 ]; then
  skip "prune with PRUNE_OWN_ONLY keeps another uid's entries (needs root to make one)"
else
  T="$TESTDIR/tmp"
  mkdir -p "$T/image-dir" "$T/shared"
  echo f > "$T/image-dir/f"
  echo mine > "$T/shared/mine"
  echo mine > "$T/mine"
  chown -R 12345 "$T/image-dir" "$T/shared"
  chown 0 "$T/shared/mine" "$T/mine"
  chmod 1777 "$T/shared"
  RC=0
  PRUNE_OWN_ONLY=1 NODE_UID=0 prune "$T" "" || RC=$?
  [ "$RC" = 0 ] && [ -f "$T/image-dir/f" ] && [ -d "$T/shared" ] && [ ! -e "$T/shared/mine" ] && [ ! -e "$T/mine" ] \
    && ok "prune with PRUNE_OWN_ONLY keeps another uid's entries and removes the node's own, inside a writable one too" \
    || fail "prune own-only (rc=$RC: $(cd "$T" && find . | LC_ALL=C sort | tr '\n' ' '))"
fi

# --- copy_tree ---
H="$TESTDIR/home"
HOME_DIR="$H"
mkdir -p "$H/.gradle/caches" "$H/.config" "$H/priv" "$H/mnt"
head -c 1048576 /dev/zero > "$H/.gradle/caches/big"
echo p > "$H/.gradle/gradle.properties"
echo c > "$H/.config/a"
echo s > "$H/priv/s"
echo m > "$H/mnt/m"
chmod 750 "$H/.gradle"
chmod 700 "$H/priv"
printf '36 35 98:0 / %s rw - ext4 /dev/x rw\n' "$H/mnt" > "$MOUNTINFO"
read_mounts
COPY_KIB=0
RC=0
copy_tree "$H" "" "" .gradle/caches || RC=$?
[ "$RC" = 0 ] && [ "$COPY_KIB" -gt 0 ] && [ "$COPY_KIB" -lt 512 ] \
  && ok "copy_tree with no destination sizes the tree, leaving out the kept paths and mounts" \
  || fail "copy_tree size ($RC, $COPY_KIB KiB)"
D="$TESTDIR/copy"
mkdir -p "$D/.gradle"
echo old > "$D/.gradle/old"
RC=0
copy_tree "$H" "$D" "" .gradle/caches || RC=$?
GOT=$(cd "$D" && find . | LC_ALL=C sort | tr '\n' ' ')
[ "$RC" = 0 ] && [ "$GOT" = ". ./.config ./.config/a ./.gradle ./.gradle/gradle.properties ./.gradle/old ./priv ./priv/s " ] \
  && [ "$(mode_of "$D/.gradle")" = 750 ] && [ "$(mode_of "$D/priv")" = 700 ] \
  && ok "copy_tree copies all but the kept paths and mounts, merging into a directory above them with its original's mode" \
  || fail "copy_tree copy (rc=$RC: $GOT; modes $(mode_of "$D/.gradle") $(mode_of "$D/priv"))"

echo ""
echo "Results: $PASS passed, $FAIL failed, $SKIPPED skipped"
[ "$FAIL" -eq 0 ]
