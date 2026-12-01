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
