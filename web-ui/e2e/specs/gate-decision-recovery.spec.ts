import { randomUUID } from "node:crypto";
import { test, expect } from "../fixtures";
import {
  uniqueName,
  type Epic,
  type GateDecisionTrace,
  type TestApiClient,
  type WorkflowRun,
} from "../helpers/api-client";
import {
  containerState,
  pauseContainer,
  stackServiceContainer,
  startContainer,
  unpauseContainer,
} from "../helpers/docker";

/**
 * A gate decision is decided exactly once, whatever happens around the click. Every gate a new run
 * opens is marked for Workflow Update intake, so each click here goes through the `human-decision`
 * Update and its claim, never the `human-decision-<gate>` signal:
 *
 * - a click resent under its key, while the first send is still in flight and after it, gets the
 *   first one's answer and decides nothing twice;
 * - a click while the orchestrator is frozen is answered 503 with nothing recorded, and the gate
 *   takes a fresh click once it is back;
 * - an api-server that dies right after the claim commits, before its reply, still leaves a gate
 *   that finishes on its own once the api-server is back: the workflow retries its claim and gets
 *   the claim already recorded;
 * - a Story run's Approve Plan and Final Approval are decided the same way.
 *
 * It pauses the orchestrator and crashes the api-server, which every run in flight depends on, so
 * playwright.config.ts runs it alone, after the rest of the suite.
 */

const PROJECT = "gate-decision-recovery";
const TAG = "@gate-decision-recovery";
const ALONE = "pauses the orchestrator and crashes the api-server; playwright.config.ts runs it after the suite";

// RunService answers 503 with this once a decision's accept-by time has passed unaccepted.
const NOT_ACCEPTED = "nothing was recorded";
// The intake marker the api-server records on a gate whose workflow takes decisions by Update.
const UPDATE_INTAKE = { kind: "workflow_update" };

const RUN_MS = 180_000;
const API_DOWN_MS = 30_000;
const API_HEALTHY_MS = 180_000;

/** A key for one reviewer click, made once and resent unchanged, as the web UI makes it. */
function clickKey(): string {
  return randomUUID();
}

async function startGateRun(api: TestApiClient, name: string): Promise<WorkflowRun> {
  const template = await api.getTemplateByName("e2e-human-gate");
  return api.startRun({ graphTemplateId: template.id, name: uniqueName(name) });
}

/** The gate was decided once, by the Update keyed by `key`, and never by signal. */
function expectDecidedOnceByUpdate(trace: GateDecisionTrace, gateId: string, key: string): void {
  expect(trace.decisionIntake, "the gate was marked for Update intake").not.toBeNull();
  expect(JSON.parse(trace.decisionIntake!)).toEqual(UPDATE_INTAKE);
  expect(trace.claimIds, "one claim, under the click's own key").toEqual([`${gateId}/${key}`]);
  expect(trace.acceptedUpdateIds, "one accepted Update, under the click's own key").toEqual([`${gateId}/${key}`]);
  expect(trace.decisionSignals, "no decision signal").toBe(0);
}

async function gateDecision(api: TestApiClient, runId: string, label: string): Promise<(string | null)[]> {
  return (await api.getRun(runId)).nodeExecutions.filter((n) => n.label === label).map((n) => n.decision);
}

// An Autopilot tick starts story runs board-wide in priority order; low priority puts this one last.
async function epicOnProject(api: TestApiClient, projectId: string): Promise<Epic> {
  return api.createEpic({
    title: uniqueName("E2E Gate Recovery Epic"),
    description: "Epic for gate-decision-recovery.spec.ts",
    softwareProjectId: projectId,
    priority: "low",
  });
}

/** Cleanup, not an assertion: a run that merged leaves its Tasks done, and such an Epic stays. */
async function deleteEpicUnlessDelivered(api: TestApiClient, epicId: string): Promise<void> {
  await api.deleteEpic(epicId).catch((error: unknown) => {
    const delivered =
      error instanceof Error &&
      error.message.includes("Can only delete an Epic while all of its Tasks are still in backlog");
    if (!delivered) throw error;
  });
}

test.describe("Gate decision recovery", () => {
  // In order on one worker, whatever E2E_WORKERS says: each test freezes or kills what the others use.
  test.describe.configure({ mode: "default" });

  test("a click resent under its key gets the first answer and decides the gate once", { tag: TAG }, async ({
    api,
  }) => {
    test.skip(test.info().project.name !== PROJECT, ALONE);
    test.setTimeout(RUN_MS * 2);
    const run = await startGateRun(api, "gate-resend");
    try {
      const gate = await api.waitForGate(run.id, "review_gate", RUN_MS);
      const click = { decision: "approved", clickKey: clickKey() };

      // Both sends are in flight together, as a double-click or a client retry after a lost reply.
      const [first, resent] = await Promise.all([
        api.signalNodeRaw(run.id, gate.id, click),
        api.signalNodeRaw(run.id, gate.id, click),
      ]);
      expect(first.status, first.body).toBe(200);
      expect(resent).toEqual(first);
      // A resend after the decision landed reads the recorded claim.
      expect(await api.signalNodeRaw(run.id, gate.id, click)).toEqual(first);
      // Another click is a new decision, and the gate has one already.
      const other = await api.signalNodeRaw(run.id, gate.id, { decision: "approved", clickKey: clickKey() });
      expect(other.status, other.body).toBe(409);

      await api.waitForRunCompletion(run.id, RUN_MS);
      expect(await gateDecision(api, run.id, "review_gate")).toEqual(["approved"]);
      expectDecidedOnceByUpdate(await api.getGateDecisionTrace(run.id, gate.id), gate.id, click.clickKey);
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("a click while the orchestrator is frozen is refused with nothing recorded; a fresh click decides once it is back", {
    tag: TAG,
  }, async ({ api }) => {
    test.skip(test.info().project.name !== PROJECT, ALONE);
    test.setTimeout(RUN_MS * 2 + 60_000);
    const run = await startGateRun(api, "gate-orch-paused");
    const orchestrator = await stackServiceContainer("orchestrator");
    try {
      const gate = await api.waitForGate(run.id, "review_gate", RUN_MS);
      const lost = clickKey();

      await pauseContainer(orchestrator);
      try {
        const refused = await api.signalNodeRaw(run.id, gate.id, { decision: "approved", clickKey: lost });
        expect(refused.status, refused.body).toBe(503);
        expect(refused.body).toContain(NOT_ACCEPTED);
      } finally {
        await unpauseContainer(orchestrator);
      }

      // The frozen workflow now meets the Update Temporal held for it, past its accept-by time: it
      // must refuse it. Give it the time to, then the gate must still wait for a decision.
      await new Promise((resolve) => setTimeout(resolve, 15_000));
      const after = (await api.getRun(run.id)).nodeExecutions.find((n) => n.id === gate.id)!;
      expect(after.status, "the refused click decided nothing").toBe("awaiting_human");
      const untouched = await api.getGateDecisionTrace(run.id, gate.id);
      expect(untouched.claimIds).toEqual([]);
      expect(untouched.acceptedUpdateIds).toEqual([]);

      const fresh = clickKey();
      const decided = await api.signalNodeRaw(run.id, gate.id, { decision: "approved", clickKey: fresh });
      expect(decided.status, decided.body).toBe(200);
      await api.waitForRunCompletion(run.id, RUN_MS);
      expect(await gateDecision(api, run.id, "review_gate")).toEqual(["approved"]);
      expectDecidedOnceByUpdate(await api.getGateDecisionTrace(run.id, gate.id), gate.id, fresh);
    } finally {
      await unpauseContainer(orchestrator).catch(() => {});
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("an api-server that dies after the claim commits, before its reply, leaves a gate that finishes without another click", {
    tag: TAG,
  }, async ({ api }) => {
    test.skip(test.info().project.name !== PROJECT, ALONE);
    test.setTimeout(RUN_MS * 2 + API_DOWN_MS + API_HEALTHY_MS + 60_000);
    const run = await startGateRun(api, "gate-api-crash");
    const apiServer = await stackServiceContainer("api-server");
    try {
      const gate = await api.waitForGate(run.id, "review_gate", RUN_MS);
      const key = clickKey();
      await api.haltApiServerAfterClaim(run.id, gate.id);

      let reply: { status: number; body: string } | null = null;
      try {
        reply = await api.signalNodeRaw(run.id, gate.id, { decision: "approved", clickKey: key });
      } catch {
        // The connection dropped with the process: the reviewer never heard back.
      }
      expect(reply, "the click was answered by an api-server that should have died first").toBeNull();
      await expect
        .poll(() => containerState(apiServer), { timeout: API_DOWN_MS, message: "the api-server exited" })
        .not.toBe("running");

      await startContainer(apiServer);
      await api.waitForHealthy(API_HEALTHY_MS);

      // No second click: the workflow's claim retries reach the recorded claim and settle the gate.
      await api.waitForRunCompletion(run.id, RUN_MS);
      expect(await gateDecision(api, run.id, "review_gate")).toEqual(["approved"]);
      expectDecidedOnceByUpdate(await api.getGateDecisionTrace(run.id, gate.id), gate.id, key);
    } finally {
      if ((await containerState(apiServer).catch(() => "unknown")) !== "running") {
        await startContainer(apiServer).catch(() => {});
      }
      await api.waitForHealthy(API_HEALTHY_MS).catch(() => {});
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("a Story run's Approve Plan and Final Approval are decided by Update, never by signal", { tag: TAG }, async ({
    api,
    cloneableProject,
  }) => {
    test.skip(test.info().project.name !== PROJECT, ALONE);
    test.setTimeout(540_000);
    const epic = await epicOnProject(api, cloneableProject.id);
    let runId: string | null = null;
    try {
      const story = await api.createStory(epic.id, {
        title: uniqueName("E2E Gate Recovery Story"),
        description: "Story for gate-decision-recovery.spec.ts",
      });
      await api.createTask(story.id, {
        title: uniqueName("E2E Gate Recovery Task"),
        description: "Task for gate-decision-recovery.spec.ts",
      });
      const run = await api.startStoryRun(story.id);
      runId = run.id;

      const plan = await api.waitForGate(run.id, "approve_plan", 180_000);
      const planKey = clickKey();
      await api.signalNode(run.id, plan.id, { decision: "approved", clickKey: planKey });

      const finalApproval = await api.waitForGate(run.id, "final_approval", 300_000);
      const finalKey = clickKey();
      await api.signalNode(run.id, finalApproval.id, { decision: "approved", clickKey: finalKey });
      await api.waitForRunCompletion(run.id, 150_000);

      expectDecidedOnceByUpdate(await api.getGateDecisionTrace(run.id, plan.id), plan.id, planKey);
      expectDecidedOnceByUpdate(
        await api.getGateDecisionTrace(run.id, finalApproval.id),
        finalApproval.id,
        finalKey,
      );
    } finally {
      // Left open, the run would park at a gate for the rest of the suite.
      if (runId) await api.cancelRun(runId).catch(() => {});
      await deleteEpicUnlessDelivered(api, epic.id);
    }
  });
});
