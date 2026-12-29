# AGENTS.md is the repo's only instruction file

**Status:** current

## Context

Coding agents look for a repository's rules in a file at its root. Most of them read `AGENTS.md`. Claude Code reads
`AGENTS.md` natively from 2.1.277, but only while no `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` exists in
its working directory or any parent. When one does, that file loads and `AGENTS.md` is dropped without a warning. A
stray `CLAUDE.local.md` beside `AGENTS.md` is enough.

Two narrower limits apply to the agents ChorusKube runs, and ChorusKube's own agents work in this repo:

- **Telemetry-off sessions.** The agent image sets `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. In such a session
  2.1.280 loads no `AGENTS.md` and 2.1.281 does. #347 raises the image's pin to 2.1.281.
- **Added directories.** An `AGENTS.md` in a directory added with `--add-dir` never loads, even with
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`. A `CLAUDE.md` there does. Each repo session starts in its repo's
  root, so the session that edits a repo loads its rules. A multi-repo coordinator gets the repos only through
  `--add-dir`, so its prompts tell it to read the file (#347).

Some agents also stop reading at a size. Antigravity truncates an instruction file at 24,000 bytes, and Codex budgets
32 KiB for all of them together. What falls past the limit is the end of the file, and nothing reports it. The file
was 23,546 bytes before this change.

## Decision

- **`AGENTS.md` at the repo root holds every rule.** No `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` exists at
  any depth, whether tracked, untracked or git-ignored, nor in a directory above a checkout. `~/.claude/CLAUDE.md` is
  user memory, not a project file, and stays the developer's own.
- **`scripts/check-agents-md.sh` enforces both limits** as the `agents-md` pre-commit hook. It fails when
  `AGENTS.md` is over 24,000 bytes, and when one of those files sits in the tree or above it. It lists the tree with
  `git ls-files -co`, which includes ignored files and stops at nested worktrees, and skips `node_modules/`, where a
  package's file belongs to its author. Its sandbox test, `scripts/test/test-check-agents-md.sh`, runs as the
  `agents-md-test` hook and with the other script tests.
- **The version floor is Claude Code 2.1.277, and 2.1.281 for a telemetry-off session.** The agent image pins
  2.1.281, and its Dockerfile says not to go below it.
- **The `--add-dir` limit is accepted.** A `CLAUDE.md` would cover it, but only by switching `AGENTS.md` off
  everywhere else.
- **A skill lives in `.agents/skills/<name>/`**, the shared location, and `.claude/skills/<name>` is a relative
  symlink to it (`../../.agents/skills/<name>`), because Claude Code discovers skills under `.claude/skills/`. There
  is one link per skill rather than one linked `.claude/skills/` folder, so a skill whose frontmatter uses fields
  outside the Agent Skills spec (`name`, `description`, `license`, `compatibility`, `metadata`, `allowed-tools`) can
  stay in `.claude/skills/` alone.
- **`AGENTS.md` was cut from 23,546 to 22,696 bytes**, 1,304 under the budget. Each cut points to the doc that
  already holds that detail. Every hard rule, warning and principle stays.

## Consequences

- A tool or contributor that writes a `CLAUDE.md` or `CLAUDE.local.md` into a checkout makes the next commit fail,
  instead of quietly becoming the only file Claude Code reads. Personal notes belong in `~/.claude/CLAUDE.md`.
- A checkout below a directory that holds one of those files fails too. Claude Code would load that file, so the fix
  is to move it.
- Agents on an image older than 2.1.281 read no rules from this repo. #347 must be merged and its images deployed
  before this change lands.
- The product is unchanged: ChorusKube still reads, names and clears other repos' `CLAUDE.md` files. This entry covers
  only this repo's own instruction file.

## Why not the alternatives

- **Keep `CLAUDE.md` beside `AGENTS.md`.** Claude Code would read only `CLAUDE.md`, and the two copies drift.
- **A `CLAUDE.md` that only imports `AGENTS.md`, or a `CLAUDE.md` symlink.** Either one is a `CLAUDE.md`, so it switches
  native reading off. The rules then reach Claude Code only through that file, and the next rule written into it reaches
  no other agent.
- **A larger budget.** 24,000 bytes is where the first reader truncates.
