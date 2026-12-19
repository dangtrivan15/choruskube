import { test, expect } from "../fixtures";
import { uniqueName, TestApiClient, type Epic, type Story, type WorkflowRun } from "../helpers/api-client";

// The Autopilot is a SINGLETON with no per-org/per-worker scope filter:
// its candidate source is every Epic on the board, and `POST /tick` is the only thing that
// advances it in this stack — `AUTOPILOT_ENABLED=false` on the api-server in
// docker-compose.e2e.yaml keeps AutopilotReconciler's 30s scheduler off, precisely so that
// engaging the singleton from a Playwright worker cannot start work on Stories created by OTHER
// parallel workers on a timer nobody in this suite controls.
//
// That does not make `POST /tick` itself free of the same hazard: any call this file makes starts
// a story run on every startable Story on the WHOLE board — one with a backlog Task, or with no
// Task at all, and nothing unfinished outside it in its way — up to `maxParallel` slots, not just
// this worker's own. A stray run parks at Approve Plan and leaves that Story's Tasks in backlog,
// but it is a live run on the Story, so a spec that then starts a run on that Story itself gets a
// 409. There is no scope to filter by, so the mitigations here are damage limitation, not
// elimination:
//   - `test.describe.configure({ mode: "serial" })` keeps this file's own tests on one worker, so
//     they never race each other over the shared `maxParallel`/`engaged` state.
//   - Every tick asks for one free slot at a time, retried a bounded number of times, never an
//     unbounded ceiling; this file's Epics are high priority so a tick reaches them first.
//   - `afterEach` cancels the newest story run of every Story this file made, and every run a tick
//     here started on another spec's Story, then deletes its Epics, so nothing it leaves is
//     startable by a later tick or parked under this Autopilot; `afterAll` disengages.
// Slot counts (`inFlight`, `awaitingHuman`) are deployment-scoped: a multi-tenant overlay counts
// every run in the tenant, so other workers' runs move them between a read and the tick that
// follows it. No assertion here may rest on such a count holding still.
test.describe.configure({ mode: "serial" });

// A tick works the board in priority order, and every other spec's Story with backlog work is
// startable: at any lower priority, a tick starts those before it reaches this file's Stories.
const AHEAD_OF_THE_BOARD = "high";

// An agent's mock plan, from a cold pod to the Approve Plan gate.
const PLAN_GATE_TIMEOUT_MS = 180_000;

// Every status a run still counts as live in: a live run on a Story refuses another start on it.
const LIVE_RUN_STATUSES = ["pending", "running", "awaiting_human", "paused", "awaiting_retry"];

/** This Autopilot's live runs, newest first per status. The list carries no Story, only the attribution. */
async function liveAutopilotRuns(api: TestApiClient): Promise<WorkflowRun[]> {
  const pages = await Promise.all(LIVE_RUN_STATUSES.map((status) => api.listRuns(status)));
  return pages.flatMap((page) => page.content).filter((run) => run.autopilotId);
}

/**
 * A run that finished before the cleanup reached it refuses the cancel with a 400; any other failure
 * leaves a live run behind that a later start refuses, so it fails the test here instead.
 */
function ignoreAFinishedRun(error: unknown): void {
  if (!(error instanceof Error) || !/→ 400: .*Cannot cancel a run that is already/.test(error.message)) throw error;
}

/**
 * Ticks with one free slot until the Story has a story run, and returns that run. The slot can go to
 * another worker's Story first, so a bounded number of ticks absorbs it.
 */
async function tickUntilStarted(api: TestApiClient, storyId: string): Promise<WorkflowRun> {
  for (let attempt = 0; attempt < 10; attempt++) {
    const status = await api.getAutopilot();
    await api.updateAutopilot({ maxParallel: status.inFlight + 1 });
    await api.tickAutopilot();
    const latest = (await api.getStory(storyId)).latestRun;
    if (latest) return api.getRun(latest.id);
  }
  throw new Error(
    `Autopilot never started a run on Story ${storyId} after 10 ticks — see the cross-worker slot ` +
      "contention note in this file's top-of-file comment.",
  );
}

test.describe("Autopilot", () => {
  const epicsMade: string[] = [];
  const storiesMade: string[] = [];
  let liveBeforeTheTest = new Set<string>();

  test.beforeEach(async ({ api }) => {
    liveBeforeTheTest = new Set((await liveAutopilotRuns(api)).map((run) => run.id));
  });

  /** An Epic ahead of the board, deleted after the test. */
  async function epicFor(api: TestApiClient, projectId: string, label: string): Promise<Epic> {
    const epic = await api.createEpic({
      title: uniqueName(`Autopilot ${label} Epic`),
      description: "desc",
      softwareProjectId: projectId,
      priority: AHEAD_OF_THE_BOARD,
    });
    epicsMade.push(epic.id);
    return epic;
  }

  /** A Story with one backlog Task, whose story run the cleanup cancels. */
  async function storyWithTask(api: TestApiClient, epicId: string, label: string): Promise<Story> {
    const story = await api.createStory(epicId, {
      title: uniqueName(`Autopilot ${label} Story`),
      description: "desc",
    });
    storiesMade.push(story.id);
    await api.createTask(story.id, { title: uniqueName(`Autopilot ${label} Task`), description: "desc" });
    return story;
  }

  // A run left going parks at Approve Plan under this Autopilot, filling a later test's
  // max_awaiting_human ceiling mid-measurement; cancelling settles it without touching the breaker.
  // A Story with no Tasks has no Task to name its run, so the run is read from the Story itself.
  // Its Tasks are still in backlog once the run is cancelled, so the Epic can go too.
  // Only this file ticks (the 30s reconciler is off in this stack), so a live Autopilot run that
  // appeared during the test was started here; on another spec's Story it would park at Approve Plan
  // and refuse that spec's own start with a 409. A cancelled one refuses nothing.
  test.afterEach(async ({ api }) => {
    for (const run of await liveAutopilotRuns(api)) {
      if (!liveBeforeTheTest.has(run.id)) await api.cancelRun(run.id).catch(ignoreAFinishedRun);
    }
    for (const storyId of storiesMade.splice(0)) {
      const latest = (await api.getStory(storyId).catch(() => null))?.latestRun;
      if (latest) await api.cancelRun(latest.id).catch(ignoreAFinishedRun);
    }
    for (const epicId of epicsMade.splice(0)) {
      await api.deleteEpic(epicId).catch(() => {});
    }
  });

  test.afterAll(async () => {
    // Never touches in-flight runs (AutopilotService#disengage) — just leaves the org in the
    // resting "off" state so nothing outside this file's own tick() calls can start anything.
    await new TestApiClient().disengageAutopilot();
  });

  test("tick starts a story run for the startable Story, leaving a Story blocked by an outside Task without a run", async ({
    api,
    cloneableProject,
    autopilotPage,
  }) => {
    test.setTimeout(300_000);
    const epic = await epicFor(api, cloneableProject.id, "Frontier");
    const startable = await storyWithTask(api, epic.id, "Startable");
    const blocked = await storyWithTask(api, epic.id, "Blocked");
    // The startable Story's Task blocks the other Story's Task. It never reaches "done" here (its run
    // never gets past Approve Plan), so the blocked Story waits on unfinished work outside it for the
    // whole test.
    const [blocker] = await api.listTasks(startable.id);
    const [waiting] = await api.listTasks(blocked.id);
    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blocker.id,
      blockedItemType: "task",
      blockedItemId: waiting.id,
    });
    await api.engageAutopilot();

    // The frontier offers the startable Story as one Story item, and never the blocked one.
    const before = await api.getAutopilot();
    expect(before.nextUp.find((ref) => ref.storyId === startable.id)).toMatchObject({
      kind: "story",
      taskId: null,
      runId: null,
      title: `Run: ${startable.title}`,
    });
    expect(before.nextUp.some((ref) => ref.storyId === blocked.id)).toBe(false);

    const run = await tickUntilStarted(api, startable.id);
    expect(run.story?.id).toBe(startable.id);
    expect(run.autopilotId).toBeTruthy();
    // A story run claims a Task only once its Build starts it.
    expect((await api.listTasks(startable.id)).map((t) => t.status)).toEqual(["backlog"]);

    const after = await api.getAutopilot();
    expect(after.nextUp.some((ref) => ref.storyId === startable.id || ref.storyId === blocked.id)).toBe(false);
    expect((await api.getStory(blocked.id)).latestRun).toBeNull();

    // Light UI corroboration: the page reflects the state the API calls above just produced.
    await autopilotPage.goto();
    await expect(autopilotPage.toggle).toHaveAttribute("aria-label", "Disengage Autopilot");
    await expect(autopilotPage.inFlight).toBeVisible();
  });

  test("a story run parked at Approve Plan is awaiting you and frees its slot: the next tick starts another Story", async ({
    api,
    cloneableProject,
  }) => {
    test.setTimeout(480_000);
    const epic = await epicFor(api, cloneableProject.id, "Slot");
    const first = await storyWithTask(api, epic.id, "Slot First");
    await api.engageAutopilot();

    const firstRun = await tickUntilStarted(api, first.id);
    await api.waitForGate(firstRun.id, "approve_plan", PLAN_GATE_TIMEOUT_MS);
    await api.waitForRunStatus(firstRun.id, ["awaiting_human"], 30_000);

    // `awaitingYou` lists only this Autopilot's own runs, so it is exact under any slot-count scope;
    // a tenant-wide `inFlight` cannot isolate the slot the parked run frees. That half is pinned by
    // AutopilotServiceIntegrationTest#tick_parkedRunFreesItsSlot_soTheNextStoryStarts.
    const parked = await api.getAutopilot();
    expect(parked.awaitingYou.find((ref) => ref.runId === firstRun.id)).toMatchObject({
      kind: "story",
      taskId: null,
      storyId: first.id,
      epicId: epic.id,
      status: "awaiting_human",
      title: `Run: ${first.title}`,
    });

    // Created only now: startable any earlier, a tick handed a second slot would start it beside
    // the first.
    const second = await storyWithTask(api, epic.id, "Slot Second");
    const secondRun = await tickUntilStarted(api, second.id);
    expect(secondRun.story?.id).toBe(second.id);
    expect((await api.getRun(firstRun.id)).status).toBe("awaiting_human");
  });

  test("max_awaiting_human throttles new story runs while parked runs fill it, and starts resume below it", async ({
    api,
    cloneableProject,
  }) => {
    test.setTimeout(480_000);
    // max_parallel never withholds this test's Stories: this Epic's work sorts first, and every tick
    // below offers it a free slot, so a lack of a start can only be attributed to the
    // max_awaiting_human ceiling under test.
    const epic = await epicFor(api, cloneableProject.id, "Awaiting Human");
    const parkedStory = await storyWithTask(api, epic.id, "Awaiting Human Parked");
    const originalMaxAwaitingHuman = (await api.getAutopilot()).maxAwaitingHuman ?? 0;
    await api.engageAutopilot();

    try {
      // Started by THIS Autopilot, not by hand: SingleTenantAutopilotSlotCounter counts only this
      // Autopilot's own runs, so only such a run fills the ceiling below in every deployment.
      const parkedRun = await tickUntilStarted(api, parkedStory.id);
      await api.waitForGate(parkedRun.id, "approve_plan", PLAN_GATE_TIMEOUT_MS);
      await api.waitForRunStatus(parkedRun.id, ["awaiting_human"], 30_000);

      // A ceiling of 1, which the parked run fills by itself: a ceiling equal to the current count
      // lifts as soon as any other parked run leaves it. Set before the gated Story exists, so no
      // pass ever sees it startable under a looser ceiling.
      const parked = await api.getAutopilot();
      expect(parked.awaitingYou.some((ref) => ref.runId === parkedRun.id)).toBe(true);
      expect(parked.awaitingHuman ?? 0).toBeGreaterThanOrEqual(1);
      await api.updateAutopilot({ maxParallel: parked.inFlight + 10, maxAwaitingHuman: 1 });
      const gated = await storyWithTask(api, epic.id, "Awaiting Human Gated");

      const throttled = await api.tickAutopilot();
      expect(throttled.whyIdle.some((reason) => reason.startsWith("At awaiting-human capacity"))).toBe(true);
      expect((await api.getStory(gated.id)).latestRun).toBeNull();

      // Cancelling is what removes a run from the awaiting-human bucket (AutopilotService#classify
      // has no bucket for `cancelled`), and it holds its Story, so the parked Story is not restarted.
      await api.cancelRun(parkedRun.id);
      expect((await api.getAutopilot()).awaitingYou.some((ref) => ref.runId === parkedRun.id)).toBe(false);

      // Other runs may still fill a tenant-wide count after the drain, so each tick sets the ceiling
      // one above the current count.
      let gatedRun: WorkflowRun | undefined;
      for (let attempt = 0; attempt < 10 && !gatedRun; attempt++) {
        const status = await api.getAutopilot();
        await api.updateAutopilot({
          maxParallel: status.inFlight + 1,
          maxAwaitingHuman: (status.awaitingHuman ?? 0) + 1,
        });
        await api.tickAutopilot();
        const latest = (await api.getStory(gated.id)).latestRun;
        if (latest) gatedRun = await api.getRun(latest.id);
      }
      expect(gatedRun?.story?.id).toBe(gated.id);
      expect((await api.getStory(parkedStory.id)).latestRun?.id).toBe(parkedRun.id);
    } finally {
      // Never leaves a ceiling behind that would poison a sibling serial test in this file.
      await api.updateAutopilot({ maxAwaitingHuman: originalMaxAwaitingHuman });
    }
  });

  test("a Story whose run was cancelled is held and named, and its run is badged", async ({
    api,
    cloneableProject,
    autopilotPage,
    runMonitorPage,
  }) => {
    test.setTimeout(300_000);
    const epic = await epicFor(api, cloneableProject.id, "Held");
    const story = await storyWithTask(api, epic.id, "Held");
    await api.engageAutopilot();

    const run = await tickUntilStarted(api, story.id);

    // Zero headroom from here on: nothing below this line needs a start, and the 30s reconciler
    // is off in this stack, so no further Story is started on this test's account.
    const afterStart = await api.getAutopilot();
    await api.updateAutopilot({ maxParallel: Math.max(1, afterStart.inFlight) });

    // The attribution half: this run has an autopilot_id, so the header badges it. A run a
    // person started carries no badge — covered by RunHeader's unit test.
    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.autopilotBadge).toBeVisible();

    // A cancel is a person's decision, so the Autopilot holds the Story rather than starting it again.
    await api.cancelRun(run.id);

    // No tick needed: GET /autopilot runs the same frontier sweep (AutopilotService#snapshot), so the
    // held list is computed on read.
    const status = await api.getAutopilot();
    expect(status.heldTasks.find((ref) => ref.runId === run.id)).toMatchObject({
      kind: "story",
      taskId: null,
      storyId: story.id,
      epicId: epic.id,
      status: "cancelled",
      title: `Run: ${story.title}`,
    });
    expect(status.nextUp.some((ref) => ref.storyId === story.id)).toBe(false);
    expect(status.whyIdle).toContain(
      `Story run ${run.id} for '${story.title}' was cancelled — start it again from the Story page or delete the run`,
    );

    await autopilotPage.goto();
    await expect(autopilotPage.heldTasks).toContainText(`Run: ${story.title}`);
  });

  test("POST /tasks/{id}/start returns 409 for a blocked Task", async ({ api, workerRepo }) => {
    const epic = await api.createEpic({
      title: uniqueName("Autopilot 409 Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("Autopilot 409 Story"),
      description: "desc",
    });
    const blockingTask = await api.createTask(story.id, {
      title: uniqueName("Autopilot 409 Blocking Task"),
      description: "desc",
    });
    const blockedTask = await api.createTask(story.id, {
      title: uniqueName("Autopilot 409 Blocked Task"),
      description: "desc",
    });

    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blockingTask.id,
      blockedItemType: "task",
      blockedItemId: blockedTask.id,
    });

    try {
      // This is TaskService#start's own readiness gate (ReadinessAuthMode.PUBLIC) — it never
      // touches the Autopilot singleton, so this test needs no engage/tick at all.
      // Matched on the message: a Task under an undesigned Story is refused with a 409 too, and
      // the blocked check answers first.
      await expect(api.startTask(blockedTask.id)).rejects.toThrow(/→ 409:.*Cannot start a blocked Task/);

      const tasks = await api.listTasks(story.id);
      const stillBlocked = tasks.find((t) => t.id === blockedTask.id);
      expect(stillBlocked?.status).toBe("backlog");
    } finally {
      // Safe here (unlike the two tests above): the 409 means nothing ever started, so both
      // Tasks are still in backlog and DefaultEpicService#delete allows the delete.
      await api.deleteEpic(epic.id);
    }
  });
});
