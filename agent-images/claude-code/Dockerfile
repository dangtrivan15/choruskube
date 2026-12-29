# agent-images/claude-code/Dockerfile
# claude-code-files (agent-base-files plus this adapter) changes several times a day; claude-code-base
# (agent-base plus the CLI, its settings and the skills) rarely does. claude-code is the two, files last.
# A plain `docker build` builds the last stage, falling back to the published agent-base and
# agent-base-files, which can predate this commit's tools; docker-bake.hcl binds both to its targets.
ARG AGENT_BASE_IMAGE=registry.choruskube.com/agent-base:latest
ARG AGENT_BASE_FILES_IMAGE=registry.choruskube.com/agent-base-files:latest

FROM ${AGENT_BASE_FILES_IMAGE} AS claude-code-files

# The adapter sources quota-lib.sh and repo-session-lib.sh from its own directory, so they stay beside it.
COPY --chmod=0755 quota-lib.sh /usr/local/bin/quota-lib.sh
COPY --chmod=0755 repo-session-lib.sh /usr/local/bin/repo-session-lib.sh
COPY --chmod=0755 agent-runtime-claude-code /usr/local/bin/agent-runtime-claude-code

# The ask_repos MCP server, its runner and the repo-session prompt; repo-session-lib.sh
# points mcp.json and the system prompt at these paths.
COPY repo-session/ /usr/local/lib/choruskube/repo-session/

# The agent's core.hooksPath, set in claude-code-base. The driver's own clone, checkout, rebase and fetch
# run this directory's hooks too: only pre-commit, which none of them runs, may live here.
COPY --chmod=0755 git-hooks/pre-commit /usr/local/lib/choruskube/git-hooks/pre-commit

FROM ${AGENT_BASE_IMAGE} AS claude-code-base

USER root

# Install Claude Code via npm.
# Pinned: agent semantics change between patch releases in ways that alter run
# outcomes — 2.1.182 capped how long `claude -p` waits for background subagents,
# and 2.1.198 made subagents run in the background by default. An unpinned
# install adopts those on any rebuild, with no change in this repo. Bump
# deliberately and re-run scripts/oss-smoke.sh and
# agent-images/claude-code/test/live/repo-sessions-live.sh. This pin also decides
# which model the `deep` and `fast` tiers resolve to.
# Not below 2.1.281: before it, a session with telemetry off, as the ENV below makes it, reads
# a repo's CLAUDE.md only, so a repo that keeps its rules in AGENTS.md would give the agent none.
ARG CLAUDE_CODE_VERSION=2.1.281
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

# Disable telemetry, update checks, and other non-essential network traffic.
# Set via ENV (not settings.json) so it applies to all processes in the container.
ENV CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1

# Without this, --add-dir grants filesystem access only; CLAUDE.md in the added
# directory is not loaded. Skills and subagents are discovered either way.
ENV CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1

# `claude -p` waits for background subagents because their output is part of the
# final result, but that wait is capped at 10 minutes by default — past the cap
# the process exits and the entrypoint reports whatever it has. A node's real
# deadline is the Temporal activity timeout, which the heartbeat loop already
# feeds from stream progress, so wait without a separate limit here.
ENV CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0

# Subagent turns do not count against --max-turns, so each extra nesting level is
# unbudgeted work. The CLI default rose from 1 to 3 in 2.1.219; hold it at 1.
ENV CLAUDE_CODE_MAX_SUBAGENT_SPAWN_DEPTH=1

# Create ~/.claude/skills/ with agent ownership BEFORE switching to USER 1000.
# chown -R ensures directories (not just files) are writable by uid 1000 at runtime.
RUN mkdir -p /home/agent/.claude/skills \
    && chown -R agent:agent /home/agent/.claude

# Every agent commit runs git-hooks/pre-commit, which claude-code-files ships. In the image's $HOME, so
# the session loop's snapshot restores it for every node; /etc/gitconfig would also reach root's git.
RUN git config --file /home/agent/.gitconfig core.hooksPath /usr/local/lib/choruskube/git-hooks \
    && chown agent:agent /home/agent/.gitconfig

# Generic, repo-agnostic skills. Repo-specific skills ship in each repo's own
# .claude/skills/ and are discovered from the workspace clones at runtime.
# Layout must be <name>/SKILL.md with YAML frontmatter, or they are not loaded.
COPY --chown=agent:agent skills/ /home/agent/.claude/skills/

USER 1000
WORKDIR /workspace

FROM claude-code-base AS claude-code

# Last, here and in every image built on claude-code-base: a changed layer rebuilds every layer after it.
COPY --from=claude-code-files / /
