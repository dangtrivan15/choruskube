# Package-manager exec locks like npx, and a repo's hooks get no Claude token

**Status:** current

## Context

[2026-12-01---01](2026-12-01---01-multi-repo-runs-use-one-claude-session-per-repo.md) runs each
repo's work in its own Claude Code session and serializes memory-heavy tools through PATH shims. This
entry supersedes three parts of it: the list of what the shim locks, the sentence on what a repo's
hooks receive, and its known limits. The rest of that entry still holds.

The shim locked `npm exec`, `pnpm exec` and `yarn exec` every time. A project MCP server started
through one of them held the pod-wide lock for its whole life and stalled every heavy job in the
other sessions. `npx` was already exempt from that hazard. The shim also judged a `-c`/`--call`
string by its first word, so `npx -c "CI=1 vitest"` or a string with leading whitespace ran a heavy
tool unlocked.

That entry said a repo's hooks run with the agent's environment, "credentials included". For the
Claude token that is wrong.

## Decision

**What the shim locks.** `agent-images/claude-code/heavy-job-shim` runs the real tool under the
pod-wide lock when the job is heavy:
- `go`, `npm`, `yarn`, `pnpm` and `cargo` when the subcommand builds, tests, runs a script or
  installs. The list in the shim includes each manager's aliases, such as npm `add`, `it`, `cit`,
  `clean-install`, `update` and `rebuild`, and pnpm and yarn `add`, `up` and `rebuild`. A bare
  `yarn`, alone or with only options such as `--cwd <dir>`, installs and locks.
- `npx`, `npm exec` (and its alias `npm x`), `pnpm exec`, `pnpm dlx`, `yarn exec` and `yarn dlx`
  when what they run is a known build or test tool (`playwright`, `vitest`, `jest`, `tsc`, `vite`,
  `next`, `webpack`, `eslint`, `ts-node` or `tsx`). The tool can be named directly, with
  `-p`/`--package`, or as the first command of a `-c`/`--call`/`--shell-mode` string, read after
  any leading whitespace and `NAME=value` assignments.
- `pytest`, `mvn`, `tsc`, `vitest` and `jest` always.

The exec family doesn't lock otherwise, for the reason the earlier entry gives for `npx`: it often
starts a long-lived process, such as an MCP server or a formatter hook, that would hold the lock for
its whole life.

**A repo's hooks run with the agent's environment, except the Claude token.** Claude Code 2.1.280
removes `CLAUDE_CODE_OAUTH_TOKEN` from the environment of every process it starts, hooks and stdio
MCP servers included. A probe against the pinned version showed this. Hooks still get `JOB_SECRET`
and everything else in the agent's environment. For those, the earlier entry's reasoning stands: the
repo's writers gain nothing they lacked, because the agent already runs their code with the same
environment through the builds, tests and package scripts it runs.

## Known limits

These replace the earlier entry's list.

- **A forced kill reaches a Bash job only through its parent.** Claude Code's Bash tool runs each
  command in its own process group. So the SIGKILL that follows the server's 5 s grace, or comes
  from the entrypoint's backstop, also kills every process below the session, as listed just before
  the kill. A job that has already left that tree, for example by double-forking into the
  background, is orphaned, and an orphaned heavy job holds the shim lock until it ends. Both paths
  send SIGTERM first. On SIGTERM the session stops its Bash jobs itself, and that path is verified
  clean.
- **The shim lock and Gradle's lock can wait on each other.** This happens when a job holding the
  shim lock runs `./gradlew test` while a Gradle build that already holds its test lock runs a
  shimmed tool. Both then wait until the heartbeat times out. It needs an npm or go script that runs
  Gradle tests at the same moment as a Gradle build that runs a shimmed tool. It is unlikely, and
  not handled.
- **Heavy work outside the shim list runs unserialized.** These take no lock:
  - a tool not on the list, such as a compiler a Makefile calls directly or a heavy script run with
    `python`;
  - a build runner started through an exec command, such as `pnpm exec turbo run build` or
    `npm exec -- nx test`. Before this entry these locked, because every exec did;
  - a package script run without `run`, such as `yarn build` or `pnpm lint`. yarn and pnpm run any
    word that isn't one of their commands as a script, and the shim can't tell the two apart;
  - a command with two value-taking options before its subcommand, because the shim looks for the
    subcommand in the first two arguments that aren't options.

  An option that takes a value in `npx` or in an exec subcommand, other than `-p`/`--package` and
  `-c`/`--call`, makes the shim read that value as the package. The base system prompt's request
  for one memory-heavy job at a time still covers all of these.
- **A long-lived process from a locking command holds the lock for its life.** A dev server such as
  `npx vite`, `npx next dev` or `npm run dev` locks the way `vite build` does, so heavy jobs in other
  sessions wait until it ends.

## Rejected

- **Keep locking every exec.** It is the simplest rule, but a project MCP server started through
  `npm exec` or `pnpm dlx` would hold the lock for the whole node.
- **Lock any yarn or pnpm word that isn't one of their commands.** That would serialize implicit
  package scripts, but `yarn dev` or `pnpm dev` would then hold the lock for its life, the hazard
  the exec rule removes.
