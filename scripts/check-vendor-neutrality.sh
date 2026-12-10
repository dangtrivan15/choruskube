#!/usr/bin/env bash
# Fails when vendor-neutral code names a model vendor, its CLI or a model tier it uses (opus, sonnet, haiku).
#
# Scope: the api-server main sources, the orchestrator and Worker Go sources (tests and
# worker/anthropic and the worker/cmd/model-proxy-dev harness excluded) and the agent-base driver. A hit passes only through a line in
# scripts/vendor-neutrality-allowlist.txt: <path ERE><TAB><line ERE><TAB><reason>. The reason
# starts with data: or vendor:. An entry that matches no hit fails too, so
# a removed use cannot leave a stale licence behind.
set -euo pipefail

cd "$(dirname "$0")/.."

ALLOWLIST=scripts/vendor-neutrality-allowlist.txt
PATTERN='claude|anthropic|(^|[^a-z])(opus|sonnet|haiku)([^a-z]|$)'
TAB=$'\t'

list_file=$(mktemp)
hits_file=$(mktemp)
trap 'rm -f "$list_file" "$hits_file"' EXIT
git ls-files -z --cached > "$list_file"

files=()
while IFS= read -r -d '' file; do
  case "$file" in
    *_test.go) continue ;;
    api-server/src/main/java/*) ;;
    orchestrator/*.go) ;;
    worker/anthropic/*) continue ;;
    worker/cmd/model-proxy-dev/*) continue ;;
    worker/*.go) ;;
    agent-images/agent-base/test/*) continue ;;
    agent-images/agent-base/*) ;;
    *) continue ;;
  esac
  [ -f "$file" ] || continue
  files+=("$file")
done < "$list_file"

# grep exits 1 for "no match" and above 1 for a read error; only the first is clean.
status=0
if [ "${#files[@]}" -gt 0 ]; then
  grep -HInE -i -d skip "$PATTERN" -- "${files[@]}" > "$hits_file" || status=$?
fi
if [ "$status" -gt 1 ]; then
  echo "check-vendor-neutrality: grep exited $status — the scan did not finish." >&2
  exit "$status"
fi

fail=0
paths=()
lines=()
used=()
if [ -f "$ALLOWLIST" ]; then
  n=0
  while IFS= read -r entry || [ -n "$entry" ]; do
    case "$entry" in ''|'#'*) continue ;; esac
    path_re=${entry%%"$TAB"*}
    rest=${entry#*"$TAB"}
    line_re=${rest%%"$TAB"*}
    reason=${rest#*"$TAB"}
    if [ "$rest" = "$entry" ] || [ "$reason" = "$rest" ]; then
      echo "check-vendor-neutrality: malformed allowlist entry (want path<TAB>line<TAB>reason): $entry" >&2
      fail=1
      continue
    fi
    case "$reason" in
      data:*|vendor:*) ;;
      *)
        echo "check-vendor-neutrality: allowlist entry has a reason without a known prefix (data:, vendor:): $entry" >&2
        fail=1
        continue
        ;;
    esac
    paths[n]=$path_re
    lines[n]=$line_re
    used[n]=0
    n=$((n + 1))
  done < "$ALLOWLIST"
fi

unlisted=''
while IFS= read -r hit || [ -n "$hit" ]; do
  [ -n "$hit" ] || continue
  hit_path=${hit%%:*}
  rest=${hit#*:}
  hit_text=${rest#*:}
  matched=0
  i=0
  while [ "$i" -lt "${#paths[@]}" ]; do
    if [[ $hit_path =~ ^(${paths[$i]})$ ]] && [[ $hit_text =~ ${lines[$i]} ]]; then
      used[i]=1
      matched=1
    fi
    i=$((i + 1))
  done
  [ "$matched" -eq 1 ] || unlisted="${unlisted}${hit}"$'\n'
done < "$hits_file"

if [ -n "$unlisted" ]; then
  {
    echo "check-vendor-neutrality: vendor name in neutral code:"
    printf '%s' "$unlisted"
    echo "Reword it neutrally, or add an allowlist line with a data:/vendor: reason."
  } >&2
  fail=1
fi

i=0
while [ "$i" -lt "${#paths[@]}" ]; do
  if [ "${used[$i]}" -eq 0 ]; then
    echo "check-vendor-neutrality: stale allowlist entry matches no hit: ${paths[$i]}${TAB}${lines[$i]}" >&2
    fail=1
  fi
  i=$((i + 1))
done

[ "$fail" -eq 0 ] || exit 1
echo "check-vendor-neutrality: clean"
