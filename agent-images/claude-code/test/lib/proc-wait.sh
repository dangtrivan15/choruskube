#!/bin/bash
# proc-wait.sh — lets a test wait on a process's state rather than a fixed time; sourced, never run.
# No `set -euo pipefail`: options set in a sourced file change the caller's shell.

# Only a wait whose state never comes reaches it, so a loaded machine never should.
PROC_WAIT_LIMIT="${PROC_WAIT_LIMIT:-120}"

# proc_dead <pid>: whether pid has exited. kill -0 still answers for a zombie, which a killed orphan
# stays until the init it moved to reaps it.
proc_dead() {
  local stat state
  kill -0 "$1" 2> /dev/null || return 0
  if [ -d /proc/self ]; then
    IFS= read -r stat < "/proc/$1/stat" 2> /dev/null || return 0
    stat="${stat##*) }"
    state="${stat%% *}"
  else
    state=$(ps -o stat= -p "$1" 2> /dev/null) || return 0
  fi
  case "$state" in Z* | "") return 0 ;; esac
  return 1
}

# all_dead <pid...>: whether every pid has exited.
all_dead() {
  local p
  for p in "$@"; do
    proc_dead "$p" || return 1
  done
}

# filled <file>: whether file exists and is not empty.
filled() { [ -s "$1" ]; }

# wait_until <command...>: runs the command until it succeeds, failing only past PROC_WAIT_LIMIT s.
wait_until() {
  local start=$SECONDS
  until "$@"; do
    [ $((SECONDS - start)) -lt "$PROC_WAIT_LIMIT" ] || return 1
    sleep 0.1
  done
}
