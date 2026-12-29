#!/usr/bin/env bash
# Fails on the two ways AGENTS.md silently stops reaching an agent:
# - Over 24,000 bytes: Antigravity truncates there and Codex budgets 32 KiB combined, dropping the
#   end of the file. Move detail out to the doc that owns it.
# - A CLAUDE.md, CLAUDE.local.md or .claude/CLAUDE.md in the tree (ignored files too) or above it:
#   any one switches Claude Code's AGENTS.md reading off. ~/.claude/CLAUDE.md is user scope.
set -euo pipefail

cd "$(dirname "$0")/.."
status=0

limit=24000
size=$(wc -c < AGENTS.md)
size=$((size)) # BSD wc pads the count with spaces
if [ "$size" -gt "$limit" ]; then
  echo "AGENTS.md is $size bytes, over the $limit-byte instruction budget by $((size - limit))." >&2
  status=1
fi

# -co without --exclude-standard includes ignored files and stops at nested worktrees; -z keeps
# non-ASCII paths unquoted. icase also lists claude.md, which shadows only where the disk serves
# it for CLAUDE.md (case-insensitive APFS), so the -e test asks for the exact name.
# node_modules is skipped: a package's CLAUDE.md is its author's, beside no AGENTS.md of ours.
shadows=$(
  shopt -s nocasematch
  git ls-files -z -co -- ':(glob,icase)**/CLAUDE.md' ':(glob,icase)**/CLAUDE.local.md' ':(exclude,glob)**/node_modules/**' |
    while IFS= read -r -d '' f; do
      if [[ $f == */* ]]; then d=${f%/*}; else d=.; fi
      if [[ ${f##*/} == CLAUDE.md ]]; then name=CLAUDE.md; else name=CLAUDE.local.md; fi
      if [ -e "$d/$name" ]; then echo "$f"; fi
    done
)
dir=$(dirname "$PWD")
while [ "$dir" != "/" ]; do
  for f in CLAUDE.md CLAUDE.local.md .claude/CLAUDE.md; do
    # -ef compares the directories themselves, so a symlinked or slash-ended HOME still matches.
    if [ "$f" = .claude/CLAUDE.md ] && [ "$dir" -ef "${HOME:-/nonexistent}" ]; then continue; fi
    if [ -e "$dir/$f" ]; then shadows+=$'\n'"$dir/$f"; fi
  done
  dir=$(dirname "$dir")
done
shadows=$(printf '%s\n' "$shadows" | sed '/^$/d')
if [ -n "$shadows" ]; then
  echo "These switch off Claude Code's AGENTS.md reading; fold them into AGENTS.md and delete them:" >&2
  printf '%s\n' "$shadows" | sed 's/^/  /' >&2
  status=1
fi

exit "$status"
