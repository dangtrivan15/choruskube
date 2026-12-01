#!/bin/bash
# repo-session-lib.sh — helpers for the entrypoint's repo_sessions mode, where each
# repository gets its own Claude Code session started in that repository's root.
#
# Sourced by entrypoint.sh and by test/test-repo-session-lib.sh. Not executable on
# its own; there is no main.
#
# No `set -euo pipefail` here: shell options set in a sourced file apply to the
# caller's shell. Functions return non-zero on failure so callers can act on it.

# Where the image puts these files; tests point them at the source tree after sourcing.
REPO_SESSION_SERVER=/usr/local/lib/choruskube/repo-session/server.mjs
REPO_SESSION_PROMPT=/usr/local/lib/choruskube/repo-session/prompt.md
REPO_SESSION_BASE_PROMPT=/usr/local/share/choruskube/system_prompt.md
REPO_SESSION_CONFIG=/workspace/config.json

# repo_sessions_mode <repo_sessions_flag> <repos_json>
#
# Echoes `off` (flag not "true", or no repos), `one` or `multi`.
repo_sessions_mode() {
    local flag="$1" repos="$2" count
    if [ "$flag" != "true" ] || [ -z "$repos" ] || [ "$repos" = "null" ]; then
        echo off
        return 0
    fi
    count=$(printf '%s' "$repos" | jq 'length' 2>/dev/null) || count=0
    case "$count" in
        0) echo off ;;
        1) echo one ;;
        *) echo multi ;;
    esac
}

# repo_sessions_cwd <mode> <repos_json>
#
# Echoes the root session's working directory: the repo's own root for `one`,
# /workspace/repo otherwise.
repo_sessions_cwd() {
    if [ "$1" = "one" ]; then
        printf '%s' "$2" | jq -r '.[0].local_path'
    else
        echo /workspace/repo
    fi
}

# repo_sessions_project_dir <cwd>
#
# Echoes the directory Claude Code keeps a cwd's session transcripts in. Claude maps
# every character outside [A-Za-z0-9] to '-', and hashes encodings over 200 characters,
# which /workspace/repo/<name> never reaches (GitHub names are at most 100).
repo_sessions_project_dir() {
    printf '%s/.claude/projects/%s\n' "$HOME" "$(printf '%s' "$1" | LC_ALL=C tr -c 'A-Za-z0-9' '-')"
}

# repo_sessions_system_prompt_section <mode> <repos_json>
#
# Echoes the root's "## Repository workspace" section; nothing for `off`.
repo_sessions_system_prompt_section() {
    local mode="$1" repos="$2" name local_path list
    case "$mode" in
        one)
            name=$(printf '%s' "$repos" | jq -r '.[0].name') || return 1
            local_path=$(printf '%s' "$repos" | jq -r '.[0].local_path') || return 1
            printf '## Repository workspace\n'
            printf 'This run works in one repository, `%s`, cloned at %s.\n' "$name" "$local_path"
            cat <<'EOF'
Your working directory is that repository's root, so its own
settings, hooks and rules (CLAUDE.md, .claude/) apply, as they would for a
developer working in it.
EOF
            ;;
        multi)
            list=$(printf '%s' "$repos" | jq -r '.[] | "- `\(.name)` at \(.local_path)"') || return 1
            printf '## Repository workspace\n'
            printf 'This run spans several repositories, each cloned under /workspace/repo/:\n%s\n\n' "$list"
            cat <<'EOF'
Your working directory is /workspace/repo, which is not itself a git repository.
Each repository has its own Claude Code session, started in that repository's
root so its settings, hooks and rules apply. You coordinate them with the
`ask_repos` tool.

- **Reads may cross repositories.** Use Read, Grep and Glob, and read-only
  `git log`, `git diff`, `git show` and `git status`, on any repository directly.
- **Changes go through `ask_repos`.** Edits, builds, tests, `git commit`,
  `git push` and `gh` happen only in the owning repository's session. The edit
  tools are blocked for you under /workspace/repo.
- **Independent repositories go in one call.** Send their requests together
  in one `ask_repos` call, which runs them in parallel. When one repository's
  change depends on another's, send them in order, one call after the other.
- **Make each instruction self-contained.** A session cannot see this
  conversation, so give it everything it needs, including any paths under
  /workspace/in it should read.
- **Choose each request's `model`:** `sonnet` for mechanical work, `opus` for work
  that needs judgment.
- **Questions come back as answers.** A session that needs input ends its answer
  with a question; reply with another `ask_repos` call to that repository.
- **Never start `claude` yourself**, through Bash or any other way.
- **This node's outputs stay with you.** Writing /workspace/out, calling
  `report-result` and using `artifact` happen here, never in a repository session.
EOF
            ;;
    esac
}

# repo_sessions_root_settings <mode>
#
# Echoes the root's --settings JSON. Absolute paths in permission rules are written
# `//abs/path`; server.mjs's settingsFor must use the same form for each repo session.
repo_sessions_root_settings() {
    if [ "$1" = "multi" ]; then
        printf '%s\n' '{"permissions":{"deny":["Edit(//workspace/repo/**)","Write(//workspace/repo/**)","NotebookEdit(//workspace/repo/**)","Bash(claude:*)"]}}'
    else
        printf '%s\n' '{}'
    fi
}

# repo_sessions_write_mcp_config <state_dir> <max_turns> <model> <effort>
#
# Writes <state_dir>/mcp.json registering the repo-session server. An empty model
# or effort is left out, so the server uses claude's own default.
repo_sessions_write_mcp_config() {
    local dir="$1" turns="$2" model="$3" effort="$4"
    jq -n --arg server "$REPO_SESSION_SERVER" --arg config "$REPO_SESSION_CONFIG" --arg dir "$dir" \
        --arg turns "$turns" --arg model "$model" --arg effort "$effort" \
        '{mcpServers: {"repo-session": {
            command: "node",
            args: ([$server, "--config", $config, "--state-dir", $dir, "--max-turns", $turns]
                + (if $model == "" then [] else ["--model", $model] end)
                + (if $effort == "" then [] else ["--effort", $effort] end)
                + ["--system-prompt-file", ($dir + "/repo-session-system-prompt.md")]),
            timeout: 86400000
        }}}' > "$dir/mcp.json"
}

# repo_sessions_write_system_prompt <state_dir>
#
# Writes <state_dir>/repo-session-system-prompt.md: the image's base system prompt,
# then the repo-session section. The server fills in {{REPO}} per repository.
repo_sessions_write_system_prompt() {
    local out="$1/repo-session-system-prompt.md"
    cat "$REPO_SESSION_BASE_PROMPT" > "$out" \
        && printf '\n' >> "$out" \
        && cat "$REPO_SESSION_PROMPT" >> "$out"
}

# repo_sessions_stop_all <state_dir>
#
# SIGTERMs every process group recorded in state.json's .active, then SIGKILLs any
# survivor after 5 s. Never fails the caller: missing or malformed state is a no-op.
repo_sessions_stop_all() {
    local state="$1/state.json" raw pids="" pid alive i own
    [ -f "$state" ] || return 0
    raw=$(jq -r '(.active // {}) | to_entries[] | .value' "$state" 2>/dev/null) || return 0
    # A pid of 0, 1 or the caller's own group would signal the entrypoint or every
    # process the user owns, so only plain integers above 1 outside that group pass.
    own=$(ps -o pgid= -p $$ 2>/dev/null | tr -d ' ') || own=""
    for pid in $raw; do
        case "$pid" in ''|*[!0-9]*) continue ;; esac
        [ "$pid" -gt 1 ] && [ "$pid" != "$own" ] && pids="$pids $pid"
    done
    [ -n "$pids" ] || return 0
    for pid in $pids; do
        kill -TERM -- "-$pid" 2>/dev/null || true
    done
    for i in 1 2 3 4 5 6 7 8 9 10; do
        alive=false
        for pid in $pids; do
            kill -0 -- "-$pid" 2>/dev/null && alive=true
        done
        [ "$alive" = true ] || return 0
        sleep 0.5
    done
    for pid in $pids; do
        kill -KILL -- "-$pid" 2>/dev/null || true
    done
    return 0
}

# repo_sessions_cost_summary <state_dir> <root_cost_usd>
#
# One line per repo session, then the node total (root + every repo session call).
repo_sessions_cost_summary() {
    local state="$1/state.json" root="${2:-0}" repo_total=0
    if [ -f "$state" ]; then
        jq -r '(.repos // {}) | to_entries[] |
            "\(.key) \(.value.calls | length) \([.value.calls[].turns // 0] | add // 0) \([.value.calls[].costUsd // 0] | add // 0)"' \
            "$state" 2>/dev/null | while read -r name calls turns cost; do
            awk -v n="$name" -v c="$calls" -v t="$turns" -v x="$cost" \
                'BEGIN { printf "Repo session %s: calls=%d turns=%d cost=$%.2f\n", n, c, t, x }'
        done || true
        repo_total=$(jq -r '[(.repos // {})[].calls[].costUsd // 0] | add // 0' "$state" 2>/dev/null) || repo_total=0
    fi
    awk -v r="$root" -v s="${repo_total:-0}" \
        'BEGIN { printf "Node cost (root + repo sessions): $%.2f\n", r + s }'
}

# repo_sessions_quota_reset_at <state_dir> [now]
#
# Echoes the latest quotaResetAt any repo-session call recorded that is later than
# now (default: the clock); a state.json restored from an earlier park carries past
# ones. Returns 1 when there is none, or the state is missing or malformed.
repo_sessions_quota_reset_at() {
    local state="$1/state.json" now="${2:-$(date +%s)}" at
    [ -f "$state" ] || return 1
    at=$(jq -r --argjson now "$now" '
        [(.repos // {}) | .[]? | objects | (.calls // []) | .[]? | objects
         | .quotaResetAt | numbers | select(. > $now)] | max // empty | floor' "$state" 2>/dev/null) || return 1
    [ -n "$at" ] || return 1
    printf '%s\n' "$at"
}

# _repo_sessions_component <name> — true for one safe path component.
_repo_sessions_component() {
    case "$1" in ''|.|..|*/*) return 1 ;; esac
}

# _repo_sessions_bundle_member_ok <member>
#
# True only for the names repo_sessions_park_bundle writes: root/<file>,
# repos/<name>/<file>, their directories, and state.json. Anything else, including
# '..' and absolute paths, could land outside the restore's own directory.
_repo_sessions_bundle_member_ok() {
    local rest
    case "$1" in
        state.json|root/|repos/) return 0 ;;
        root/*) _repo_sessions_component "${1#root/}" ;;
        repos/*)
            rest="${1#repos/}"
            case "$rest" in
                */) _repo_sessions_component "${rest%/}" ;;
                */*) _repo_sessions_component "${rest%%/*}" && _repo_sessions_component "${rest#*/}" ;;
                *) return 1 ;;
            esac
            ;;
        *) return 1 ;;
    esac
}

# repo_sessions_park_bundle <root_cwd> <root_session_id> <state_dir> <out_tgz>
#
# Writes the .tar.gz a quota park uploads: root/<root id>.jsonl, then
# repos/<name>/<sessionId>.jsonl for each repo whose state.json session id is set and
# whose transcript exists, then state.json. A repo's cwd is its local_path in
# REPOS_JSON. Every transcript goes through redact_transcript (quota-lib.sh), which
# reads GITHUB_TOKEN_FOR_REDACTION from this shell. Returns 1, writing nothing, when
# the root transcript is missing or packing fails.
repo_sessions_park_bundle() {
    local work rc=0
    work=$(umask 077 && mktemp -d "${TMPDIR:-/tmp}/session-bundle.XXXXXX") || return 1
    _repo_sessions_pack "$work" "$@" || rc=1
    rm -rf "$work"
    [ "$rc" -eq 0 ] || rm -f "$4"
    return "$rc"
}

_repo_sessions_pack() {
    local work="$1" root_cwd="$2" root_id="$3" state="$4/state.json" out="$5"
    local src rows name local_path sid members
    src="$(repo_sessions_project_dir "$root_cwd")/$root_id.jsonl"
    if ! _repo_sessions_component "$root_id" || [ ! -f "$src" ]; then
        echo "WARNING: no root transcript at $src; parking without a session" >&2
        return 1
    fi
    { mkdir "$work/root" && redact_transcript "$src" "$work/root/$root_id.jsonl"; } || return 1
    members=(root)
    if [ -f "$state" ]; then
        # The next pod's runner signals every group .active names, and these pids are
        # meaningless there: one could be any live process.
        if jq '.active = {}' "$state" > "$work/state.json" 2>/dev/null; then
            members+=(state.json)
            rows=$(jq -r --argjson repos "${REPOS_JSON:-null}" '
                (.repos // {}) as $s
                | ($repos // [])[]?
                | select((.name | type) == "string" and (.local_path | type) == "string")
                | select(($s[.name].sessionId? | type) == "string")
                | [.name, .local_path, $s[.name].sessionId] | @tsv' "$state" 2>/dev/null) \
                || { echo "WARNING: could not match $state's repo sessions to REPOS_JSON; parking the root session only" >&2; rows=""; }
        else
            rm -f "$work/state.json"
            echo "WARNING: unreadable $state; parking the root session only" >&2
            rows=""
        fi
        while IFS=$'\t' read -r name local_path sid; do
            [ -n "$name" ] || continue
            if ! _repo_sessions_component "$name" || ! _repo_sessions_component "$sid"; then
                echo "WARNING: skipping repo session '$name': unsafe name or session id" >&2
                continue
            fi
            src="$(repo_sessions_project_dir "$local_path")/$sid.jsonl"
            if [ ! -f "$src" ]; then
                echo "WARNING: no transcript for repo session $name at $src; it will start fresh" >&2
                continue
            fi
            if ! { mkdir -p "$work/repos/$name" && redact_transcript "$src" "$work/repos/$name/$sid.jsonl"; }; then
                echo "WARNING: could not redact repo session $name's transcript; it will start fresh" >&2
                rm -rf "${work:?}/repos/$name"
            fi
        done <<< "$rows"
    fi
    [ -d "$work/repos" ] && members+=(repos)
    # COPYFILE_DISABLE: macOS tar otherwise adds ._ members, which the restore refuses.
    if ! COPYFILE_DISABLE=1 tar -czf "$out" -C "$work" "${members[@]}"; then
        echo "WARNING: could not write the session bundle $out" >&2
        return 1
    fi
}

# repo_sessions_restore_bundle <tgz> <root_cwd> <state_dir>
#
# Reverses repo_sessions_park_bundle: root/ into root_cwd's project directory, each
# repos/<name>/ into the project directory of that repo's local_path in REPOS_JSON
# (skipped, with a warning, when this run has no such repo), state.json into
# state_dir. Returns 1 when the archive is unreadable, holds any other member, or
# carries no root transcript.
repo_sessions_restore_bundle() {
    local work rc=0
    work=$(umask 077 && mktemp -d "${TMPDIR:-/tmp}/session-bundle.XXXXXX") || return 1
    _repo_sessions_unpack "$work" "$@" || rc=1
    rm -rf "$work"
    return "$rc"
}

_repo_sessions_unpack() {
    local work="$1" tgz="$2" root_cwd="$3" state_dir="$4"
    local listing member f d name local_path dest restored=0
    listing=$(tar -tzf "$tgz") || { echo "WARNING: the parked session bundle is unreadable" >&2; return 1; }
    while IFS= read -r member; do
        if ! _repo_sessions_bundle_member_ok "$member"; then
            echo "WARNING: the parked session bundle holds an unexpected member '$member'" >&2
            return 1
        fi
    done <<< "$listing"
    tar -xzf "$tgz" -C "$work" || return 1
    # A link would make the copies below read from outside the bundle.
    if [ -n "$(find "$work" ! -type f ! -type d)" ]; then
        echo "WARNING: the parked session bundle holds something other than files and directories" >&2
        return 1
    fi
    dest=$(repo_sessions_project_dir "$root_cwd")
    for f in "$work"/root/*.jsonl; do
        [ -f "$f" ] || continue
        { mkdir -p "$dest" && cp "$f" "$dest/"; } || return 1
        restored=1
    done
    if [ "$restored" -eq 0 ]; then
        echo "WARNING: the parked session bundle has no root transcript" >&2
        return 1
    fi
    for d in "$work"/repos/*/; do
        [ -d "$d" ] || continue
        name=$(basename "$d")
        local_path=$(printf '%s' "${REPOS_JSON:-null}" | jq -r --arg n "$name" \
            'first((. // [])[]? | select(.name == $n) | .local_path | strings) // empty' 2>/dev/null) || local_path=""
        if [ -z "$local_path" ]; then
            echo "WARNING: the parked session bundle names repo $name, which this run does not have; skipping it" >&2
            continue
        fi
        dest=$(repo_sessions_project_dir "$local_path")
        for f in "$d"*.jsonl; do
            [ -f "$f" ] || continue
            { mkdir -p "$dest" && cp "$f" "$dest/"; } || return 1
        done
    done
    if [ -f "$work/state.json" ]; then
        { mkdir -p "$state_dir" && cp "$work/state.json" "$state_dir/state.json"; } || return 1
    fi
}
