# Multi-repo runs use one Claude Code session per repo

**Status:** current

## Context

A repo's `.claude/settings.json` is its owner's guardrail: permission rules, such as a `deny` on
a secret file or a dangerous command, and hooks that run around a tool call. Claude Code loads that
file only from the session's working folder. `--add-dir` brings in an added folder's CLAUDE.md,
rules, skills and agents (CLAUDE.md through `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD`), but
not its settings.

Every run started in `/workspace/repo`, the folder the clones sit in, even with one repo, and named
each repo with `--add-dir`, so no repo's permissions or hooks applied to any of its work. Started in
a repo root with
`--dangerously-skip-permissions`, as the image runs it, Claude Code 2.1.280 holds that repo's
`deny` rules and fires its hooks. Hooks and permissions matter to every node that works in a repo,
not only to Implement.

## Decision

**In a multi-repo AI node, each repo's work runs in a Claude Code session started in that repo's
root.** The node's own session, the root, works from `/workspace/repo` and coordinates. It reaches
the repos through one MCP tool, `ask_repos`, served by `agent-images/claude-code/repo-session/server.mjs`.
A call names one or more repos with an instruction for each. The server runs one `claude -p` per
repo, in that repo's root and in parallel, and returns each session's final answer, turns and cost.
A repo's session is resumed by ID on its next call, so it keeps its context, and a second call to a
busy repo waits for the first. A session that needs input ends its answer with a question, and the
root answers with another call.

**`ask_repos` is an MCP tool because `claude -p` cannot end while an MCP call runs.** An MCP call
has no background switch. Told to run one in the background, the model wrapped it in a background
subagent, and `-p` waited for that subagent too (the image sets
`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`). The server's MCP timeout is the longest AI node timeout,
so Temporal's activity deadline and heartbeat stay the real limits.

**Every repo session is covered like the root.** Each runs in its own process group. The server
stops them when a call is cancelled or the root exits, and the entrypoint stops any still listed
before it sends the callback. The heartbeat counts the lines of the root's stream and of every repo
session's stream, so a long call doesn't look hung. The pod log shows each session's tool calls
under its repo name, and a cost line per repo. A quota park uploads one bundle holding every
session's redacted transcript and the session state, and a resume restores all of them.

**A `repo_sessions` node flag switches the mode on, and only new template versions set it.** It
travels from the template's node config through the orchestrator and the Worker to `config.json`.
Merging core deploys every image at once, while a run keeps the template version it started with.
Without the gate, an in-flight run's old prompts would send per-repo subagents to edit through the
root, and the root's new deny rules would block them. Without the flag, a node runs as before. With
the flag and one repo, the root starts in that repo's root and no server runs.

**A repo's hooks run with the agent's environment, credentials included.** That gives the repo's
writers nothing they lacked: the agent already runs their code with the same environment, through
the builds, tests and package scripts it runs, and follows their CLAUDE.md. Keeping project
settings out (`--setting-sources user`) would drop the deny rules this mode exists to apply.

**Reads cross repos; changes stay in the owning repo's session.** The root and every session may
read any repo, including read-only `git log`, `diff`, `show` and `status`. Edits, builds, tests,
commits, pushes and `gh` happen only in the owning repo's session. Deny rules enforce this for the
edit tools:
- the root denies `Edit`, `Write` and `NotebookEdit` on `//workspace/repo/**`, and `Bash(claude:*)`;
- each repo session denies the edit tools on every other repo's path.

`//abs/path/**` is the absolute-path form on 2.1.280. A rule can't police all of Bash, so the
prompts cover the rest. The cost is that a repo's read-side rules and read hooks don't cover reads
from another repo's session. A fresh clone rarely holds what read rules protect, such as `.env`
files, because those are gitignored.

**Memory-heavy tools serialize through `PATH` shims.** Parallel sessions are separate processes and
can't see each other's jobs. In `repo_sessions` mode the entrypoint puts
`/usr/local/lib/choruskube/heavy-shims` first on `PATH`, and every `claude` process and its Bash
tool inherit it. Each shim is a link to `agent-images/claude-code/heavy-job-shim`, which runs the
real tool under `flock -o` on one pod-wide lock when the job is heavy:
- `go`, `npm`, `yarn`, `pnpm` and `cargo` when the subcommand builds, tests, runs a script or
  installs (the exact list, aliases included, is in the shim), and a bare `yarn`, which installs;
- `npx`, `npm exec`, `pnpm exec` and `dlx`, and `yarn exec` and `dlx` when what they run is a known
  build or test tool (`playwright`, `vitest`, `jest`, `tsc`, `vite`, `next`, `webpack`, `eslint`,
  `ts-node` or `tsx`), named directly, with `-p`/`--package`, or as the first command of a
  `-c`/`--call` string after any `NAME=value` assignments;
- `pytest`, `mvn`, `tsc`, `vitest` and `jest` always.

The `npx` family doesn't lock otherwise, because it often starts a long-lived process, such as a
project's MCP server (`npx @playwright/mcp`) or a formatter hook, that would hold the lock for its
whole life. A locked job marks its environment (`CHORUSKUBE_HEAVY_JOB_HELD`), so a heavy tool it
starts runs straight through instead of waiting on its own parent. The kernel releases the lock when
the job ends, so a killed job leaves no stale lock. These are not shimmed:
- Gradle, which takes its own lock at the first test task
  ([2026-11-15---02-one-gradle-test-run-at-a-time-per-agent-container](2026-11-15---02-one-gradle-test-run-at-a-time-per-agent-container.md)).
  A lock around the whole build would bring back the nested-build deadlock that entry avoids.
- `node`, which the MCP server runs on.
- `docker`, whose builds run in the DinD sidecar.
- `make` and other generic runners. The heavy tools they call hit their own shims.

**Shims, not a hook that rewrites the command.** A `PreToolUse` hook that wraps `npm test` as
`heavy-job-run 'npm test'` hides the command inside a string, and a repo's `deny` on
`Bash(npm test:*)` stops matching. On 2.1.280 the deny is checked against the rewritten command,
and a hook's `allow` doesn't override a deny. A shim leaves the command as the model wrote it, so
the repo's rules see it. A shim also catches heavy tools that a script calls.

**`agent-images/claude-code/test/live/repo-sessions-live.sh` re-checks these facts against a real
Claude login:** a repo's deny rules in its root, the absolute-path rules, shims serializing two
sessions, `ask_repos` end to end, `-p` waiting for a call it was told to background, and a SIGTERM
to the root leaving no process behind. CI never runs it. Run it whenever the Claude Code pin moves.

## Rejected

- **Per-repo subagents under a root at the parent folder**, as before. A subagent has no
  working-folder option, and a `cd` doesn't change the project root, so a repo's settings never load.
- **Long-lived repo sessions coordinated by Claude Code's cross-session messages** (`claude --bg` or
  tmux). It worked end to end, but N live processes need their own liveness. A peer message also
  counts as information rather than an instruction, so every session needed a delegation clause
  before it would act.
- **Agent teams.** They are not available in `-p` mode.
- **The same per-repo session exposed as a Bash command.** The model can run a Bash call in the
  background, and `-p` exits while it runs: it exited at 16 s with a 45 s command still running.
  Bash calls are also capped at 10 minutes, and raising the cap lets every hung command run to the
  deadline.
- **One repo session at a time.** Multi-repo work becomes serial.
- **Larger memory requests for multi-repo projects.** They reserve memory that builds held one at a
  time don't need.
- **Repo sessions for Implement only.** A repo's hooks and permissions apply to any work in it.
- **Each session confined to its own repo, reads included.** Every cross-repo fact would cost a round
  trip through the root, and an overlay repo couldn't read the classes it extends.

## Known limits

- **A forced kill reaches a Bash job only through its parent.** Claude Code's Bash tool runs each
  command in its own process group, so the SIGKILL after the server's 5 s grace, or from the
  entrypoint's backstop, also kills every process below the session, listed just before the kill. A
  job that had already left that tree, such as one that double-forked into the background, is
  orphaned, and an orphaned heavy job holds the shim lock until it ends. Both paths send SIGTERM
  first, and on SIGTERM the session stops its Bash jobs itself; that path is verified clean.
- **The shim lock and Gradle's lock can wait on each other.** A job holding the shim lock runs
  `./gradlew test` while a Gradle build already holding its test lock runs a shimmed tool, and both
  wait until the heartbeat times out. That needs an npm or go script that runs Gradle tests at the
  same moment as a Gradle build that runs a shimmed tool. It is unlikely, and not handled.
- **Heavy work outside the shim list runs unserialized.** A tool not on the list, such as a compiler
  a Makefile calls directly or a heavy script run with `python`, takes no lock. Neither does a
  command with two value-taking options before its subcommand, since the shim looks for the
  subcommand in the first two arguments that aren't options. An option that takes a value in `npx`
  or an `exec`/`dlx` subcommand, other than `-p`/`--package` and `-c`/`--call`, makes the shim read
  that value as the package. A package script run without `run`, such as `yarn build` or
  `pnpm lint`, takes no lock either: yarn and pnpm run any word that isn't one of their commands as a
  script, and the shim can't tell the two apart. The base system prompt's request for one
  memory-heavy job at a time still covers these.
- **A long-lived process from a locking command holds the lock for its life.** A dev server such as
  `npx vite`, `npx next dev` or `npm run dev` locks like `vite build` does, so heavy jobs in other
  sessions wait until it ends.
