---
name: claude-md-management
description: Use when creating or editing a repo's agent instruction file (CLAUDE.md or AGENTS.md), or when a change alters conventions that file documents. Covers which file to edit, what belongs there versus CONTRIBUTING.md, the expected structure, and the size limit.
---

# Agent Instruction File Management

You have deep expertise in maintaining a project's agent instruction file: `AGENTS.md` or `CLAUDE.md`.

## When managing the instruction file

- Edit the file the repo already has: `AGENTS.md` if it exists, otherwise `CLAUDE.md`
- Never create a `CLAUDE.md`, `CLAUDE.local.md` or `.claude/CLAUDE.md` in a repo that has an `AGENTS.md`, at any depth: any one of them stops Claude Code reading `AGENTS.md`
- Read the existing file before making any changes to understand current conventions
- Keep the file under 300 lines — it is loaded into every agent's context window
- Structure: Quick Reference commands first, then language conventions, then architecture rules
- Do not duplicate content already in `CONTRIBUTING.md` — reference it instead
- When adding a new section, check whether it belongs in the instruction file (agent-facing) or `CONTRIBUTING.md` (human-facing)
- After updating the root file, check whether sub-package instruction files of the same name need corresponding updates
- Use the existing heading hierarchy — do not introduce new heading levels
- Verify line count after changes: `wc -l` on the file must be ≤ 300
