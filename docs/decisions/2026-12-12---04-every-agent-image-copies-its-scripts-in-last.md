# Every agent image copies its scripts in as its last layer

**Status:** current

## Context

An image's layers form a chain: a layer's cache key includes every layer before it, so changing one rebuilds every
layer after it. A rebuilt layer gets a new digest even when its content is unchanged (file times, freshly resolved
packages), and a registry stores it again.

The agent scripts — the driver and its tools in `agent-base`, the Claude adapter in `claude-code` — were copied in
beneath everything built on them: the CLI install, and in `choruskube-dev` the JDK, Go, Playwright and the warmed
Gradle, Go and npm caches. The scripts change several times a day; the layers above them change a few times a month.
So each script commit rebuilt about 1.8 GiB of `choruskube-dev` — in one day, six of its seven builds started at a
script `COPY` of a few KB — and every image elsewhere built `FROM claude-code` rebuilt its whole toolchain on its next
build, because its base digest had moved.

## Decision

**Each agent Dockerfile splits into a base that changes rarely and a files image, built `FROM scratch`, that every
final image copies in last:**

| image | is |
|---|---|
| `agent-base-files` | the driver and its tools |
| `agent-base` | the system they run on; the last stage, so a plain `docker build` still produces it |
| `claude-code-files` | `agent-base-files` plus the Claude adapter |
| `claude-code-base` | `agent-base` plus the CLI, its settings and the skills |
| `claude-code` | `claude-code-base`, then `claude-code-files`; the last stage |
| `choruskube-dev` | `claude-code-base`, the toolchain, then `claude-code-files` |

All six are published. An image elsewhere that adds layers to the agent builds `FROM claude-code-base`, copies
`claude-code-files` last, pins both by digest, and is stale when either moves. A script change then costs one layer of
a few KB in each image.

**A files image writes only root-owned paths under `/usr/local`.** Copying an image onto a base gives each directory in
it the copied image's owner and mode, whether by a plain `COPY --from` or `COPY --link` (checked with `docker build`):
a files image holding a path under `$HOME` would create `/home` and `/home/agent` in it, and copying it would change
their owner in every agent image. So the skills, which live under `$HOME`, stay in `claude-code-base`; they change far
less often than the scripts.

**The heavy-tool shim links stay in `agent-base`**, pointing at `heavy-job-shim`, which arrives with the files. They
dangle in `agent-base` alone. No build step reaches one, because the adapter adds their directory to `PATH` only at
run time.

## Consequences

- `agent-base` no longer holds the driver, and `claude-code-base` cannot run a node: both are bases, complete only
  with their files copied in.
- `agent-images/agent-base/test/test-image-layout.sh` pins the stage order, that a files stage writes only `/usr/local`
  paths without `--chown`, and that the files are the last layer of `claude-code` and `choruskube-dev`.
- The Go warm-up in `choruskube-dev` still copies the orchestrator and worker sources, so a source change there still
  rebuilds it and the layers after it.

## Rejected alternatives

- **Building the agent images less often** (a debounce or a path filter): fewer rebuilds at the same cost each, and a
  script fix reaches agents later.
- **`COPY --link` alone.** It lets a linked layer survive a change below it; it does not spare the layers after a
  changed one.
- **Copying the scripts out of the complete `claude-code` image** (`COPY --from=claude-code /usr/local/ /usr/local/`):
  no new images, but an image elsewhere would copy whatever the base itself put under `/usr/local`, and depend on the
  directory layout rather than on an image that is only the files.
