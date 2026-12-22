# A story run's Task branches and worktrees have fixed names, and its cleanup deletes the branches

**Status:** current

## Context

A story run builds its Tasks in parallel, each in its own git worktree, and pushes each Task's branch so a restarted
Build can resume from it ([2026-12-19---01](2026-12-19---01-story-runs.md)). The agent, the session loop that cleans
up between nodes, and the Worker that cleans up after the run must agree on where those worktrees live and what those
branches are called. A coordinator that waits while its subagents build must not read as a silent node, and the
branches must not outlive the run.

[2026-10-13---01](2026-10-13---01-branch-cleanup-on-the-worker.md) had the Worker delete a run's own branch, and only
when it is not ahead of the default branch.

## Decision

### Names

- **A Task branch is `choruskube-run-<runId>-task-<taskId>`,** with both ids as canonical lowercase UUIDs, one per
  repo the Task changes. It is a suffix of the run branch, not a `/` child: git cannot hold
  `refs/heads/choruskube-run-<id>` and `refs/heads/choruskube-run-<id>/…` at once.
- **A Task worktree is `/workspace/worktrees/<clone dir>/<taskId>`.** `<clone dir>` is the clone's directory name:
  `repo` in a single-repo run, the repo's folder under `/workspace/repo` in a multi-repo run. The path is outside every
  clone, and the session loop's clean-up between nodes already removes the directory and its git metadata.

### Worktrees are created with `git worktree add`

The coordinator creates each worktree from the story branch the clone has checked out, with
`git -C <clone> worktree add <worktree> -b <task branch> HEAD`, and starts the Task's subagent in it through the Agent
tool's `cwd`. It does not use the CLI's own worktree isolation (`isolation: "worktree"`). In the pinned CLI (2.1.280)
that option creates `<project>/.claude/worktrees/<name>` on a branch of its own, started from
`origin/<default branch>`, so a Task built there would not see the Tasks already merged into the story branch, and its
branch would not carry the name cleanup looks for. The option also excludes the Agent tool's `cwd`.

### A coordinator's subagents count as progress

The Claude adapter (`agent-images/claude-code/agent-runtime-claude-code`) counts the lines of every `*.jsonl` transcript
under `$HOME/.claude/projects`, where the CLI writes each subagent's transcript, every `CLAUDE_RT_PULSE_SECS` seconds
(default 30). When the count changes, it appends `{"transcript_lines":N}` to `transcripts-pulse.jsonl` beside the
progress file. `send-heartbeat` is unchanged: the runtime contract already counts any `*.jsonl` a runtime adds below
the progress directory
([2026-12-08---01](2026-12-08---01-core-talks-to-an-agent-runtime-through-an-executable-contract.md)). No growth adds
no line, so a coordinator whose subagents are silent still times out.

### Cleanup deletes the Task branches

- **The Worker derives every name from the run it is bound to.** It lists
  `GET /repos/{owner}/{repo}/git/matching-refs/heads/choruskube-run-<boundRunId>-task-` and acts on a listed ref only
  when the rest of its name is a UUID in canonical lowercase form. Any other ref, such as another run's Task branch, a
  `-task-notes` branch or an upper-case id, is left alone and not reported.
- **Only a completed run is cleaned up.** The API plans cleanup only for a `completed` run and refuses any other, as
  [2026-10-13---01](2026-10-13---01-branch-cleanup-on-the-worker.md) rules, so a blocked, failed or cancelled run
  keeps all its branches, run and Task branches alike.
- **The plan names each repo's merged Tasks.** It carries, per repo, the run's Tasks that are `merged` in its set and
  whose branch records name that repo (`mergedTaskIds`). The workflow also passes `BranchCleanupParams.RunCompleted`,
  so a Worker never applies the merged rule to a run that did not complete. A Worker that gets neither field applies
  the rule for every other Task branch.
- **A completed run's merged Tasks' branches are deleted whatever they compare as,** unless the run branch's cleanup in
  that repo hit an error (`SKIPPED_ERROR`). That includes a run branch that compares `NOT_FOUND`, which is the usual
  case on a repo with GitHub's "automatically delete head branches": Final Approval's merge deletes the story branch.
  Their work is on the default branch. Test's commit check found each merged Task's commit on the story head, and
  Final Approval merged every registered pull request, as a refused merge holds the run at the gate.
- **Every other Task branch goes only when it is not ahead of the default branch, and only beside a run branch that
  cleanup found** (not ahead, or `KEPT_AHEAD`). It is the branch of a Task not merged in that repo, which a completed
  run has when a re-plan dropped a Task after Build pushed its branch at `built`, or mid-work for a resume. Approving
  the plan deleted the Task, but not its branch, which can hold the only copy of its work. Beside a run branch that is
  `NOT_FOUND` or `SKIPPED_ERROR`, such a branch is left alone and not reported: nothing shows it holds no unique work.
- **The run branch is deleted last.** Its compare decides whether the Task branches beside it are weighed, so a retry
  after a fault mid-cleanup must still find it.
- **A fault never stops the next branch.** A Task branch's failed delete reads `SKIPPED_ERROR` and the next one still
  runs. A listing fault keeps that repo's Task branches, and the next repo still runs. Each repo's outcome carries
  `taskBranches: [{branch, outcome}]` with the existing outcome strings; `KEPT_AHEAD` never occurs for a completed
  run's merged Task.

## Supersedes

From [2026-10-13---01](2026-10-13---01-branch-cleanup-on-the-worker.md), its rule that a branch is deleted only when
not ahead of the default branch, for a completed story run's merged Tasks' branches only.

## Consequences

- **A completed run's merged Tasks' branches are gone, even one a person wanted kept.** Their work is on the default
  branch, squashed into the run's merge.
- **A dropped Task's branch stays for good when it is ahead, or when the run branch was already gone.** The second is
  the usual case on a repo that deletes head branches on merge, where every dropped Task's branch stays. Cleanup
  cannot tell its work from work found nowhere else, so a person deletes it once they have looked.
- **No rollout order deletes a branch whose work is missing from the default branch.** Without `runCompleted` or
  `mergedTaskIds`, from an older orchestrator or API, the Worker deletes a Task branch only when it is not ahead of
  the default branch. An older Worker ignores both fields and lists no Task branch.
- **The token needs nothing new:** listing refs needs Contents read, which the delete already requires.
- **In e2e, GitHub is a stub server that no push reaches,** so the e2e proofs stub the Task-branch list for their own
  runs.

## Rejected alternatives

- **Deleting every Task branch of a completed run whatever it compares as.** It deletes the branch of a Task a re-plan
  dropped after Build pushed it, and that branch can hold the only copy of the Task's work: `completed` says only that
  the Tasks still in the set were merged.
- **Comparing each Task branch with the run branch.** The driver rebases the story branch onto the default branch at
  each node start, which leaves earlier Task branches diverged, so nearly all would be kept.
- **Keeping a completed run's merged Tasks' branches when its run branch compares `NOT_FOUND`.** On every repo that
  deletes head branches on merge, one branch per Task per story run would stay for good, and the guard protects
  nothing once every merge has gone through.
- **The CLI's own worktree isolation.** Its worktrees start from the default branch, under a name of the CLI's choosing,
  and exclude the Agent tool's `cwd`.
- **Worktrees inside the clone.** The main checkout sees them as untracked, and a `git add -A` would commit them as
  embedded repositories.
- **A `/` child of the run branch for each Task.** git cannot hold both refs.
- **Following symlinks in `send-heartbeat`** to reach the transcripts directly. It widens the neutral contract for one
  runtime.
