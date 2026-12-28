#!/bin/bash
# repo-session-lib.sh — helpers for the entrypoint's repo_sessions mode; sourced, never run.
# No `set -euo pipefail`: options set in a sourced file change the caller's shell.

# Where the image puts these files; tests point them at the source tree after sourcing.
REPO_SESSION_SERVER=/usr/local/lib/choruskube/repo-session/server.mjs
REPO_SESSION_PROMPT=/usr/local/lib/choruskube/repo-session/prompt.md
REPO_SESSION_BASE_PROMPT=/usr/local/share/choruskube/system_prompt.md
REPO_SESSION_CONFIG=/workspace/config.json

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

repo_sessions_cwd() {
    if [ "$1" = "one" ]; then
        printf '%s' "$2" | jq -r '.[0].local_path'
    else
        echo /workspace/repo
    fi
}

# Must match Claude Code's encoding of a cwd, or a restored transcript is never resumed.
# Claude Code hashes encodings over 200 characters; /workspace/repo/<name> stays below that,
# since GitHub caps a repo name at 100.
repo_sessions_project_dir() {
    printf '%s/.claude/projects/%s\n' "$HOME" "$(printf '%s' "$1" | LC_ALL=C tr -c 'A-Za-z0-9' '-')"
}

# The template prompts point at this section by its heading, "Repository workspace".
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
settings, hooks and rules (CLAUDE.md or AGENTS.md, .claude/) apply, as they would for a
developer working in it.

**Subagents in a worktree.** When a subagent works in a git worktree you created, such as a story run's Task
worktree, pass the worktree's absolute path as the Agent tool's `cwd`. Do not use its `isolation: "worktree"`: that
makes a branch of its own from origin's default branch, not from your current branch.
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
  tools are blocked for you under /workspace/repo and /workspace/worktrees.
- **Independent repositories go in one call.** Send their requests together
  in one `ask_repos` call, which runs them in parallel. When one repository's
  change depends on another's, send them in order, one call after the other.
- **Make each instruction self-contained.** A session cannot see this
  conversation, so give it everything it needs, including any paths under
  /workspace/in it should read.
- **Choose each request's `model`:** `fast` for quick lookups and mechanical work,
  `deep` for harder questions and work that needs judgment.
- **Questions come back as answers.** A session that needs input ends its answer
  with a question; reply with another `ask_repos` call to that repository.
- **Never start `claude` yourself**, through Bash or any other way.
- **This node's outputs stay with you.** Writing /workspace/out, calling
  `report-result` and using `artifact` happen here, never in a repository session.
EOF
            ;;
    esac
}

# A permission rule's absolute path is written `//abs/path` (one `/` is relative to the
# settings file); server.mjs's settingsFor must use the same form.
repo_sessions_root_settings() {
    if [ "$1" = "multi" ]; then
        printf '%s\n' '{"permissions":{"deny":["Edit(//workspace/repo/**)","Write(//workspace/repo/**)","NotebookEdit(//workspace/repo/**)","Edit(//workspace/worktrees/**)","Write(//workspace/worktrees/**)","NotebookEdit(//workspace/worktrees/**)","Bash(claude:*)"]}}'
    else
        printf '%s\n' '{}'
    fi
}

# deep and fast are the adapter's models for the two tiers, which the server maps ask_repos's
# `model` through; both are required.
# An empty model or effort is left out, so the server falls back to claude's own default.
# timeout is ExecutorType.ai's cap on a node's timeout, in ms, so Temporal's deadline, not
# this, ends a long call; test-repo-session-lib.sh holds the two equal.
# The base URL goes in args, even empty, so the server refuses to start without one: Claude Code
# strips the OAuth token from an MCP server's env, and the server must not rely on inheriting the rest.
repo_sessions_write_mcp_config() {
    local dir="$1" turns="$2" model="$3" effort="$4" deep="$5" fast="$6"
    jq -n --arg server "$REPO_SESSION_SERVER" --arg config "$REPO_SESSION_CONFIG" --arg dir "$dir" \
        --arg turns "$turns" --arg model "$model" --arg effort "$effort" --arg deep "$deep" --arg fast "$fast" --arg base "${ANTHROPIC_BASE_URL:-}" \
        '{mcpServers: {"repo-session": {
            command: "node",
            args: ([$server, "--config", $config, "--state-dir", $dir, "--max-turns", $turns]
                + (if $model == "" then [] else ["--model", $model] end)
                + (if $effort == "" then [] else ["--effort", $effort] end)
                + ["--deep-model", $deep, "--fast-model", $fast]
                + ["--system-prompt-file", ($dir + "/repo-session-system-prompt.md")]
                + ["--anthropic-base-url", $base]),
            timeout: 86400000
        }}}' > "$dir/mcp.json"
}

# The base names the mounted config; a warm pod's later node runs on the copy CHORUSKUBE_CONFIG names.
repo_sessions_write_system_prompt() {
    local out="$1/repo-session-system-prompt.md" mounted=/workspace/config.json base
    base=$(cat "$REPO_SESSION_BASE_PROMPT" && printf x) || return 1
    base="${base%x}"
    printf '%s' "${base//"$mounted"/${CHORUSKUBE_CONFIG:-$mounted}}" > "$out" \
        && printf '\n' >> "$out" \
        && cat "$REPO_SESSION_PROMPT" >> "$out"
}

# "pid ppid pgid" per process: /proc where it exists (the image has no ps), else ps.
_repo_sessions_proc_table() {
    local f stat
    if [ -d /proc/self ]; then
        for f in /proc/[0-9]*/stat; do
            read -r stat < "$f" 2>/dev/null || continue
            # The name field may hold spaces and parens, so fields count from the last ')'.
            # shellcheck disable=SC2086
            set -- ${stat##*) }
            printf '%s %s %s\n' "${f//[!0-9]/}" "$2" "$3"
        done
    else
        ps -A -o pid=,ppid=,pgid= 2>/dev/null
    fi
}

# Every member of the given groups and every process below one, whatever its group: Claude
# Code runs each Bash job in a group of its own, which a signal to the session's group misses.
_repo_sessions_group_tree() {
    _repo_sessions_proc_table | awk -v groups=" $* " '
        { pid[NR] = $1; ppid[NR] = $2; if (index(groups, " " $3 " ")) keep[$1] = 1 }
        END {
            do {
                grew = 0
                for (i = 1; i <= NR; i++) if (!(pid[i] in keep) && (ppid[i] in keep)) { keep[pid[i]] = 1; grew = 1 }
            } while (grew)
            for (p in keep) print p
        }'
}

repo_sessions_stop_all() {
    local state="$1/state.json" raw pids="" pid alive i own tree
    [ -f "$state" ] || return 0
    raw=$(jq -r '(.active // {}) | to_entries[] | .value' "$state" 2>/dev/null) || return 0
    # A pid of 0, 1 or the caller's own group would signal the entrypoint or every
    # process the user owns, so only plain integers above 1 outside that group pass.
    # awk reads the whole table: an early exit would end the writer with SIGPIPE under the
    # caller's pipefail and throw away the group it found.
    own=$(_repo_sessions_proc_table | awk -v me="$$" '$1 == me { print $3 }') || own=""
    while IFS= read -r pid; do
        case "$pid" in ''|*[!0-9]*) continue ;; esac
        [ "$pid" -gt 1 ] && [ "$pid" != "$own" ] && pids="$pids $pid"
    done <<< "$raw"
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
    # Listed before the kill: once a session dies, its Bash jobs move to init, out of reach.
    # shellcheck disable=SC2086
    tree=$(_repo_sessions_group_tree $pids) || tree=""
    for pid in $pids; do
        kill -KILL -- "-$pid" 2>/dev/null || true
    done
    for pid in $tree; do
        [ "$pid" = "$$" ] || kill -KILL "$pid" 2>/dev/null || true
    done
    return 0
}

# $3, an ISO-8601 instant, counts only the calls started at or after it: after a quota resume,
# state.json still holds the calls of the pods before this one, whose root cost is not here.
repo_sessions_cost_summary() {
    local state="$1/state.json" root="${2:-0}" since="${3:-}" repo_total=0
    local calls='def calls: [(.value | objects | .calls | arrays)[] | objects
        | select($since == "" or (.startedAt // "") >= $since)];'
    if [ -f "$state" ]; then
        jq -r --arg since "$since" "$calls"'
            (.repos // {}) | to_entries[] | calls as $c
            | "\(.key) \($c | length) \([$c[].turns // 0] | add // 0) \([$c[].costUsd // 0] | add // 0)"' \
            "$state" 2>/dev/null | while read -r name n turns cost; do
            awk -v n="$name" -v c="$n" -v t="$turns" -v x="$cost" \
                'BEGIN { printf "Repo session %s: calls=%d turns=%d cost=$%.2f\n", n, c, t, x }'
        done || true
        repo_total=$(jq -r --arg since "$since" "$calls"'
            [(.repos // {}) | to_entries[] | calls[] | .costUsd // 0] | add // 0' "$state" 2>/dev/null) || repo_total=0
    fi
    awk -v r="$root" -v s="${repo_total:-0}" \
        'BEGIN { printf "Node cost in this pod (root + repo sessions): $%.2f\n", r + s }'
}

# Only a reset later than now counts: a state.json restored from an earlier park still
# carries past ones, which would park the node again at once.
repo_sessions_quota_reset_at() {
    local state="$1/state.json" now="${2:-$(date +%s)}" at
    [ -f "$state" ] || return 1
    at=$(jq -r --argjson now "$now" '
        [(.repos // {}) | .[]? | objects | (.calls // []) | .[]? | objects
         | .quotaResetAt | numbers | select(. > $now)] | max // empty | floor' "$state" 2>/dev/null) || return 1
    [ -n "$at" ] || return 1
    printf '%s\n' "$at"
}

_repo_sessions_component() {
    case "$1" in ''|.|..|*/*) return 1 ;; esac
}

# Admits only the names repo_sessions_park_bundle writes; any other member, '..' and
# absolute paths among them, could land outside the restore's own directory.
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

# redact_transcript (quota-lib.sh) reads the unexported GITHUB_TOKEN_FOR_REDACTION from
# this shell, so this runs in-process; a script would miss that token's exact-value scrub.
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
    local src rows name local_path sid members packed=""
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
                continue
            fi
            packed="$packed$name"$'\n'
        done <<< "$rows"
        # A session id with no transcript beside it costs the next pod a failed --resume.
        if [ -f "$work/state.json" ]; then
            jq --arg packed "$packed" '($packed | split("\n")) as $p
                | .repos |= with_entries(.key as $k | if any($p[]; . == $k) or (.value | type) != "object"
                    then . else .value.sessionId = null end)' "$work/state.json" > "$work/state.json.tmp" \
                && mv "$work/state.json.tmp" "$work/state.json" \
                || echo "WARNING: could not clear the unparked repo sessions in $state; their resume will fail once" >&2
        fi
    fi
    [ -d "$work/repos" ] && members+=(repos)
    # COPYFILE_DISABLE: macOS tar otherwise adds ._ members, which the restore refuses.
    if ! COPYFILE_DISABLE=1 tar -czf "$out" -C "$work" "${members[@]}"; then
        echo "WARNING: could not write the session bundle $out" >&2
        return 1
    fi
}

# $4 is the root's session id: a bundle without that session's transcript restores nothing.
repo_sessions_restore_bundle() {
    local work rc=0
    work=$(umask 077 && mktemp -d "${TMPDIR:-/tmp}/session-bundle.XXXXXX") || return 1
    _repo_sessions_unpack "$work" "$@" || rc=1
    rm -rf "$work"
    return "$rc"
}

_repo_sessions_unpack() {
    local work="$1" tgz="$2" root_cwd="$3" state_dir="$4" root_id="$5"
    local listing member f d name local_path dest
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
    # Checked before anything is copied: another session's bundle must leave no state behind.
    if ! _repo_sessions_component "$root_id" || [ ! -f "$work/root/$root_id.jsonl" ]; then
        echo "WARNING: the parked session bundle has no transcript for root session '$root_id'" >&2
        return 1
    fi
    dest=$(repo_sessions_project_dir "$root_cwd")
    { mkdir -p "$dest" && cp "$work/root/$root_id.jsonl" "$dest/"; } || return 1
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
