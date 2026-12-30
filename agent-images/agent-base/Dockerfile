# agent-images/agent-base/Dockerfile
# agent-base-files is the driver and its tools, which change several times a day; agent-base is the
# system they run on. Each agent image copies the files in as its LAST layer, since a changed layer
# rebuilds every layer after it. A plain `docker build` builds the last stage: keep agent-base last.

# Only root-owned paths under /usr/local: copying this image onto another gives each directory in it
# this image's owner and mode, so a path under $HOME here would change $HOME's owner in every agent image.
FROM scratch AS agent-base-files

# Helper scripts
COPY --chmod=0755 report-result /usr/local/bin/report-result
COPY --chmod=0755 fetch-github-token /usr/local/bin/fetch-github-token
COPY --chmod=0755 check-decision /usr/local/bin/check-decision
COPY --chmod=0755 list-decisions /usr/local/bin/list-decisions
COPY --chmod=0755 send-heartbeat /usr/local/bin/send-heartbeat
COPY --chmod=0755 send-callback /usr/local/bin/send-callback
COPY --chmod=0755 record-base /usr/local/bin/record-base
COPY --chmod=0755 artifact /usr/local/bin/artifact
COPY --chmod=0755 create-proposal /usr/local/bin/create-proposal
COPY --chmod=0755 list-proposals /usr/local/bin/list-proposals
COPY --chmod=0755 register-pr /usr/local/bin/register-pr
COPY --chmod=0755 check-prs /usr/local/bin/check-prs
COPY --chmod=0755 update-proposal /usr/local/bin/update-proposal
COPY --chmod=0755 create-story /usr/local/bin/create-story
COPY --chmod=0755 create-task /usr/local/bin/create-task
COPY --chmod=0755 create-dependency /usr/local/bin/create-dependency
COPY --chmod=0755 create-milestone /usr/local/bin/create-milestone
COPY --chmod=0755 get-roadmap-graph /usr/local/bin/get-roadmap-graph
COPY --chmod=0755 propose-roadmap /usr/local/bin/propose-roadmap
COPY --chmod=0755 update-task-status /usr/local/bin/update-task-status
COPY --chmod=0755 list-story-tasks /usr/local/bin/list-story-tasks
COPY --chmod=0755 story-commit-check /usr/local/bin/story-commit-check
COPY --chmod=0755 run-all-tests /usr/local/bin/run-all-tests
COPY --chmod=0755 plan-maps /usr/local/bin/plan-maps
COPY harvest-junit.js /usr/local/bin/harvest-junit.js
COPY system_prompt.md /usr/local/share/choruskube/system_prompt.md
COPY --chmod=0755 entrypoint.sh /usr/local/bin/entrypoint.sh
COPY --chmod=0755 session-loop /usr/local/bin/session-loop
COPY --chmod=0755 sanitize-clone /usr/local/bin/sanitize-clone
COPY session-tree-lib.sh /usr/local/lib/choruskube/session-tree-lib.sh
COPY --chmod=0755 heavy-job-shim /usr/local/lib/choruskube/heavy-shims/heavy-job-shim

FROM debian:bookworm-slim AS agent-base

# Some networks restrict outbound traffic to 443, so apt has to reach the mirror
# over HTTPS from its very first request. bookworm-slim ships no CA bundle (that is
# what ca-certificates below installs), leaving nothing to verify the mirror against
# on that first fetch, so seed a trust store here to break the cycle. Only this one
# handshake depends on it: apt verifies package integrity via GPG signatures, and the
# ca-certificates package then takes ownership of /etc/ssl/certs. Pinned to alpine's
# multi-arch index digest so amd64 and arm64 builds resolve the same bundle.
COPY --from=alpine:3@sha256:28bd5fe8b56d1bd048e5babf5b10710ebe0bae67db86916198a6eec434943f8b \
    /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

# Install system dependencies
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    jq \
    ripgrep \
    unzip \
    && rm -rf /var/lib/apt/lists/*

# Install Node.js 22 LTS (harvest-junit.js and runtime layers built on this image need Node 20+)
RUN curl -fsSL https://deb.nodesource.com/setup_22.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI (gh)
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
    | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
    | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
    && apt-get update && apt-get install -y --no-install-recommends gh \
    && rm -rf /var/lib/apt/lists/*

# Install Docker CLI (used when template enables DinD sidecar)
RUN install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc \
    && chmod a+r /etc/apt/keyrings/docker.asc \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian bookworm stable" \
        | tee /etc/apt/sources.list.d/docker.list > /dev/null \
    && apt-get update && apt-get install -y --no-install-recommends docker-ce-cli \
    && rm -rf /var/lib/apt/lists/*

# The archcanvas CLI, with which a Plan vendors and validates a repo's architecture map. The checksums
# are the release's SHA256SUMS lines for this version: a bump changes all three together.
ARG ARCHCANVAS_VERSION=0.37.0
RUN case "$(dpkg --print-architecture)" in \
        amd64) asset=archcanvas-linux-x64 sum=7cba39a59ef0422824e14e3a38f69d3effb248f4cb2b91c395d8ebe3193f6586 ;; \
        arm64) asset=archcanvas-linux-arm64 sum=d5822ae179cfd4230b6c41ff6d684fe1a119ca01ebb2391b474f3372df3c92a2 ;; \
        *) echo "no archcanvas build for $(dpkg --print-architecture)" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /usr/local/bin/archcanvas \
        "https://github.com/dangtrivan15/archcanvas/releases/download/v${ARCHCANVAS_VERSION}/${asset}" \
    && echo "${sum}  /usr/local/bin/archcanvas" | sha256sum -c - \
    && chmod 0755 /usr/local/bin/archcanvas \
    && archcanvas version

# Create non-root user
RUN groupadd -g 1000 agent && useradd -u 1000 -g agent -m agent

# Heavy-tool shims: PATH-first symlinks that serialize memory-heavy tools pod-wide. Their target,
# heavy-job-shim, arrives with agent-base-files; the directory joins PATH only at run time.
# util-linux (flock) is Essential in bookworm; the assert fails the build if that changes.
RUN command -v flock \
    && mkdir -p /usr/local/lib/choruskube/heavy-shims \
    && cd /usr/local/lib/choruskube/heavy-shims \
    && for t in go npm yarn pnpm npx pytest mvn tsc vitest jest cargo; do ln -s heavy-job-shim "$t"; done

# Own /workspace before dropping to uid 1000 — the entrypoint (running as the agent) creates
# /workspace/in and /workspace/out at startup. WORKDIR alone creates the dir with
# builder-dependent ownership (root on some buildkit/node combos), making those mkdirs fail
# with "Permission denied".
RUN mkdir -p /workspace && chown agent:agent /workspace

# A pod's nproc is its node's CPU count, not its limit, so glibc lets a long-lived JVM spread over up to
# 8 malloc arenas per node CPU; a Gradle daemon then holds over 1 GiB it has freed but never returns to
# the OS, enough to OOM-kill a Build that runs many Tasks in one pod.
ENV MALLOC_ARENA_MAX=2

USER 1000
WORKDIR /workspace

# Without the session loop a warm pod serves only its first node: it never says hello, so it is never claimed.
ENTRYPOINT ["/usr/local/bin/session-loop"]
