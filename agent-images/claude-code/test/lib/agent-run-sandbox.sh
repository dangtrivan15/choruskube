#!/bin/bash
# agent-run-sandbox.sh — runs the agent entrypoint end to end in a throwaway directory, against
# fakes for claude and the tools it calls; sourced by test-claude-run-golden.sh, never run.
# No `set -euo pipefail`: options set in a sourced file change the caller's shell.

AGENT_RUN_SANDBOX_IMAGES="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd -P)"

# The fake fetch-github-token prints this and observations show it as <GITHUB_TOKEN>, so an
# unredacted copy in an upload stays visible.
SANDBOX_GITHUB_TOKEN=ghs_FAKEGITHUBTOKEN0123456789

# sandbox_init <dir>: <dir> must exist and be a physical path (pwd -P). Claude Code encodes
# the cwd it sees, so a symlinked sandbox would store transcripts where nothing looks.
sandbox_init() {
    local dir="$1" d
    case "$dir" in /*) ;; *) echo "sandbox_init: '$dir' is not absolute" >&2; return 1 ;; esac
    for d in bin fakebin lib share tmp home workspace origins objects calls scenario; do
        mkdir -p "$dir/$d" || return 1
    done
    printf 'BASE PROMPT\n' > "$dir/share/system_prompt.md" || return 1
    _sandbox_seed_origin "$dir" alpha || return 1
    _sandbox_seed_origin "$dir" beta || return 1
    _sandbox_write_fakes "$dir"
}

# Git with no config from the host and fixed identities, so a seeded commit's SHA, which the
# failure callback prints, is the same on every host.
_sandbox_git() {
    local dir="$1"
    shift
    env -i PATH="$PATH" HOME="$dir/home" GIT_CONFIG_NOSYSTEM=1 \
        GIT_AUTHOR_NAME=Seed GIT_AUTHOR_EMAIL=seed@example.invalid GIT_AUTHOR_DATE='1767225600 +0000' \
        GIT_COMMITTER_NAME=Seed GIT_COMMITTER_EMAIL=seed@example.invalid GIT_COMMITTER_DATE='1767225600 +0000' \
        git "$@"
}

_sandbox_seed_origin() {
    local dir="$1" name="$2" bare="$1/origins/$2.git" blob tree commit
    _sandbox_git "$dir" -c init.defaultBranch=main init -q --bare "$bare" || return 1
    blob=$(printf '# %s\n' "$name" | _sandbox_git "$dir" --git-dir="$bare" hash-object -w --stdin) || return 1
    tree=$(printf '100644 blob %s\tREADME.md\n' "$blob" | _sandbox_git "$dir" --git-dir="$bare" mktree) || return 1
    commit=$(_sandbox_git "$dir" --git-dir="$bare" commit-tree "$tree" -m "Seed $name") || return 1
    _sandbox_git "$dir" --git-dir="$bare" update-ref refs/heads/main "$commit" || return 1
    _sandbox_git "$dir" --git-dir="$bare" symbolic-ref HEAD refs/heads/main
}

# True when the sandbox can render an epoch the way the image does (GNU date -d).
sandbox_has_gnu_date() {
    date -u -d "@0" '+%Y' >/dev/null 2>&1 \
        || { command -v gdate >/dev/null 2>&1 && gdate -u -d "@0" '+%Y' >/dev/null 2>&1; }
}

# _sandbox_fake <dir> <name>, body on stdin. Each fake knows its sandbox as SB.
_sandbox_fake() {
    { printf '#!/bin/bash\nset -euo pipefail\nSB=%q\n' "$1" && cat; } > "$1/fakebin/$2" \
        && chmod +x "$1/fakebin/$2"
}

_sandbox_write_fakes() {
    local dir="$1"

    _sandbox_fake "$dir" claude <<'FAKE' || return 1
# The entrypoint's diagnostic asks for the version; that is not an agent run.
if [ "${1:-}" = "--version" ]; then
  echo "2.1.280 (Claude Code)"
  exit 0
fi
n=$(( $(cat "$SB/calls/claude.count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$SB/calls/claude.count"
mkdir -p "$SB/calls/claude"
rec="$SB/calls/claude/$n"
side="$SB/scenario/streams/$n"
# Claude Code keeps a session's transcript under its cwd encoded this way; --resume looks
# nowhere else.
proj="$HOME/.claude/projects/$(printf %s "$PWD" | LC_ALL=C tr -c A-Za-z0-9 -)"

resume="" mcp="" prev=""
for a in "$@"; do
  case "$prev" in
    --resume) resume="$a" ;;
    --mcp-config) mcp="$a" ;;
  esac
  prev="$a"
done
transcript=null
if [ -n "$resume" ]; then
  if [ -f "$proj/$resume.jsonl" ]; then
    transcript="\"$(wc -c < "$proj/$resume.jsonl" | tr -d ' ') bytes\""
  else
    transcript='"missing"'
  fi
fi
label="$n.jsonl"
[ -f "$side.jsonl" ] || label=UNEXPECTED_CALL

# jq 1.6 still reads dash-led words after --args as its own options; -- ends them.
jq -n '$ARGS.positional' --args -- "$@" > "$rec.argv.json"
jq -n --slurpfile argv "$rec.argv.json" --arg cwd "$PWD" --arg stream "$label" \
  --argjson transcript "$transcript" '{
    argv: $argv[0],
    cwd: $cwd,
    env: ($ENV | {ANTHROPIC_BASE_URL, CLAUDE_CODE_OAUTH_TOKEN, MAX_MCP_OUTPUT_TOKENS,
                  BASH_DEFAULT_TIMEOUT_MS, BASH_MAX_TIMEOUT_MS,
                  GH_TOKEN_set: has("GH_TOKEN"), PATH_first: (.PATH // "" | split(":") | .[0])}),
    stream: $stream,
    resume_transcript: $transcript
  }' > "$rec.json"

# The repo-session MCP server reads these files when claude starts it, so they are
# captured as they are at this moment.
state_dir=""
if [ -n "$mcp" ] && [ -f "$mcp" ]; then
  cp "$mcp" "$rec.mcp.json"
  mcp_arg() {
    jq -r --arg k "$1" '(.mcpServers["repo-session"].args // []) as $a
      | [range(0; ($a | length) - 1) | select($a[.] == $k) | $a[. + 1]] | first // empty' "$mcp"
  }
  cfg=$(mcp_arg --config)
  spf=$(mcp_arg --system-prompt-file)
  state_dir=$(mcp_arg --state-dir)
  if [ -n "$cfg" ] && [ -f "$cfg" ]; then cp "$cfg" "$rec.repos-config.json"; fi
  if [ -n "$spf" ] && [ -f "$spf" ]; then cp "$spf" "$rec.repo-session-system-prompt.md"; fi
fi
# The server resumes each session state.json names in its repo's root, so that session's
# transcript must already be under the repo's encoded path, as --resume needs the root's.
if [ -n "$state_dir" ] && [ -f "$state_dir/state.json" ]; then
  cp "$state_dir/state.json" "$rec.repo-state.json"
  repos_src="$cfg"
  [ -n "$repos_src" ] && [ -f "$repos_src" ] || repos_src="$SB/workspace/config.json"
  jq -r '(.repos // {}) | to_entries[] | select((.value.sessionId | type) == "string")
    | [.key, .value.sessionId] | @tsv' "$state_dir/state.json" > "$rec.resumed-repos"
  while IFS=$'\t' read -r name sid; do
    lp=$(jq -r --arg n "$name" 'first(.repos[]? | select(.name == $n) | .local_path) // empty' "$repos_src")
    f="$HOME/.claude/projects/$(printf %s "$lp" | LC_ALL=C tr -c A-Za-z0-9 -)/$sid.jsonl"
    if [ -n "$lp" ] && [ -f "$f" ]; then
      echo "$name $sid: $(wc -c < "$f" | tr -d ' ') bytes"
    else
      echo "$name $sid: missing"
    fi
  done < "$rec.resumed-repos" > "$rec.repo-transcripts"
fi
# Where the node's inputs landed, as the agent first sees them.
if [ "$n" = 1 ]; then
  if [ -d "$SB/workspace/in" ]; then
    (cd "$SB/workspace/in" && find . -type f | LC_ALL=C sort | while IFS= read -r f; do
      echo "${f#./} $(wc -c < "$f" | tr -d ' ') bytes"
    done) > "$SB/calls/workspace-in"
  else
    echo "(no workspace/in)" > "$SB/calls/workspace-in"
  fi
fi

if [ "$label" = UNEXPECTED_CALL ]; then
  echo "claude call $n has no streams/$n.jsonl" >> "$SB/calls/unexpected"
  exit 1
fi

# What the agent writes to the node's outputs during this run.
if [ -d "$side.out" ]; then
  mkdir -p "$SB/workspace/out"
  cp -R "$side.out/." "$SB/workspace/out/"
fi
# What the repo-session MCP server persists during this run: its state, and the transcript
# of each repo session the scenario gives one.
if [ -f "$side.state.json" ]; then
  if [ -z "$state_dir" ]; then
    echo "claude call $n: streams/$n.state.json but no --state-dir in --mcp-config" >> "$SB/calls/unexpected"
    exit 1
  fi
  mkdir -p "$state_dir"
  cp "$side.state.json" "$state_dir/state.json"
  jq -r '(.repos // {}) | to_entries[] | select((.value.sessionId | type) == "string")
    | [.key, .value.sessionId] | @tsv' "$side.state.json" > "$rec.repo-sessions"
  while IFS=$'\t' read -r name sid; do
    [ -f "$side.repo-$name.jsonl" ] || continue
    lp=$(jq -r --arg n "$name" '.repos[] | select(.name == $n) | .local_path' "$SB/workspace/config.json")
    d="$HOME/.claude/projects/$(printf %s "$lp" | LC_ALL=C tr -c A-Za-z0-9 -)"
    mkdir -p "$d"
    cp "$side.repo-$name.jsonl" "$d/$sid.jsonl"
  done < "$rec.repo-sessions"
fi

sid=$(jq -rn '[inputs | select(.type == "system" and .subtype == "init") | .session_id] | first // empty' "$side.jsonl")
if [ -n "$sid" ]; then
  mkdir -p "$proj"
  cat "$side.jsonl" >> "$proj/$sid.jsonl"
fi
cat "$side.jsonl"
exit "$(cat "$side.rc" 2>/dev/null || echo 0)"
FAKE

    # One store: a put replaces what a later get serves. Each call is logged with how many
    # claude runs preceded it, so a parked session cleared before its fetch or after its
    # resume shows. No size: a parked session's varies with the quota message and gzip.
    _sandbox_fake "$dir" artifact <<'FAKE' || return 1
at="after $(cat "$SB/calls/claude.count" 2>/dev/null || echo 0) claude calls:"
case "${1:-}" in
  get)
    if [ -f "$SB/objects/$2" ]; then
      cp "$SB/objects/$2" "$3"
      echo "$at get $2 rc=0" >> "$SB/calls/artifact.log"
      exit 0
    fi
    echo "$at get $2 rc=4" >> "$SB/calls/artifact.log"
    echo "artifact: no such object: $2" >&2
    exit 4
    ;;
  put)
    mkdir -p "$(dirname "$SB/calls/uploads/$3")" "$(dirname "$SB/objects/$3")"
    cp "$2" "$SB/calls/uploads/$3"
    cp "$2" "$SB/objects/$3"
    echo "$at put $3" >> "$SB/calls/artifact.log"
    ;;
  *)
    echo "artifact ${1:-} is not a subcommand the entrypoint uses" >> "$SB/calls/unexpected"
    exit 1
    ;;
esac
FAKE

    _sandbox_fake "$dir" send-callback <<'FAKE' || return 1
mkdir -p "$SB/calls/callback"
n=1
while [ -e "$SB/calls/callback/$n.json" ]; do n=$((n + 1)); done
printf '%s' "${1:-}" > "$SB/calls/callback/$n.json"
FAKE

    # Call k answers with the scenario's <tool>.k, else <tool>: stdout from the file, the exit
    # status from the file named after it plus .rc (0 when absent).
    local tool
    for tool in list-decisions check-decision check-prs; do
        _sandbox_fake "$dir" "$tool" <<FAKE || return 1
k=\$(( \$(cat "\$SB/calls/$tool.count" 2>/dev/null || echo 0) + 1 ))
echo "\$k" > "\$SB/calls/$tool.count"
f="\$SB/scenario/$tool.\$k"
[ -f "\$f" ] || f="\$SB/scenario/$tool"
if [ ! -f "\$f" ]; then
  echo "$tool call \$k, but the scenario has no $tool file" >> "\$SB/calls/unexpected"
  exit 1
fi
cat "\$f"
exit "\$(cat "\$f.rc" 2>/dev/null || echo 0)"
FAKE
    done

    _sandbox_fake "$dir" fetch-github-token <<FAKE || return 1
echo $SANDBOX_GITHUB_TOKEN
FAKE

    for tool in send-heartbeat record-base; do
        printf 'exit 0\n' | _sandbox_fake "$dir" "$tool" || return 1
    done
    printf 'cat >/dev/null 2>&1 || true\n' | _sandbox_fake "$dir" gh || return 1
    printf 'shift\nexec "$@"\n' | _sandbox_fake "$dir" stdbuf || return 1

    # Records method, URL and body; never a header, which carries JOB_SECRET.
    _sandbox_fake "$dir" curl <<'FAKE' || return 1
method=GET url="" data=""
while [ $# -gt 0 ]; do
  case "$1" in
    -X) method="$2"; shift 2 ;;
    -d|--data) data="$2"; shift 2 ;;
    -H|-w|-o) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
printf '%s %s %s\n' "$method" "$url" "$data" >> "$SB/calls/curl.log"
printf '\n200'
FAKE

    # The entrypoint renders resume times with GNU date -d; a macOS host has it only as gdate.
    if ! date -u -d "@0" '+%Y' >/dev/null 2>&1 && command -v gdate >/dev/null 2>&1; then
        ln -s "$(command -v gdate)" "$dir/fakebin/date" || return 1
    fi
}

# Copies <src> to <dst> with the image's paths moved into the sandbox. The placeholder keeps a
# sandbox under /tmp/ from being rewritten twice.
_sandbox_rewrite() {
    local dir="$1" src="$2" dst="$3" esc
    esc=$(printf '%s' "$dir" | sed 's/[&|\\]/\\&/g')
    mkdir -p "$(dirname "$dst")" || return 1
    sed -e 's|/usr/local/share/choruskube/system_prompt\.md|@@AGENT_RUN_SANDBOX@@/share/system_prompt.md|g' \
        -e 's|/usr/local/lib/choruskube/|@@AGENT_RUN_SANDBOX@@/lib/|g' \
        -e 's|/usr/local/bin/|@@AGENT_RUN_SANDBOX@@/bin/|g' \
        -e 's|/workspace|@@AGENT_RUN_SANDBOX@@/workspace|g' \
        -e 's|/tmp/|@@AGENT_RUN_SANDBOX@@/tmp/|g' \
        -e "s|@@AGENT_RUN_SANDBOX@@|$esc|g" \
        "$src" > "$dst" || return 1
    chmod +x "$dst"
}

# sandbox_install <dir>: the entrypoint and the claude-code image's scripts, from this checkout.
sandbox_install() {
    local dir="$1" src="$AGENT_RUN_SANDBOX_IMAGES" entry f rel
    entry="$src/agent-base/entrypoint.sh"
    [ -f "$entry" ] || entry="$src/claude-code/entrypoint.sh"
    _sandbox_rewrite "$dir" "$entry" "$dir/bin/entrypoint.sh" || return 1
    for f in quota-lib.sh repo-session-lib.sh; do
        _sandbox_rewrite "$dir" "$src/claude-code/$f" "$dir/bin/$f" || return 1
    done
    if [ -f "$src/claude-code/agent-runtime-claude-code" ]; then
        _sandbox_rewrite "$dir" "$src/claude-code/agent-runtime-claude-code" "$dir/bin/agent-runtime-claude-code" || return 1
    fi
    # The image puts repo-session/ under /usr/local/lib/choruskube/, where the lib looks for it.
    while IFS= read -r rel; do
        rel="${rel#./}"
        _sandbox_rewrite "$dir" "$src/claude-code/repo-session/$rel" "$dir/lib/repo-session/$rel" || return 1
    done < <(cd "$src/claude-code/repo-session" && find . -type f)
}

# Prints a quota message whose reset is <offset> seconds from now, and writes the instant it
# names to <dir>/scenario/resume-at.{rfc3339,hhmm}. Inverse of quota_reset_at's arithmetic.
_sandbox_quota_message() {
    local dir="$1" now target hh mm h12 mer reset
    now=$(date -u +%s)
    target=$((now + $2))
    hh=$(( (target % 86400) / 3600 ))
    mm=$(( (target % 3600) / 60 ))
    reset=$((target - target % 60))
    perl -MPOSIX -e 'print strftime("%Y-%m-%dT%H:%M:%SZ", gmtime($ARGV[0]))' "$reset" \
        > "$dir/scenario/resume-at.rfc3339" || return 1
    printf '%02d:%02d UTC' "$hh" "$mm" > "$dir/scenario/resume-at.hhmm"
    mer=am
    h12=$hh
    [ "$hh" -ge 12 ] && mer=pm
    if [ "$hh" -eq 0 ]; then
        h12=12
    elif [ "$hh" -gt 12 ]; then
        h12=$((hh - 12))
    fi
    printf "You've hit your session limit · resets %d:%02d%s (UTC)" "$h12" "$mm" "$mer"
}

# Copies <src> to <dst>, replacing {{SB}} and {{QUOTA_MESSAGE}}; a .gz is copied as is.
_sandbox_subst() {
    local dir="$1" src="$2" dst="$3"
    mkdir -p "$(dirname "$dst")" || return 1
    case "$src" in
        *.gz) cp "$src" "$dst" ;;
        *) SANDBOX_SB="$dir" SANDBOX_QM="$(cat "$dir/scenario/quota-message")" \
            perl -pe 's/\{\{SB\}\}/$ENV{SANDBOX_SB}/g; s/\{\{QUOTA_MESSAGE\}\}/$ENV{SANDBOX_QM}/g' \
            "$src" > "$dst" ;;
    esac
}

# sandbox_run <dir> <scenario-dir>: runs the entrypoint once, as a pod would.
sandbox_run() {
    local dir="$1" scenario="$2" rel line pid rc=0 catpid
    local -a envs
    _sandbox_quota_message "$dir" 3600 > "$dir/scenario/quota-message" || return 1
    _sandbox_subst "$dir" "$scenario/config.json" "$dir/workspace/config.json" || return 1
    while IFS= read -r rel; do
        rel="${rel#./}"
        case "$rel" in
            config.json|expected/*) continue ;;
            objects/*) _sandbox_subst "$dir" "$scenario/$rel" "$dir/$rel" || return 1 ;;
            *) _sandbox_subst "$dir" "$scenario/$rel" "$dir/scenario/$rel" || return 1 ;;
        esac
    done < <(cd "$scenario" && find . -type f)

    envs=(HOME="$dir/home" PATH="$dir/fakebin:$dir/bin:$PATH" TMPDIR="$dir/tmp" GIT_CONFIG_NOSYSTEM=1)
    if [ -f "$dir/scenario/env" ]; then
        while IFS= read -r line || [ -n "$line" ]; do
            case "$line" in ''|'#'*) continue ;; esac
            envs+=("$line")
        done < "$dir/scenario/env"
    fi

    # Output goes through a pipe, as in a pod: on Linux /dev/stderr reopens fd 2, and a
    # reopened regular file is truncated by every `> /dev/stderr`.
    mkfifo "$dir/run.fifo" || return 1
    cat "$dir/run.fifo" > "$dir/run.log" &
    catpid=$!
    # Its own process group, so the heartbeat's sleep and any tail it leaves are reaped below.
    # It starts in the workspace, the image's WORKDIR, with only the env a pod would give it.
    (cd "$dir/workspace" && exec env -i "${envs[@]}" perl -e 'setpgrp(0, 0); alarm 120; exec @ARGV or die "exec: $!"' \
        bash "$dir/bin/entrypoint.sh") > "$dir/run.fifo" 2>&1 < /dev/null &
    pid=$!
    wait "$pid" || rc=$?
    kill -KILL -- "-$pid" 2>/dev/null || true
    wait "$catpid" || true
    echo "$rc" > "$dir/calls/exit-code"
}

# sandbox_check <dir>: prints "ok <what>" or "problem <what>" per invariant a recording must
# never capture as expected.
sandbox_check() {
    local dir="$1" n=1 rec
    if [ -s "$dir/calls/unexpected" ]; then
        while IFS= read -r rec; do echo "problem unexpected call: $rec"; done < "$dir/calls/unexpected"
    else
        echo "ok no unexpected call to claude or a tool"
    fi
    while [ -f "$dir/calls/claude/$n.json" ]; do
        rec="$dir/calls/claude/$n"
        if [ -f "$rec.mcp.json" ]; then
            if [ -f "$rec.repos-config.json" ] \
                && jq -e --slurpfile c "$dir/workspace/config.json" '.repos == $c[0].repos' "$rec.repos-config.json" >/dev/null 2>&1; then
                echo "ok claude call $n: the MCP server's --config holds config.json's .repos"
            else
                echo "problem claude call $n: the MCP server's --config is missing or its .repos differs from config.json's"
            fi
        fi
        n=$((n + 1))
    done
}

# sandbox_observe <dir> <out>: what the run did, normalized so it compares across hosts.
sandbox_observe() {
    local dir="$1" out="$2" n rel src
    mkdir -p "$out" || return 1
    cp "$dir/calls/exit-code" "$out/exit-code" || return 1
    n=1
    while [ -f "$dir/calls/claude/$n.json" ]; do
        _sandbox_observe_claude "$dir" "$n" "$out" || return 1
        n=$((n + 1))
    done
    n=1
    while [ -f "$dir/calls/callback/$n.json" ]; do
        _sandbox_observe_callback "$dir" "$n" "$out" || return 1
        n=$((n + 1))
    done
    # In call order, which pins when a parked session is fetched and cleared. Step 5 uploads
    # in find order, which differs by filesystem, so a scenario writes one output file at most.
    if [ -f "$dir/calls/artifact.log" ]; then
        cp "$dir/calls/artifact.log" "$out/artifact-calls" || return 1
    fi
    if [ -f "$dir/calls/workspace-in" ]; then
        cp "$dir/calls/workspace-in" "$out/workspace-in" || return 1
    fi
    if [ -f "$dir/calls/curl.log" ]; then
        cp "$dir/calls/curl.log" "$out/curl-calls" || return 1
    fi
    if [ -d "$dir/calls/uploads" ]; then
        while IFS= read -r rel; do
            rel="${rel#./}"
            src="$dir/calls/uploads/$rel"
            mkdir -p "$(dirname "$out/uploads/$rel")" || return 1
            # A cleared parked bundle is zero bytes, which tar cannot list.
            if [ -s "$src" ] && [ "${rel%.tar.gz}" != "$rel" ]; then
                _sandbox_observe_bundle "$dir" "$src" "$out/uploads/$rel" || return 1
            else
                cp "$src" "$out/uploads/$rel" || return 1
            fi
        done < <(cd "$dir/calls/uploads" && find . -type f | LC_ALL=C sort)
    fi
    LC_ALL=C grep -E '^  ✓ Done: |^Repo session [^ ]+: calls=|^Node cost in this pod ' "$dir/run.log" \
        > "$out/cost-lines" || true
    [ -s "$out/cost-lines" ] || rm -f "$out/cost-lines"
    _sandbox_normalize "$dir" "$out"
}

# An argv element holding a newline (a prompt) goes to its own file, byte for byte, so a
# diff shows the line that changed.
_sandbox_observe_claude() {
    local dir="$1" n="$2" out="$3" rec="$1/calls/claude/$2" i
    for i in $(jq -r '.argv | to_entries[] | select(.value | contains("\n")) | .key' "$rec.json"); do
        jq -j --argjson i "$i" '.argv[$i]' "$rec.json" > "$out/claude-$n.arg-$(printf %02d "$i").txt" || return 1
    done
    jq --arg base "claude-$n" '.argv |= (to_entries | map(
        if (.value | contains("\n"))
        then "<see \($base).arg-\(if .key < 10 then "0" else "" end)\(.key).txt>"
        else .value end))' "$rec.json" > "$out/claude-$n.json" || return 1
    if [ -f "$rec.mcp.json" ]; then
        jq '.mcpServers["repo-session"].args |= (. as $a | [range(0; length)
            | if . > 0 and $a[. - 1] == "--config" then "<REPOS_CONFIG>" else $a[.] end])' \
            "$rec.mcp.json" > "$out/claude-$n.mcp.json" || return 1
        if [ -f "$rec.repo-session-system-prompt.md" ]; then
            cp "$rec.repo-session-system-prompt.md" "$out/claude-$n.repo-session-system-prompt.md" || return 1
        else
            echo "(no --system-prompt-file when claude started)" > "$out/claude-$n.repo-session-system-prompt.md"
        fi
    fi
    if [ -f "$rec.repo-state.json" ]; then
        cp "$rec.repo-state.json" "$out/claude-$n.repo-state.json" || return 1
        cp "$rec.repo-transcripts" "$out/claude-$n.repo-transcripts" || return 1
    fi
}

# Each line of the scenario's ignore file is a jq path, deleted, or, when it holds `|=`, an
# update filter applied as written.
_sandbox_observe_callback() {
    local dir="$1" n="$2" out="$3" filter="." line
    if [ -f "$dir/scenario/ignore" ]; then
        while IFS= read -r line || [ -n "$line" ]; do
            case "$line" in
                ''|'#'*) ;;
                *'|='*) filter="$filter | $line" ;;
                *) filter="$filter | del($line)" ;;
            esac
        done < "$dir/scenario/ignore"
    fi
    jq "$filter" "$dir/calls/callback/$n.json" > "$dir/tmp/callback-$n.json" || return 1
    if jq -e '(.result | type) == "string"' "$dir/tmp/callback-$n.json" >/dev/null; then
        jq -j '.result' "$dir/tmp/callback-$n.json" > "$out/callback-$n.result.txt" || return 1
        jq --arg f "callback-$n.result.txt" '.result = "<see \($f)>"' "$dir/tmp/callback-$n.json" \
            > "$out/callback-$n.json" || return 1
    else
        cp "$dir/tmp/callback-$n.json" "$out/callback-$n.json" || return 1
    fi
}

# A parked bundle: its sorted member list, and each member file's content.
_sandbox_observe_bundle() {
    local dir="$1" src="$2" dst="$3" x rel
    tar -tzf "$src" | LC_ALL=C sort > "$dst.members" || return 1
    x=$(mktemp -d "$dir/tmp/bundle.XXXXXX") || return 1
    tar -xzf "$src" -C "$x" || return 1
    while IFS= read -r rel; do
        rel="${rel#./}"
        mkdir -p "$(dirname "$dst.d/$rel")" && cp "$x/$rel" "$dst.d/$rel" || return 1
    done < <(cd "$x" && find . -type f | LC_ALL=C sort)
    rm -rf "$x"
}

# sandbox_log <dir>: the entrypoint's output, normalized as the observations are.
sandbox_log() {
    local dir="$1" d
    [ -f "$dir/run.log" ] || return 0
    d=$(mktemp -d "$dir/tmp/log.XXXXXX") || return 1
    cp "$dir/run.log" "$d/run.log" && _sandbox_normalize "$dir" "$d" && cat "$d/run.log"
    rm -rf "$d"
}

# Replaces what differs per host and per run with placeholders, in every file under <out>.
_sandbox_normalize() {
    local dir="$1" out="$2" f job="" oauth=""
    if [ -f "$dir/scenario/env" ]; then
        job=$(awk '/^JOB_SECRET=/ { sub(/^[^=]*=/, ""); print; exit }' "$dir/scenario/env") || return 1
        oauth=$(awk '/^CLAUDE_CODE_OAUTH_TOKEN=/ { sub(/^[^=]*=/, ""); print; exit }' "$dir/scenario/env") || return 1
    fi
    while IFS= read -r f; do
        SB_DIR="$dir" \
        SB_ENC="$(printf %s "$dir" | LC_ALL=C tr -c A-Za-z0-9 -)" \
        SB_QM="$(cat "$dir/scenario/quota-message")" \
        SB_RFC="$(cat "$dir/scenario/resume-at.rfc3339")" \
        SB_HHMM="$(cat "$dir/scenario/resume-at.hhmm")" \
        SB_JOB="$job" \
        SB_OAUTH="$oauth" \
        SB_GH="$SANDBOX_GITHUB_TOKEN" \
        perl -0777 -pi -e '
            sub lit { my ($v, $to) = @_; s/\Q$v\E/$to/g if length $v; }
            lit($ENV{SB_QM}, "<QUOTA_MESSAGE>");
            lit("$ENV{SB_DIR}/tmp/agent-progress/repo-sessions", "<RS_DIR>");
            lit("$ENV{SB_DIR}/tmp/repo-sessions", "<RS_DIR>");
            lit($ENV{SB_DIR}, "<SB>");
            lit($ENV{SB_ENC}, "<SB-ENC>");
            lit($ENV{SB_JOB}, "<JOB_SECRET>");
            lit($ENV{SB_OAUTH}, "<CLAUDE_CODE_OAUTH_TOKEN>");
            lit($ENV{SB_GH}, "<GITHUB_TOKEN>");
            lit($ENV{SB_RFC}, "<RESUME_AT>");
            lit($ENV{SB_HHMM}, "<RESUME_AT>");
        ' "$f" || return 1
    done < <(find "$out" -type f)
}
