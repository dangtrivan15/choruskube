#!/bin/bash
# agent-images/agent-base/session-tree-lib.sh — the session loop's file-tree helpers; sourced, never run.
# No `set -euo pipefail`: options set in a sourced file change the caller's shell.
# The caller defines log, MOUNTINFO, NODE_UID, AS_ROOT and HOME_DIR.

# read_mounts: MOUNTS becomes every mount point of the pod, so clean-up leaves them and what they hold.
read_mounts() {
  local _id _parent _dev _root point _rest
  MOUNTS=()
  [ -r "$MOUNTINFO" ] || return 0
  while read -r _id _parent _dev _root point _rest; do
    case "$point" in *\\*) point=$(printf '%b' "$point") ;; esac
    MOUNTS+=("$point")
  done < "$MOUNTINFO"
}

# mount_role <path>: MROLE becomes mount, ancestor (a mount lies below it) or none.
mount_role() {
  local m
  MROLE=none
  for m in ${MOUNTS[@]+"${MOUNTS[@]}"}; do
    [ "$m" != "$1" ] || { MROLE=mount; return 0; }
    case "$m" in "$1"/*) MROLE=ancestor ;; esac
  done
}

# in_mount_below <dir> <path>: whether path lies inside a mount below dir.
in_mount_below() {
  local m
  for m in ${MOUNTS[@]+"${MOUNTS[@]}"}; do
    case "$m" in "$1"/*) case "$2" in "$m"/*) return 0 ;; esac ;; esac
  done
  return 1
}

# keep_role <rel> <kept rel...>: ROLE becomes keep, ancestor (a kept path lies below it) or other.
keep_role() {
  local rel="$1" k
  shift
  ROLE=other
  for k in "$@"; do
    [ "$k" != "$rel" ] || { ROLE=keep; return 0; }
    case "$k" in "$rel"/*) ROLE=ancestor ;; esac
  done
}

# remove_path <path>: rm -rf, which never follows a symlink; a directory a node made unwritable is
# opened up and tried again. Only a real directory is chmod-ed: chmod follows a symlink it is given.
remove_path() {
  if ! rm -rf "$1" 2> /dev/null && [ -d "$1" ] && [ ! -L "$1" ]; then
    chmod -R u+rwx "$1" 2> /dev/null || true
    rm -rf "$1" 2> /dev/null || true
  fi
  if [ -e "$1" ] || [ -L "$1" ]; then
    log "could not remove $1"
    return 1
  fi
}

# prune <root> <rel> <kept rel...>: removes everything under root/rel but the kept paths, the real
# directories above them, and mounts. A kept path or an ancestor that is now a symlink or no
# directory is removed as well. With PRUNE_OWN_ONLY=1, only entries the node's uid owns go.
prune() {
  local root="$1" rel="$2" dir e crel rc=0
  shift 2
  dir="$root${rel:+/$rel}"
  chmod u+rwx "$dir" 2> /dev/null || true
  for e in "$dir"/* "$dir"/.[!.]* "$dir"/..?*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    crel="${rel:+$rel/}${e##*/}"
    mount_role "$e"
    [ "$MROLE" != mount ] || continue
    keep_role "$crel" "$@"
    # A node, never root, can only create entries it owns: another uid's came with the image.
    if [ "${PRUNE_OWN_ONLY:-}" = 1 ] && [ "$(owner_of "$e")" != "$NODE_UID" ]; then
      if [ "$ROLE" != keep ] && [ -d "$e" ] && [ ! -L "$e" ] && [ -w "$e" ]; then
        prune "$root" "$crel" "$@" || rc=1
      fi
      continue
    fi
    if [ -d "$e" ] && [ ! -L "$e" ]; then
      [ "$ROLE" != keep ] || continue
      if [ "$ROLE" = ancestor ] || [ "$MROLE" = ancestor ]; then
        prune "$root" "$crel" "$@" || rc=1
        continue
      fi
    fi
    remove_path "$e" || rc=1
  done
  return "$rc"
}

mode_of() { stat -c %a "$1" 2> /dev/null || stat -f %Lp "$1"; }
owner_of() { stat -c %u "$1" 2> /dev/null || stat -f %u "$1"; }
# owned_like <from> <to>: a directory a root loop makes in $HOME keeps its original's owner, or the
# node could no longer write there.
owned_like() { [ "$AS_ROOT" != 1 ] || chown -h --reference="$1" "$2"; }

# copy_tree <from> <to> <rel> <kept rel...>: copies everything under from/rel to to/rel but the
# kept paths and $HOME's mounts, merging into the directories above them. With an empty <to> it
# only adds the size in KiB to COPY_KIB.
copy_tree() {
  local from="$1" to="$2" rel="$3" e crel rc=0 kib
  shift 3
  for e in "$from${rel:+/$rel}"/* "$from${rel:+/$rel}"/.[!.]* "$from${rel:+/$rel}"/..?*; do
    [ -e "$e" ] || [ -L "$e" ] || continue
    crel="${rel:+$rel/}${e##*/}"
    mount_role "$HOME_DIR/$crel"
    [ "$MROLE" != mount ] || continue
    keep_role "$crel" "$@"
    [ "$ROLE" != keep ] || continue
    if [ -d "$e" ] && [ ! -L "$e" ] && { [ "$ROLE" = ancestor ] || [ "$MROLE" = ancestor ]; }; then
      if [ -z "$to" ]; then
        copy_tree "$from" "" "$crel" "$@" || rc=1
      else
        { mkdir -p "$to/$crel" && owned_like "$e" "$to/$crel" && copy_tree "$from" "$to" "$crel" "$@" \
          && chmod "$(mode_of "$e")" "$to/$crel"; } || rc=1
      fi
      continue
    fi
    if [ -z "$to" ]; then
      kib=$(du -sk "$e" | cut -f1) || rc=1
      COPY_KIB=$((COPY_KIB + ${kib:-0}))
    else
      cp -a "$e" "$to/$crel" || rc=1
    fi
  done
  return "$rc"
}
