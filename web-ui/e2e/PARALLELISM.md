# E2E parallelism: keeping the suite correct under concurrent workers

`.github/workflows/e2e.yml` runs the Playwright suite with `E2E_WORKERS: 4`, and
`playwright.config.ts` sets `fullyParallel: true`. Four workers drive **one** Compose
stack — one api-server, one PostgreSQL, one Temporal — and, because `fullyParallel`
distributes individual tests rather than whole files, two tests from the same spec file
can run at the same time in different workers.

This file records how tests have flaked under that setup, what was done about it, and
the rules a new spec has to follow. Read it before adding a spec that asserts over a
list, drives a drag or a hover, or reads or clicks a toast.

## What `uniqueName()` does and does not cover

`uniqueName()` (`helpers/api-client.ts`) appends a worker index and a monotonic suffix to
a resource **name**:

```
uniqueName("cg-reject")  →  "cg-reject-w2-msgy3ut60"
```

That prevents name collisions. It does not isolate anything a name isn't the key to:

| Shared resource | Consequence |
|---|---|
| Org-wide list endpoints (`GET /api/v1/epics`, `/git-repos`) | Any spec's create or delete changes what every other spec reads |
| The board DOM + its react-query cache | A refetch re-renders and re-orders cards under a running test |
| `/topic/roadmap-items` | One event invalidates `["epics"]`, `["stories"]`, `["tasks"]` in every open page |
| The toast stack (`roadmap-items` on roadmap pages, `pending-gates` on every page) | Any worker's event raises a toast in the bottom-right corner of the open page |

## The four failure modes

**1. Assertions over an org-wide list.**

```
snapshot list ───── act ───── re-read list ───── assert
                     ▲
        another worker creates or deletes HERE
```

`toBe(equal)` breaks on a concurrent **create**; `toBeGreaterThan` breaks on a concurrent
**delete**. No absolute-count assertion over a shared list holds under concurrency in
either direction. Nor does an ID-set diff — `after.every(e => beforeIds.has(e.id))` trips
on any create in the window just as the count does. Scoping, not a cleverer comparison,
is what fixes this.

**2. A coordinate-based drag interrupted by a re-render.**

```
boundingBox() ─────────────────── mouse.down() → moves → mouse.up()
       ▲
  STOMP event → invalidate ["epics"] → list re-renders / re-orders HERE
       ├→ press lands on a gap or a title link → no drop → no PATCH
       └→ press lands on a neighbour card → the neighbour is dropped → PATCH to another worker's item
```

Playwright's auto-waiting covers individual locator actions. A hand-rolled pointer
sequence opts out of it, so nothing re-checks the card between measuring and pressing.
Columns sort newest-first, so any other worker's create pushes every card down one slot
and puts the newcomer exactly where the press lands. The second branch fails this spec and
silently moves another spec's fixture (on the Task board, it starts that Task's run).

**3. A hover preview opened under another worker's traffic.**

```
hover() ──── 600 ms hover-rest ──── Tooltip mounts → pointer re-hit-tested
                  ▲                       └→ no longer on the marker → mouseleave → closes
    STOMP event from any worker HERE
                  ├→ invalidate ["epics"] → /roadmap/timeline refetch → marker re-laid out
                  └→ a toast stacks over the marker (failure mode 4)
```

`fitView` puts the org's newest Story — a spec's own, just created — in the Timeline
canvas's bottom-right corner at roughly 31×6 px. A refetch that moves the marker during the
rest delay leaves the resting pointer off it. The preview still opens, and closes at once
when mounting it re-hit-tests the pointer. A toast landing over the marker has the same
effect. Re-hovering doesn't help under sustained traffic, because every attempt has the same
window. Against the built app with a mocked broker, bursts of such events let the preview
open on 0 of 32 attempts. With toasts alone it was 0 of 33, with re-layouts alone 47 of 76,
and with neither 221 of 221.

**4. The toast stack under the pointer.**

```
any worker's event → toast mounts in the bottom-right stack of the open page
    ├→ over a click target   → "<li data-sonner-toast> … intercepts pointer events", every retry
    ├→ under a resting cursor → the element below loses the hover (failure mode 3)
    └→ stack hovered          → Sonner pauses every dismiss timer → the stack only grows
```

Sonner stacks toasts 24 px in from the bottom-right corner, 356 px wide, over whatever lies
there: the Timeline's newest Story marker, the graph detail panel's cross-Epic picker.
Playwright's click retry fails its hit-target check before it moves the mouse, so a cursor
parked on the stack never leaves it. While it rests there, Sonner pauses every toast's
dismiss timer, and other workers keep adding toasts. In the cross-Epic picker's flake the
stack grew from 15 to 177 toasts, and every click retry was intercepted until the 120 s
test timeout. Scrolling can't help, because the stack is `position: fixed`.

## What the suite does about it

**Click-through toasts.** The shared fixture (`fixtures/index.ts`) overrides `context` with
`installToastClickThrough` (`helpers/toast.ts`), an init script that adopts one stylesheet into
every document before any app script runs:
`pointer-events: none` on the Sonner stack (`[data-sonner-toaster]` and everything inside it).
Toasts still render, so specs assert them by text, but nothing can hit them. They never
intercept a click, never take the hover from what lies under them, and never pause their own
dismissal. Init scripts on the context run for every page it opens and on every reload; an
SPA navigation keeps the same document, and so the same sheet. This closes failure mode 4
outright, and failure mode 3's toast half. A context a spec creates itself, with
`browser.newContext()`, skips the fixture, so it calls `installToastClickThrough` right after.

**Per-worker software project.** The `workerRepo` fixture (`fixtures/index.ts`) mints one
GitRepo + RepoGroup per worker, fetch-or-create, keyed on `workerInfo.parallelIndex`.
Every spec that needs "a project to hang an Epic off" takes `workerRepo` and passes
`workerRepo.gitRepo.id`. Because a worker runs one test at a time, a per-worker project is
already full isolation for concurrent tests — no per-run project is needed.

`workerRepo`'s URL is never cloneable, so a run on it fails at its first node. A spec whose
run must get further — designing a Story (`api.approveStorySpec`), which its Tasks need before
they can start, or driving a Task's run — takes `cloneableProject` instead: the same per-worker shape,
a RepoGroup over the seeded `e2e-test/mock-repo` that the e2e agent image can clone.

**Shared read-only runs.** A run that is slow to reach the state a test reads is minted once
per worker in `fixtures/index.ts` and shared: `failedRun` (its node failed at the 60s node
timeout, the run parked in `awaiting_retry`), `completedRun`, and `parkedGateRun` (open at
`review_gate`, cancelled at worker teardown). A test that approves, rejects, retries or cancels
a run starts its own, since every later reader of a shared one would see the change. Minted
early, these runs sink off the run list's first page (20 rows, newest first) as other tests
start runs, so a spec finds one there through the status filter.

**Scoped list assertions.** `api.listEpicsForProject(id)` narrows the org-wide page to one
software project. Any count or ID-set assertion goes through it. A materialized Epic
inherits its run's project via `InternalRunService#createEpic(runId, …)`, so gate specs
can scope the same way by passing `software_project_id` as a run input.

**Identity-checked drag.** All three boards drag through `dragBoardCard`
(`helpers/board-drag.ts`). It presses, moves just past dnd-kit's activation distance, and
releases over the target only once the intended card carries `aria-pressed="true"` — dnd-kit's
mark on the active draggable. Any other pick-up is cancelled with Escape, which never reaches
`onDragEnd`, and the gesture starts over. It returns the drop's write response, so a spec
reloads only after the server has accepted the move. Re-measuring before the press only
narrows the window; checking what was actually picked up closes it.

**Re-entrant hover.** `RoadmapTimelinePage#hoverToRevealPreview` wraps the hover plus its
follow-up assertions in `expect(...).toPass(...)`, so a failed attempt re-hovers (re-locating
the marker at its current position) rather than re-asserting against a stale one.

**Pinned hover target.** Re-hovering alone loses to sustained re-layouts, so
`RoadmapTimelinePage#gotoPinned` replays the first `/roadmap/timeline` response for the page's
lifetime. No other worker can then move the marker. Under the same mocked traffic, with
click-through toasts, the preview opened on 36 of 59 attempts without pinning and on all 165
with it.

**Seeded-repo filter.** `GET /api/v1/git-repos` sorts by `url` ascending, and worker repos
live under `https://example.invalid/e2e-worker/` — which sorts **ahead** of the seeded
`https://github.com/e2e-test/…` rows. So `listGitRepos().content[0]` is whichever worker
happened to materialize its fixture first. Specs needing the seeded set specifically call
`seededRepos()` (`fixtures/index.ts`); nothing indexes the raw list any more.

## Rules for a new spec

- Name every created resource with `uniqueName()`.
- Take `workerRepo` rather than reaching into `listGitRepos()` — or `cloneableProject` when a
  run on the project must get past its first node, including any Story you design.
- Only reading a failed, completed or gate-parked run? Take `failedRun`, `completedRun` or
  `parkedGateRun` instead of starting one, never act on it, and find it in the run list through
  the status filter.
- Never assert an absolute count — or an ID-set diff — over an unscoped list.
- Need the seeded repos? `seededRepos(page.content)`, never `content[0]` or `.slice(0, 2)`.
- Drag a board card through `dragBoardCard` (`helpers/board-drag.ts`), never a hand-rolled
  `mouse.down()` … `mouse.up()` that releases whatever the press happened to pick up.
- A hover (or any single-shot interaction) that asserts on something appearing after a delay
  — a Tooltip, a debounced fetch — belongs in `expect(...).toPass(...)`, re-issuing the
  interaction each attempt, not a single `hover()`/`click()` followed by one assertion.
- Open the Timeline with `gotoPinned()` before hovering a marker for its preview, unless the
  spec asserts live updates. Retrying alone can't outlast other workers' traffic.
- Import `test` from `fixtures/index.ts`, never from `@playwright/test`, so every page the spec
  opens gets click-through toasts; call `installToastClickThrough` on any `browser.newContext()`
  the spec creates. Assert a toast by its text. No spec clicks inside one; one
  that must (a close or action button) needs an opt-out added to that fixture first.

## Why not serialize instead

Nine spec files mutate the shared Epic/Story/Task set: `blocking-chain`,
`multi-repo-epic`, `roadmap`, `roadmap-board`, `roadmap-candidate-gate`, `roadmap-graph`,
`run-lifecycle`, `story-board`, `task-board`. Serializing them means a `workers: 1`
Playwright project holding all nine, since serialization protects a test only against
members of its own group — a mutator left outside still perturbs the shared org.

Measured against a 4-worker run, that group is ~8.3m of test time versus a ~5.1m
Playwright stage today, so it would have cost roughly +3.2m on every run — and the group
is a hand-maintained file list that nothing enforces, so a new mutating spec silently
reopens the hole. (That figure was summed over a ten-file group that also included
`human-gates`, which touches no roadmap entity at all; treat it as an upper bound.)
Scoping the assertions costs nothing per run and leaves them correct on their own terms
rather than correct only while a parallelism policy holds.

## Playwright mechanisms, checked against the pinned version

Pinned: `@playwright/test` ^1.58.2.

| Mechanism | Available | Scope |
|---|---|---|
| **Named test locks** — `test('…', { lock: 'x' }, …)` | ❌ **No.** Absent from every published release: the shipped type definitions for 1.58.2 and for 1.62.1 (latest stable) contain no `lock` option — every textual match is part of `block`/`blockquote`. Documented only on upstream `main` | Would serialize just the lock-sharing tests, across files *and* projects |
| **`TestProject.workers`** | ✅ Yes, 1.58.2 | Limits concurrency **within** one project; projects still run concurrently with each other |
| **`test.describe.serial()`** | ✅ Yes | Within a single **file** only — no cross-file exclusion |
| **`fullyParallel: false`** | ✅ Yes | Makes tests within a file sequential; files still run in parallel across workers |

If named locks ever ship, `{ lock: 'roadmap-items' }` on the mutating specs would be a
narrower mechanism than a serial project — but it needs a version bump and re-verification.

## The one spec that runs alone

`gate-decision-orchestrator-outage.spec.ts` pauses the stack's one `orchestrator` compose
container (`helpers/docker.ts`'s `pauseComposeService`) to prove what a reviewer sees when a
gate decision's Workflow Update can't be accepted. Every other spec's run depends on that same
container — pausing it underneath one of them would stall or fail an unrelated test on another
worker, for a reason its own file gives no clue about.

`playwright.config.ts` keeps it out of the `chromium` project (`testIgnore`) and runs it in its
own `orchestrator-outage` project instead, with `dependencies: ["chromium"]` so Playwright
finishes the entire `chromium` project first — the whole parallel suite, not just one worker —
before this spec ever pauses anything. The file also serializes itself
(`test.describe.configure({ mode: "serial" })`) and unpauses the container both in a `finally`
and in an `afterEach` hook, which still runs when the test times out; an unpause left undone
would hang this run's teardown and every later run that reuses the same compose stack.

A project dependency runs only if every test it depends on passed, so one unrelated `chromium`
failure skips this spec rather than failing it. Running the file on its own also runs `chromium`
first unless you pass `--no-deps`.

## Diagnosing a flake

Failure modes here are schedule-dependent; a single green run is not evidence of a fix.

- `E2E_WORKERS=4` (or higher) widens the overlap window.
- Set `trace: "retain-on-failure"` in `playwright.config.ts`. The default `on-first-retry`
  records the **retry**, so a flake that passes on retry keeps a trace of the passing
  attempt and none of the failure.
- Failure screenshots are captured after the test body completes, so a `finally` block
  that deletes fixtures runs first and the screenshot shows post-cleanup state. Screenshot
  inside the `catch`, or move cleanup to an `afterEach`, when you need the real picture.
- `tsconfig.e2e.json` is not referenced from the root `tsconfig.json`, so neither
  `npm run build` nor `npm run lint` typechecks this directory. Run
  `npx tsc -p tsconfig.e2e.json --noEmit` by hand after touching a fixture or page object.
