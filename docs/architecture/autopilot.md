# Autopilot — unattended roadmap dispatch

A contributor-facing description of the standing control loop that starts story runs on
startable Stories without a human clicking Start run. For the platform-wide picture see
[ARCHITECTURE.md](../../ARCHITECTURE.md); this document covers only the Autopilot and
assumes you already know what a Story, a Task, a run and a graph template are.

## What it is, and what it deliberately is not

The Autopilot is a **controller, not a job**. One long-lived row with an `engaged` flag
and no terminal state: an empty ready frontier means *idle*, not *finished*, so
approving three parked gates repopulates the frontier and the next tick resumes with no
user action.

It removes exactly one step — "pick a startable Story and press Start run". It **never**
approves a human gate, resumes a parked run, merges a pull request, or retries a failed run.
Those stay human decisions, permanently. The goal is that human attention is the only thing
the system is ever waiting on.

Two consequences of that framing shape everything below:

- The concurrency ceiling counts **live agent pods only**, because a run parked on a
  human costs nothing to hold. Counting parked runs would make the Autopilot go idle the
  moment you stepped away — the exact problem it exists to remove.
- A failure is never retried. Instead consecutive failures across the loop are counted,
  and at three the Autopilot disengages itself and records why, because the dominant
  causes here (expired token, misconfigured repo, broken agent image) do not clear on
  their own.

## Schema

| Migration | Adds |
|---|---|
| [`V14__autopilot.sql`](../../api-server/src/main/resources/db/migration/V14__autopilot.sql) | `autopilot` table; `workflow_run.autopilot_id` (FK, `ON DELETE SET NULL`) + partial index |
| [`V15__autopilot_settled.sql`](../../api-server/src/main/resources/db/migration/V15__autopilot_settled.sql) | `workflow_run.autopilot_settled_at` + partial index on unsettled rows |
| [`V16__autopilot_tick_lease.sql`](../../api-server/src/main/resources/db/migration/V16__autopilot_tick_lease.sql) | `autopilot.tick_owner`, `autopilot.tick_lease_until` |
| [`V19__run_pull_request_quarantine.sql`](../../api-server/src/main/resources/db/migration/V19__run_pull_request_quarantine.sql) | `run_pull_request.unreadable_since`, `run_pull_request.unreadable_reason` + partial index — unread since [Task closure](#task-closure--part-of-the-run-finishing) replaced the pull-request poll |
| [`V27__autopilot_max_awaiting_human.sql`](../../api-server/src/main/resources/db/migration/V27__autopilot_max_awaiting_human.sql) | `autopilot.max_awaiting_human` |

`autopilot` columns: `id`, `engaged` (default `false`), `max_parallel` (default `1`,
`CHECK (max_parallel >= 1)`), `max_awaiting_human` (default `0`, `CHECK (max_awaiting_human >= 0)` —
`0` means unlimited), `consecutive_failures` (default `0`), `disengaged_reason`, `last_tick_at`,
`tick_owner`, `tick_lease_until`, `created_at`, `updated_at`.

Two schema decisions carry weight:

- **The row is not seeded.** No row means "never configured", which `GET` renders as a
  synthetic disengaged payload; the row is INSERTed on the first mutation. This keeps the
  read path read-only and avoids a boot-time seeder, which matters because creation has
  to publish an ownership event that only a request thread can resolve.
- **`workflow_run.autopilot_id` is attribution, not ownership** — `ON DELETE SET NULL`,
  because a run carries external side effects and must never be cascade-deleted by the
  removal of a control-plane row. Losing attribution is the correct degradation.

`autopilot_settled_at` is the failure breaker's idempotence marker; see
[Failure model](#failure-model) for why a timestamp window would not work.

## The tick

[`AutopilotReconciler`](../../api-server/src/main/java/com/choruskube/core/reconciler/AutopilotReconciler.java)
owns the schedule and the failure boundary — nothing else. Every side effect lives in
[`AutopilotService`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotService.java).

```mermaid
flowchart TD
    SCHED["AutopilotReconciler.tick()<br/>@Scheduled(fixedDelayString =<br/>&quot;${choruskube.autopilot.interval:PT30S}&quot;)<br/>catches + logs; the failure boundary"]
    ASSERT["AutopilotService.tick()<br/><b>NOT transactional</b><br/>Assert.state: no ambient transaction"]
    RESOLVE["AutopilotResolver.findAllEngaged()<br/>timer-safe; no request-scoped state"]
    LOOP{"for each engaged autopilot id<br/>try/catch INSIDE the loop"}
    BIND["AutopilotScopeBinder.runInScopeOf(id, pass)<br/>the only route to a pass"]
    ACQ["acquireTickLease(id, instanceId, ttlSeconds)"]
    SKIP["0 rows → another instance owns it<br/>skip, never wait"]
    REL["finally: releaseTickLease(id, instanceId)"]
    RETHROW["first failure re-thrown after the loop<br/>later ones addSuppressed"]

    SCHED --> ASSERT --> RESOLVE --> LOOP --> BIND --> ACQ
    ACQ -->|0 rows| SKIP
    ACQ -->|1 row| P1

    subgraph PASS["runPass — four short transactions, one lease"]
        direction TB
        P1["<b>1 SETTLE</b> — read-write tx<br/>re-read engaged under the lease<br/>stampTick · settle runs · breaker"]
        RN1["renewLease"]
        P2["<b>2 PLAN</b> — read-only tx<br/>maxParallel · live runs · readiness sweep · ordering"]
        RN2["renewLease"]
        P3["<b>3 START</b> — no surrounding tx<br/>one top-level tx per StoryRunService.startForAutopilot<br/>renew + re-check engaged + re-check slots per item"]
        P4["<b>4 REPORT</b> — read-only tx<br/>fresh re-read of row and runs → publish"]
        P1 -->|PROCEED| RN1 --> P2 --> RN2 --> P3 --> P4
        P1 -->|DISENGAGED| STOP1["return, publish nothing"]
        P1 -->|BREAKER_TRIPPED| P4
    end

    P4 --> REL
    STOP1 --> REL
    SKIP --> REL
    REL --> LOOP
    LOOP --> RETHROW
```

| Phase | Method | Transaction | Why that boundary |
|---|---|---|---|
| 1 SETTLE | `settle` | `writes` template (read-write) | The counter must be durable before anything is started |
| 2 PLAN | `plan` | `reads` template, `setReadOnly(true)` | Hibernate switches to MANUAL flush, so a readiness sweep cannot dirty a row on its way past; transactional at all only to avoid borrowing and returning a pooled connection for each of ~2 queries per candidate Epic |
| 3 START | `start` | none of its own; each `StoryRunService.startForAutopilot` is its own top-level `@Transactional` | A failed start rolls back only itself, and there is no parent snapshot that predates the runs it commits |
| 4 REPORT | `report` | `reads` template, read-only | Must observe phase 3's commits and any disengage that landed mid-pass |

The phase boundaries are `TransactionTemplate` fields rather than `@Transactional`
private methods. `tick()` calls its phases directly, and a self-invocation never reaches
the Spring proxy — annotating them would produce four *silent* non-transactions and an
accidental return to one long transaction.

`tick()` asserts `!TransactionSynchronizationManager.isActualTransactionActive()` before
doing anything. Both templates are `PROPAGATION_REQUIRED`, so an ambient transaction —
a `@Transactional` added to `tick()`, or any transactional bean calling it — would merge
every phase, every start and the lease's own acquire and release into one long
transaction, with no test failing. Propagation cannot express "there must be no parent",
so the assertion is the enforcement.

### The tick lease

The pass is protected end to end by a lease on the `autopilot` row itself, held in three
conditional single-statement UPDATEs on
[`AutopilotRepository`](../../api-server/src/main/java/com/choruskube/core/repository/AutopilotRepository.java):

| Statement | Guard | 0 rows means |
|---|---|---|
| `acquireTickLease` | `tick_lease_until IS NULL OR tick_lease_until < clock_timestamp()` | someone else is ticking — skip the pass, do not wait |
| `renewTickLease` | `tick_owner = :owner AND tick_lease_until >= clock_timestamp()` | ownership lost — abandon the pass, start nothing further, **not** a failure |
| `releaseTickLease` | `tick_owner = :owner` | the lease already moved on — nothing to release |

Two rules are load-bearing and are asserted by
`AutopilotRepositoryTest#theLeaseStatementsAcceptNoCallerSuppliedClock`:

- **The TTL is passed in seconds, never a timestamp.** If a caller supplied `now` and
  `now + ttl`, one instance's written expiry would be judged against another instance's
  wall clock, and an instance running ahead would steal a live lease.
- **`clock_timestamp()`, not `now()`.** In Postgres `now()` is transaction start time,
  so a statement that ever joined a longer transaction would read a live lease as
  expired.

Whoever loses the race skips the pass rather than queueing behind it: a skipped pass
costs one scheduler interval, a queued one piles instances up behind a slow tick.

## Choosing what to start

### The frontier

The frontier holds Stories, and each item is one story run to start. A Story is **startable**
([`StoryRunEligibility#isStartable`](../../api-server/src/main/java/com/choruskube/core/service/StoryRunEligibility.java))
when its Epic is returned by `AutopilotCandidateSource` and:

- it has no live run of its own, of any template — read with the predicate of the per-Story
  live-run index, so it names exactly the Stories a second start would be refused for;
- it is neither done nor rolled out;
- it has no Tasks, or has one in `backlog`: a Story with no Tasks gets them from its run's plan;
- neither it, its Epic, nor any of its open Tasks waits on unfinished work outside the Story
  ([`StoryBlockers`](../../api-server/src/main/java/com/choruskube/core/service/StoryBlockers.java));
- its newest run of the Story Run template neither failed nor was cancelled.

A blocker counts as satisfied only once it is done, never because it has an approved plan: a
run builds on what its blockers merged, so dependent Stories run one after another. Blocker
statuses come from
[`EpicReadinessAssembler`](../../api-server/src/main/java/com/choruskube/core/service/EpicReadinessAssembler.java),
the same component the board reads through, including blockers in other Epics.

A Story whose newest story run failed or was cancelled is **held**: the Autopilot does not
start it, and the status response lists it with a reason. Starting it again on every tick
would undo a person's cancel, or retry a broken run until the failure breaker trips; a person
releases it by starting the Story by hand. A `blocked` run never holds: the blocker rule starts
the Story again once what it waited on is done. Runs of other templates never hold. See
[2026-12-19---01](../decisions/2026-12-19---01-story-runs.md).

Ordering comes from
[`TaskOrderingStrategy.itemComparator`](../../api-server/src/main/java/com/choruskube/core/service/TaskOrderingStrategy.java).
It picks an Epic, then a Story inside that Epic, so every Story of the chosen Epic sorts
ahead of any other Epic's, and the Autopilot finishes one Epic before it starts the next one
of equal rank. The order of a Story's Tasks is the build order of its approved plan, inside
the run.

| Level | Keys, in order |
|---|---|
| Epic | priority desc → target date asc, nulls last → started first → `created_at` → `id` |
| Story (within its Epic) | priority desc → target date asc, nulls last → started first → `created_at` → `id` |

- `Priority` is declared `low, medium, high`, so every priority comparison is explicitly
  reversed; a null priority ranks as `medium`. Undated work is not urgent work
  (`LocalDate.MAX`).
- **Started** means one of the Story's Tasks is past `backlog`, or the Story has a recorded
  plan version or a live run of any template, and an Epic is started when any of its Stories
  is. It survives a run parking on a human gate. See
  [2026-11-02---01](../decisions/2026-11-02---01-design-work-counts-as-started.md), whose
  design-run part [2026-12-19---01](../decisions/2026-12-19---01-story-runs.md) replaced with
  a live run of any template.
- **A target date ranks above started.** The date is the user's explicit signal; started
  is only inferred from progress.
- **Each level ends on its own `id`.** With three priority levels a tie is the common case,
  and a tie broken by Story age would interleave Epics one Story at a time. The trailing ids
  also make the pick deterministic across ticks and replicas, which matters because
  `maxParallel` defaults to 1: with every prior key tied, which Story is picked is the entire
  user-visible behaviour of a tick.

When the chosen Epic has no startable Story — its next Story waits on a blocker, or on a run
parked at a human gate — the Autopilot starts the next Epic's Story rather than leaving the
slot idle.

Explicit priority was chosen over critical-path ordering (prefer the work that unblocks
the most downstream work) even though critical-path is throughput-optimal, because it
cannot be predicted by looking at the board without mentally computing downstream
fan-out. For something that runs unattended, predictability is worth more than a few
percent of throughput; finishing one Epic at a time captures most of the practical
benefit anyway. See
[2026-10-31---02-autopilot-finishes-an-epic-before-the-next](../decisions/2026-10-31---02-autopilot-finishes-an-epic-before-the-next.md).

### `maxParallel` counts live agent pods only

Run status is classified once, in `AutopilotService.classify`, and the query sets
(`OCCUPIES_A_SLOT`, `SETTLEABLE`, `REPORTED_LIVE`) are derived from that classification
rather than written out again — so a query set cannot drift from it.

`WorkflowRunStatusGroups.ACTIVE` is deliberately **not** used here: it includes the
parked statuses, and counting those would reproduce the problem the feature exists to
remove.

`maxParallel` is therefore a budget, not a hard guarantee. Approving ten parked gates at
once fires ten nodes and exceeds the ceiling; honouring it would mean queueing human
decisions, which is worse. Phase 2's `slots` is spent downward only, so **lowering**
`maxParallel` mid-pass takes effect immediately while **raising** it does nothing until
the next tick — acting on a ceiling that is too low costs one scheduler interval, acting
on one that is too high costs agent containers nobody authorised.

A story run takes one slot while it runs, so `maxParallel` counts Stories, each building up
to `max_parallel_tasks` Tasks in its one pod.

### `maxAwaitingHuman` is a second, independent ceiling — a throttle, never a disengage

`max_awaiting_human` caps how many runs may sit parked on a human (`awaiting_human` +
`paused` — the same bucket `AutopilotService.AWAITING_HUMAN` derives from `classify`,
never a separately maintained status list) before phase 3 stops launching more work for
that pass. `0` is the unlimited sentinel, matching every pre-existing row and the
id-only `insertDefaults` seed.

It reuses the parameterized `AutopilotSlotCounter` seam rather than adding a second
counting method: the per-item check in `start()` is
`slotCounter.occupiedSlots(autopilotId, AWAITING_HUMAN) >= maxAwaitingHuman`, called
right after the existing `max_parallel` check and in the same per-item, re-read style —
so a human raising the ceiling mid-pass is not obeyed until the ceiling is re-read on the
next item, exactly like `max_parallel`. The status panel's `awaitingHuman` field goes
through the identical seam call (scope-wide occupancy), **not** `awaitingYou.size()` —
`awaitingYou` is attribution-scoped to this Autopilot's own runs, while `awaitingHuman`
must be occupancy-scoped like `inFlight`, for the same reason
[`2026-09-06---03-autopilot-parallelism-counts-scope-not-attribution.md`](../decisions/2026-09-06---03-autopilot-parallelism-counts-scope-not-attribution.md)
gives for `inFlight` — a multi-tenant overlay's org-scoped counter must see a member's
manually parked run too.

Reaching this ceiling **only ever stops the start loop from launching more this pass**.
It does not touch `consecutive_failures` and does not call any `disengage*` statement —
a backlog of runs waiting on a human is not a platform fault, and conflating the two
would let normal review latency spend the Autopilot's three-strikes failure budget for no
reason. See
[`2026-09-14---01-max-awaiting-human-throttle.md`](../decisions/2026-09-14---01-max-awaiting-human-throttle.md).

### `ReadinessAuthMode`

The Autopilot has to resolve blockers that live in other Epics — that is the case it
exists to work through — and authorising that read needs to know what the caller can be
checked *against*.
[`ReadinessAuthMode`](../../api-server/src/main/java/com/choruskube/core/service/ReadinessAuthMode.java)
names the three worlds:

| Mode | Authorization call | `contextId` | Callers |
|---|---|---|---|
| `PUBLIC` | `checkOrgAccess(type, id)` — request-scoped | `null` | list/graph/timeline read paths |
| `INTERNAL_RUN` | `assertSameOrg(type, id, "workflow_run", contextId)` | the calling run | the `/internal/**` agent paths |
| `AUTOPILOT` | `assertSameOrg(type, id, "autopilot", contextId)` | the Autopilot | `AutopilotService.computeFrontier`, `StoryRunService.startForAutopilot` |

`AUTOPILOT` exists because the timer thread has neither a request context nor a calling
run: org is derived from the data instead of from a caller's token. Two call sites fail
closed rather than guess, and both are worth preserving:
`EpicReadinessAssembler.resolveExternalBlocker`'s mode switch is a switch *statement*
(which javac does not exhaustiveness-check) so it carries a throwing `default`, and
`DefaultRoadmapGraphService.usesInternalRunListing` rejects `AUTOPILOT` explicitly
rather than letting a `mode == INTERNAL_RUN` boolean silently route a future mode to the
request-scoped listing.

## The start path

Phase 3 calls
[`StoryRunService.startForAutopilot`](../../api-server/src/main/java/com/choruskube/core/service/StoryRunService.java),
which shares its body with the manual `start()` (`POST /api/v1/stories/{id}/run`) through a
private `start(storyId, autopilotId)`. The shared part is what makes the two entry points safe
against each other.

```mermaid
sequenceDiagram
    autonumber
    participant AP as AutopilotService (phase 3)
    participant SR as StoryRunService
    participant DB as PostgreSQL
    participant RS as RunService
    participant U as User (Start run button)

    AP->>SR: startForAutopilot(storyId, autopilotId) — plain @Transactional
    SR->>SR: assertSameOrg("story", storyId, "autopilot", autopilotId)
    Note over SR,DB: start(storyId, autopilotId) — both entry points converge here
    SR->>DB: findWithLockById(storyId) — PESSIMISTIC_WRITE
    DB-->>SR: row locked

    U->>SR: POST /stories/{id}/run → start(storyId)
    SR->>SR: checkOrgAccess("story", storyId)
    SR->>DB: findWithLockById(storyId)
    Note right of DB: blocks on the row lock

    SR->>SR: entityManager.refresh(story)
    SR->>SR: open-run guard: none ✓
    SR->>SR: requireStartable — eligibility over fresh reads (Autopilot only)
    SR->>RS: startRun(request) — performs the run-quota check itself
    RS-->>SR: RunResponse
    SR->>DB: run.storyId = story, run.autopilotId = id, save
    SR->>DB: commit → row lock released

    DB-->>SR: manual path acquires the lock
    SR->>SR: entityManager.refresh(story)
    SR->>SR: open-run guard: the Story has a live run
    SR-->>U: ConflictException → HTTP 409
```

Four details are easy to remove by accident:

- **The row lock is on the Story, and it is what resolves the race.** Nothing upstream
  covers it: the tick lease is keyed on `autopilot.id` and serialises pass against pass,
  and the manual path takes no lease at all. Under READ COMMITTED both starters would
  otherwise find no open run and both pass the guard. The loser would then fail on the
  per-Story live-run index at commit: a database error rather than the 409 the tick reads as a
  lost race, so it would count toward the failure breaker.
- **`entityManager.refresh` is not defensive.** The locking finder returns the instance
  *already in the persistence context*, still carrying the state read before the lock
  was granted — precisely the state the winner invalidated while the loser queued. Only
  an explicit refresh re-reads it, and the run's `story_request` is composed from it.
- **The open-run guard also holds a completed run.** Until the reconciler records a completed
  run's plan as the Story's next version, the Story counts as having an open run: a run started
  in that gap would plan without the plan the finished run approved. A completed run with no plan
  to record (no Approve Plan approval after a Plan pass, as when the Supervisor routes Plan
  straight to Build) holds nothing: the guard, the reconciler and retention read the one rule the
  record reads (`WorkflowRunRepository.RECORDABLE`), so no Story waits on a run that cannot record.
- **The attribution is stamped on a re-fetch.** `CreateRunRequest` carries neither
  `story_id` nor `autopilot_id`, so both are set on the run after `startRun` returns.
  `autopilotId` is `null` for a manual start, and that null is how the Autopilot tells
  its own in-flight work from a human's.

An Autopilot start also checks the Story again once it holds the lock. The sweep read its
blockers, Tasks and runs before the lock, so `requireStartable` runs the sweep's eligibility
predicate (`StoryRunEligibility#isStartable`) over fresh reads. A blocker or a held run added
since the sweep ends the start with a `ConflictException`; otherwise the Autopilot would
restart a run a human just cancelled.

The resulting `ConflictException` reaches the caller as **409** via
`GlobalExceptionHandler`. When the Autopilot is the loser, phase 3 treats that 409 as
"the roadmap moved under the plan", records it as a `whyIdle` note without touching the
breaker, and continues with the next Story — see below.

## Failure model

### Classification

`AutopilotService.classify(WorkflowRunStatus)` is a switch **expression with no
`default`**, so adding a tenth run status is a compile error here rather than a value
that silently occupies no slot and settles as nothing.

| `WorkflowRunStatus` | Occupies a slot | Settles as | Reported bucket |
|---|---|---|---|
| `pending`, `running` | ✅ | — (not finished) | — |
| `awaiting_human`, `paused` | ❌ | — (not finished) | `awaitingYou` |
| `awaiting_retry` | ❌ | **FAILURE** | `needsAttention` |
| `completed` | ❌ | SUCCESS | — |
| `failed` | ❌ | **FAILURE** | — |
| `cancelled`, `blocked` | ❌ | NEUTRAL | — |

`cancelled` is neutral because a human cancelling a run is not the Autopilot failing —
and it must not leave stale failure credit behind either, so it settles with no effect on
the counter. `blocked` is neutral too: the run's work waits on work outside its Story, which
is not a platform fault, and the Story is started again once that work is done.

### Settle and the breaker

```mermaid
flowchart TD
    Q["runRepo.findByAutopilotIdAnd<br/>AutopilotSettledAtIsNullAndStatusIn(id, SETTLEABLE)"]
    C{"classify(status).settle()"}
    S["successes++"]
    F["failures++"]
    N["counter untouched"]
    M["stamp autopilot_settled_at = now<br/>→ never classified again"]
    D{"any failure in the batch?"}
    AF["addFailures(id, n) — arithmetic in the DB"]
    RF["resetFailures(id)"]
    B{"consecutive_failures >= FAILURE_LIMIT (3)?"}
    DIS["disengageWithReason(...)<br/>skip phases 2-3, still REPORT"]
    GO["PROCEED"]

    Q --> C
    C -->|SUCCESS| S --> M
    C -->|FAILURE| F --> M
    C -->|NEUTRAL| N --> M
    M --> D
    D -->|yes| AF --> B
    D -->|"no, but successes > 0"| RF --> GO
    B -->|yes| DIS
    B -->|no| GO
```

**Idempotence comes from the marker column, not from a `last_tick_at` window.**
`awaiting_retry` is a durable *status*, not an event, so any unrelated re-save of a dead
run (a node-execution update, for instance) would put it back inside such
a window and count it as a fresh failure — three touches of one dead run would disengage
the Autopilot on their own.

A mixed batch resolves as **any failure wins**: one `completed` alongside one `failed`
must increment rather than reset, or the outcome would depend on the row order the query
happened to return.

The counter is incremented **in the database**
(`SET consecutive_failures = consecutive_failures + :delta`), so two replicas settling
one failed run each produce 2 where a read-increment-write would lose one. `applyBreaker`
therefore re-reads the count rather than carrying it — the number in
`disengaged_reason` is the number in the row.

In phase 3 the accounting is per item and immediate: a failed start calls `addFailures`
in its own short transaction, so a process that dies mid-pass has already recorded what
it learned.

### What is deliberately *not* a failure

| Signal | Handling | Why |
|---|---|---|
| `QuotaExceededException` | end the pass, add a `whyIdle` note, breaker untouched | back-pressure: the work is fine, only the moment is wrong |
| `ConflictException` from a start | skip that Story, continue the pass | the Story is no longer the startable Story the frontier was swept for — someone started it, a blocker was added, or its run was cancelled since the sweep. Three lost races would otherwise disengage for no reason |
| lease loss on renew | abandon the pass silently | this instance simply stopped being the one allowed to do the work |
| `cancelled` or `blocked` run | settles, counter unchanged | a human cancelling is not a platform fault, and a blocked Story is started again once its blocker is done |
| a scope that cannot be bound (throw from the binder) | propagates, skipping `settle` entirely | a platform fault must not spend an installation's failure budget |

`QuotaExceededException` lives in
[`com.choruskube.core.exception`](../../api-server/src/main/java/com/choruskube/core/exception/QuotaExceededException.java)
rather than in whatever enforces quotas, precisely because core callers must be able to
`catch` it to make this distinction — they cannot catch a class they do not have.
`QuotaChecker` implementations outside this repository must throw that class.

### Task closure — part of the run finishing

A Task is done when its work has merged, and the Autopilot's frontier only advances when
Tasks close. Closing is not a separate process watching for merges. It is the last step
of the state change that finishes the run.
[`TaskSettlementService`](../../api-server/src/main/java/com/choruskube/core/service/TaskSettlementService.java)
settles a run's Tasks inside the same transaction that moves the run to a terminal status.
Both places that do that call it: the orchestrator's status report
(`InternalRunService.updateRunStatus`) and a human's cancel (`RunService.cancelRun`).

A story run has no Task of its own, so it settles its whole Task set
([`StoryRunTaskService#settle`](../../api-server/src/main/java/com/choruskube/core/service/StoryRunTaskService.java)):

- **the run registered at least one pull request, and every one has merged:** each Task merged
  in the run is done, and its linked issue closes after commit. A Task the run started or
  built but did not merge goes back to `backlog`;
- **any other finish** (`blocked` included): every Task the run started, built or merged goes
  back to `backlog`.

Settlement keys on the pull requests, not on the run's status, so a run cancelled after every
pull request merged still closes its merged Tasks. A run with a Task of its own closes that Task
only when all of these hold:

- the run is the Task's latest run;
- the Task is still `in_progress`;
- the run registered at least one pull request, and every one has merged.

Any other case is left alone, so a repeated report is a no-op.

A Task whose work merged outside ChorusKube closes by that rule. Closing it as delivered
starts a Delivery Check run with the named pull requests registered on it. The run's one gate
approves itself as it opens and has the Worker verify each pull request is merged into its
repository's default branch, recording it as merged. The run's finish then settles the Task here
like any other (see [2026-11-21---01](../decisions/2026-11-21---01-a-task-delivered-elsewhere-closes-through-a-delivery-check-run.md)).

Two properties of the flow make this enough on its own:

- **The merges are already recorded.** Final Approval merges the run's pull requests and
  commits `merged_at` before it signals the workflow, so nothing can finish the run until
  the merges are visible (see [2026-10-11---02](../decisions/2026-10-11---02-async-gate-finalize-on-the-worker.md)).
- **There is no gap to sweep.** The finish and the closure commit together or not at all.
  A failure closing the Task rolls the finish back, and the orchestrator retries its
  report. The linked GitHub issue and the UI events wait for the commit, so a rolled-back
  finish announces nothing.

What it replaced, and why: a reconciler used to poll GitHub every two minutes for every
unmerged pull request, close Tasks it found settled, and disengage the Autopilot when
GitHub could not be read. Once Final Approval recorded its own merges, that poll only
re-read pull requests that could never change anything. Its timeouts were the only thing
disengaging the Autopilot. The full reasoning is in
[2026-10-08---04](../decisions/2026-10-08---04-task-closes-with-its-run.md).

A hand merge outside Final Approval no longer closes a Task. Close such a Task with
**Close as delivered**, which starts that Delivery Check.

## Extension points

The core runs single-tenant; a downstream implementation may supply real multi-tenant
behaviour. Five seams exist for that. Four use the same idiom as every other OSS seam in
this repo — a core default gated by `@ConditionalOnProperty(name = "auth.enabled",
havingValue = "false", matchIfMissing = true)` — so a downstream bean **replaces** the
core one rather than colliding with it. The fifth, `AutopilotTickOrder`, is gated
differently, and the difference carries meaning: see below.

| Seam | Core default bean | Contract |
|---|---|---|
| [`AutopilotResolver`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotResolver.java) | `SingleTenantAutopilotResolver` | Which row a caller means. `forCurrentScope()` / `getOrCreateForCurrentScope()` may read request-scoped state; `findAllEngaged()` and `forResource()` run on a timer thread and must not |
| [`AutopilotScopeBinder`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotScopeBinder.java) | `SingleTenantAutopilotScopeBinder` | Runs one pass in the scope that owns an Autopilot. Core binds nothing and just runs the pass |
| [`AutopilotCandidateSource`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotCandidateSource.java) | `AllEpicsCandidateSource` | Which Epics the frontier may draw from, keyed on `autopilotId`. Core returns every Epic |
| [`OrgScopedFeedPublisher#autopilotChanged`](../../api-server/src/main/java/com/choruskube/core/event/OrgScopedFeedPublisher.java) | `DefaultOrgScopedFeedPublisher` | Where the status snapshot is published. Core sends it to `/topic/autopilot` |
| [`AutopilotTickOrder`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotTickOrder.java) | `ShufflingTickOrder` (not a bean — see below) | The order one tick visits the engaged Autopilots in. Must return a permutation |

### `AutopilotTickOrder`, and why its gate differs

Which Autopilots are engaged is a fact about the data; which one goes first is a
scheduling policy. They used to share one answer — a resolver has to sort by *something*
for its query to be well defined, and whatever it sorted by silently became the tick
order, on every tick, forever. The last Autopilot in that order was last every time, and
every replica walked the identical list and contended for the identical lease in lockstep
before finding work.

The seam may only **reorder**. `tick()` checks that the result is a permutation of its
input and throws otherwise, for the same reason `AutopilotScopeBinder` says "throw rather
than skip": an id quietly dropped leaves that Autopilot engaged, ticking and permanently
idle — no start, no exception, no failure counted, and a panel still reporting a healthy
`last_tick_at`. Admission control is a reasonable thing to want, but it must be a decision
the system can see rather than arriving disguised as an ordering.

The default is **not a bean**. `AutopilotService` holds it behind an `ObjectProvider` and
falls back to `ShufflingTickOrder` when nothing is registered, so an implementation
replaces it simply by existing. `@ConditionalOnMissingBean` would be the obvious
alternative and is unsafe here — it is only reliable inside auto-configuration, and in an
ordinary `@Configuration` it is evaluated when that class is parsed, so whether it sees a
downstream bean depends on scan order. The `auth.enabled` idiom the other four use is also
wrong for this one, and that is the distinction worth carrying away: **the gate encodes
whether a safe default exists.** Those seams have none — falling back to "every Epic in
the installation" would be a scope leak — so their core bean is absent downstream and the
context refuses to start without a replacement. Ordering has a safe default, so requiring
an implementation to supply one would be asking for something it may not care about.

The shape is always the same: **core declares and invokes the boundary; a downstream
implementation decides what it means.** `tick()` is core code, so core is the only place
that can put a scope around a pass — left downstream, that becomes AOP around a core
method, and the `finally` that must never be missed would exist at every site someone
later adds instead of once in one reviewed place.

### `AutopilotScopeBinder`'s contract

Stated in full in the interface javadoc; summarised here because these are the clauses a
new implementation gets wrong:

1. **Unbind in a `finally`.** One scheduler thread runs every pass in turn, so state left
   bound is picked up by the next pass — one scope's work attributed to another, which is
   the defect class this seam exists to prevent, reintroduced by the fix for it.
2. **Resolve the scope from `autopilotId`,** not from ambient state; on this thread there
   is none, and whatever a thread-local happens to be holding belongs to somebody else.
3. **Do not swallow.** The caller isolates passes from one another and re-throws the first
   failure; both depend on seeing the exception, and a binder that caught it would also
   keep the failure breaker from ever noticing a broken installation.
4. **Restore, do not clear.** A scope is often already bound — `POST /api/v1/autopilot/tick`
   runs `tick()` on a request thread, and the e2e suite drives exactly that endpoint — so
   put the previous value back rather than clearing to empty. This is a routine path, and
   the one a scheduler-only test never reaches.
5. **Run the pass exactly once, on the calling thread, and throw rather than skip.** An
   implementation that resolves the scope optionally and runs the pass only on success
   does nothing at all otherwise: no exception, no failure recorded, nothing logged, and
   an Autopilot that is engaged and permanently idle.

Plus one property about transactions: an implementation **must hold no transaction open
around the pass**. Reading its own state first is fine — resolving which scope owns an
Autopilot is a database read — but that read must not still be inside an open transaction
when the pass runs. A `@Transactional` on the implementation is enough to merge the four
phases and the lease back into one long transaction, and `tick()`'s assertion runs
*before* the binder, so it cannot see one opened there.

`AutopilotService.tick()` reaches a pass **only** through the binder. Because the core
binder is a pass-through and cannot show the difference behaviourally, that is pinned
structurally by `AutopilotServiceTest#tick_reachesThePassOnlyThroughTheScopeBinder`.

### Row creation and the ownership event

`getOrCreateForCurrentScope()` returns `Resolved(UUID id, boolean created)`. An
implementation **reports** the insert and stops there; `AutopilotService.ensureRow()`
publishes `MappableCreated.of("autopilot", id)` off that flag, in the same transaction as
the insert. Publishing is not an obligation on implementations on purpose: an obligation
is something an implementer can forget, and forgetting this one is silent, whereas
reporting `created` untruthfully is loud. This is also why creation lives on the request
path only — `findAllEngaged()` never creates.

`findAllEngaged()` must return **at most one Autopilot per scope**. Two concurrent
first-writes can leave an orphan row, and handing the scheduler both would mean two passes
over one scope, each counting the other's containers as free capacity.

`"autopilot"` is the resource-type string used by the ownership event and by
`assertSameOrg("story", storyId, "autopilot", autopilotId)`; a downstream implementation has
to recognise it.

## API and realtime

[`AutopilotController`](../../api-server/src/main/java/com/choruskube/core/controller/AutopilotController.java)
— every handler carries a **method-level** `@PreAuthorize` (a class-level annotation does
not satisfy the security-annotation completeness test).

| Verb | Path | Guard | Notes |
|---|---|---|---|
| `GET` | `/api/v1/autopilot` | `@orgSecurity.canRead()` | never inserts; a disengaged Autopilot gets no `nextUp` at all, since an ordered list for something that will start nothing is a fiction |
| `PATCH` | `/api/v1/autopilot` | `@orgSecurity.canOperate()` | `maxParallel`, `maxAwaitingHuman`; either null leaves that ceiling unchanged, independently of the other |
| `POST` | `/api/v1/autopilot/engage` | `canOperate()` | also clears `consecutive_failures` and `disengaged_reason` |
| `POST` | `/api/v1/autopilot/disengage` | `canOperate()` | never touches in-flight runs; clears `disengaged_reason`, because a human switching it off is not a fault and the UI renders that field as a fault banner |
| `POST` | `/api/v1/autopilot/tick` | `canOperate()` | runs one tick synchronously — the hook that makes the e2e suite deterministic instead of timing-dependent |

All five return `AutopilotStatusResponse` (`engaged`, `maxParallel`, `maxAwaitingHuman`,
`inFlight`, `slots`, `awaitingHuman`, `nextUp`, `whyIdle`, `awaitingYou`, `needsAttention`,
`heldTasks`, `consecutiveFailures`, `disengagedReason`, `lastTickAt`), with
`AutopilotTaskRef(taskId, title, runId, status, storyId, epicId, kind)` in the four lists. A
`kind = "story"` item is a Story's own run and has no `taskId`: `nextUp` holds only those, one
per Story the next tick would start. `runId` is null in `nextUp`, and `status` follows it: the
item's own status where there is no run, the run's status where there is. `heldTasks` lists
the Tasks a finished run left `in_progress` and the Stories a failed or cancelled story run
holds.
`awaitingHuman` is scope-wide occupancy of the `maxAwaitingHuman` ceiling through
`AutopilotSlotCounter`, not the size of the (attribution-scoped) `awaitingYou` list.

`whyIdle` is the trust-critical field. An unattended dispatcher that has stopped for a
structural reason — at capacity, no startable Story, a Story held by its failed or cancelled
run, an Epic with no Tasks blocking everything downstream, a run stuck in `pending` holding a
slot, a registered pull request with no number, which Final Approval can never merge — has to
read differently from one that has silently died.

The same payload is published over STOMP to **`/topic/autopilot`** on every engage,
disengage, update, and **every tick** (including ticks that started
nothing — `last_tick_at` moved, and an idle Autopilot must not look like a dead one). The
whole status is the payload rather than a bare signal, because a subscriber that responded
to a signal by refetching would race the transaction that produced it. The web UI writes
the payload straight into its query cache and never polls this topic.

## Configuration

| Property | Default | Effect |
|---|---|---|
| `choruskube.autopilot.enabled` | `${AUTOPILOT_ENABLED:true}` | Gates the `AutopilotReconciler` bean. Set to `false` in `docker-compose.e2e.yaml` (the e2e suite drives `POST /tick` instead). The test profile sets `choruskube.scheduling.enabled=false`, which stops every `@Scheduled` tick, this one included (an engaged Autopilot would start real runs during the suite) |
| `choruskube.autopilot.interval` | `${AUTOPILOT_INTERVAL:PT30S}` | `@Scheduled(fixedDelayString = ...)` |
| `choruskube.autopilot.tick-lease-ttl` | `PT5M` | Lease TTL. **Refuses to start below 30s** — see below |
| `choruskube.autopilot.stale-pending-after` | `PT15M` | How long a `pending` run may hold a slot before it is named in `whyIdle`. Surfaced, never reaped: cancelling a run whose workflow may in fact be running is the worse mistake |
| `choruskube.instance-id` | random UUID per process | The lease owner. Configurable so a deployment can make the owner recognisable in the row, and so tests can stand in for a second instance |

Only the first two are declared in `application.properties`; the rest exist as `@Value`
defaults on the `AutopilotService` constructor.

## Things a reader gets wrong from the names alone

**The single-transaction, advisory-lock tick is superseded.** An earlier design had
`tick()` as one `@Transactional` method guarded by `pg_advisory_xact_lock(autopilot.id)`.
That structure was the single root cause of four separate defects (a human's Disengage
reverted by a write-back minutes older than it; the emergency stop queued behind a whole
pass; a tick unable to observe the runs it had just started; a panel reporting a stale
`engaged`). It is gone. `pg_advisory_xact_lock` is transaction-scoped and could not
survive the split — a phase-1 lock releases at phase 1's commit, leaving phases 2–4
unprotected, which is exactly how two instances break `maxParallel`.
`LockService.acquireLock(UUID)` was deleted with it; the surviving
`LockService.acquireOrgRunLock(UUID)` has no core caller and exists only as a seam.

**`startForAutopilot` is not `REQUIRES_NEW`.** It was, while the tick was one long
transaction wrapped around every start. It is now plain `@Transactional`, because the
tick calls it from no transaction at all, one top-level transaction per Story: there is no
parent to poison, and no parent whose snapshot predates the commits. Re-adding
`REQUIRES_NEW` would recreate the nesting that caused both problems, on a second pooled
connection nothing needs.

**`AutopilotRepository` is not a `JpaRepository`, and that is the design.** It extends
plain `Repository<Autopilot, UUID>` and exposes no `save`, no `saveAndFlush`, no `merge`,
so there is no way to write the row by reading it, changing a field and writing it back.
Every write is a single-statement UPDATE that carries `updated_at` explicitly (bulk JPQL
bypasses lifecycle callbacks, which is why `Autopilot` has none — a `@PreUpdate` there
would silently never fire). `flushAutomatically` + `clearAutomatically` on each statement
is what makes "write, then re-read" correct and replaces the `entityManager.refresh` calls
the previous design needed. `AutopilotServiceTest#nothingCanWriteTheAutopilotRowThroughTheEntity`
fails loudly if `extends JpaRepository` comes back. This also makes `@DynamicUpdate` on
the entity a plain optimisation rather than the correctness mechanism it used to be.

**A too-short lease TTL is a silent outage, not a narrower safety margin.** If the lease
is shorter than a pass, it has already expired by the time phase 1 commits: every renewal
fails, every pass abandons after settling, and nothing is ever started again — while phase
1 keeps stamping `last_tick_at`, so the panel reports a healthy tick forever. That is why
the constructor asserts a 30-second floor and refuses to start below it. Thirty seconds is
a floor, not a recommendation; a real pass includes a readiness sweep and several
container starts, and the default is ten times it.

**`paused` is an "awaiting you" status, not a slot holder.**
Conversely `awaiting_retry` is simultaneously a FAILURE for the breaker and a permanent
`needsAttention` entry, because the Autopilot never retries it.

**Phase 4 re-reads everything.** It does not report what phase 2 believed. A disengage
that landed mid-pass has to show as off — at exactly the moment someone is watching to
confirm the stop worked — and the starts committed on their own connections.

## Code map

| File | Role |
|---|---|
| [`AutopilotService.java`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotService.java) | The controller: `tick()` loop, lease, four phases, breaker, frontier, status building |
| [`AutopilotReconciler.java`](../../api-server/src/main/java/com/choruskube/core/reconciler/AutopilotReconciler.java) | Schedule and failure boundary |
| [`AutopilotRepository.java`](../../api-server/src/main/java/com/choruskube/core/repository/AutopilotRepository.java) | Every write as one statement; the three lease statements |
| [`Autopilot.java`](../../api-server/src/main/java/com/choruskube/core/model/Autopilot.java) | The entity — no generator, no lifecycle callbacks |
| [`AutopilotResolver.java`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotResolver.java) | Which row a caller means |
| [`AutopilotScopeBinder.java`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotScopeBinder.java) | Scope boundary around one pass |
| [`AutopilotCandidateSource.java`](../../api-server/src/main/java/com/choruskube/core/service/AutopilotCandidateSource.java) | Which Epics are in scope |
| [`TaskSettlementService.java`](../../api-server/src/main/java/com/choruskube/core/service/TaskSettlementService.java) | Settles a run's Tasks, a story run's whole set included, in the transaction that finishes the run |
| [`StoryRunService.java`](../../api-server/src/main/java/com/choruskube/core/service/StoryRunService.java) | `start` / `startForAutopilot` — row lock on the Story, refresh, re-check, attribution |
| [`StoryRunEligibility.java`](../../api-server/src/main/java/com/choruskube/core/service/StoryRunEligibility.java) | What makes a Story startable or held |
| [`EpicReadinessAssembler.java`](../../api-server/src/main/java/com/choruskube/core/service/EpicReadinessAssembler.java) | Dependency statuses, shared with the board |
| [`TaskOrderingStrategy.java`](../../api-server/src/main/java/com/choruskube/core/service/TaskOrderingStrategy.java) | The frontier comparator, `itemComparator` |
| [`AutopilotController.java`](../../api-server/src/main/java/com/choruskube/core/controller/AutopilotController.java) | The five endpoints |
| [`AutopilotPage.tsx`](../../web-ui/src/pages/AutopilotPage.tsx) / [`useAutopilot.ts`](../../web-ui/src/hooks/useAutopilot.ts) | The control surface and its live subscription |

## See also

- [ARCHITECTURE.md](../../ARCHITECTURE.md) — the platform overview this sits inside
- [CONTRIBUTING.md](../../CONTRIBUTING.md) — how to build and test changes
