# agent-images/claude-code/Dockerfile
# A bare `docker build` falls back to the published base, which can predate the tools in
# this commit's agent-base; docker-bake.hcl binds the arg to the same-commit target.
ARG AGENT_BASE_IMAGE=registry.choruskube.com/agent-base:latest
FROM ${AGENT_BASE_IMAGE}

USER root

# Install Claude Code via npm.
# Pinned: agent semantics change between patch releases in ways that alter run
# outcomes — 2.1.182 capped how long `claude -p` waits for background subagents,
# and 2.1.198 made subagents run in the background by default. An unpinned
# install adopts those on any rebuild, with no change in this repo. Bump
# deliberately and re-run scripts/oss-smoke.sh and
# agent-images/claude-code/test/live/repo-sessions-live.sh. This pin also decides
# which model the `opus`/`sonnet` aliases in ModelIds.java resolve to.
ARG CLAUDE_CODE_VERSION=2.1.280
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

# Copy entrypoint
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
COPY quota-lib.sh /usr/local/bin/quota-lib.sh
COPY repo-session-lib.sh /usr/local/bin/repo-session-lib.sh
COPY agent-runtime-claude-code /usr/local/bin/agent-runtime-claude-code
RUN chmod +x /usr/local/bin/entrypoint.sh \
    /usr/local/bin/agent-runtime-claude-code \
    /usr/local/bin/quota-lib.sh \
    /usr/local/bin/repo-session-lib.sh

# The ask_repos MCP server, its runner and the repo-session prompt; repo-session-lib.sh
# points mcp.json and the system prompt at these paths.
COPY repo-session/ /usr/local/lib/choruskube/repo-session/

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

# Generic, repo-agnostic skills. Repo-specific skills ship in each repo's own
# .claude/skills/ and are discovered from the workspace clones at runtime.
# Layout must be <name>/SKILL.md with YAML frontmatter, or they are not loaded.
COPY --chown=agent:agent skills/ /home/agent/.claude/skills/

USER 1000
WORKDIR /workspace

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
