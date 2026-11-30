import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import { pauseComposeService, unpauseComposeService } from "../helpers/docker";

/**
 * Pauses the stack's one shared `orchestrator` compose container — every other spec's run
 * depends on it too — so this file runs alone, in its own Playwright project, after the whole
 * `chromium` project has finished (see playwright.config.ts and PARALLELISM.md). Serial within
 * the file as well, in case this ever grows a second test: nothing here may run concurrently
 * with another pause/unpause of the same container.
 */
test.describe.configure({ mode: "serial" });

test.describe("Gate decisions while the orchestrator is unreachable", () => {
  // A hook, not only the test's own finally: a test that times out never reaches its finally, and
  // a stack left with its orchestrator frozen fails every later run against it.
  test.afterEach(async () => {
    await unpauseComposeService("orchestrator");
  });

  test("a decision while paused is refused and not recorded; a later decision succeeds", async ({
    api,
  }) => {
    test.setTimeout(240_000);

    const template = await api.getTemplateByName("e2e-human-gate");
    const runName = uniqueName("gdu-outage");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: runName,
    });

    try {
      const exec = await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

      await pauseComposeService("orchestrator");
      try {
        // With no worker to process a workflow task, the Workflow Update can never be
        // confirmed accepted; the API gives up after its own bounded wait and answers 503
        // with GateDecisionNotRecordedException's exact text, having written nothing.
        const paused = await api.signalNodeRaw(run.id, exec.id, {
          decision: "rejected",
          feedback: "Submitted while the orchestrator is paused.",
        });
        expect(paused.status).toBe(503);
        expect(paused.body).toContain("nothing was recorded");

        const reloaded = await api.getRun(run.id);
        expect(reloaded.nodeExecutions.find((ne) => ne.id === exec.id)?.status).toBe("awaiting_human");

        // Still open and still in the reviewer's inbox — nothing committed on either side.
        expect(await api.listPendingGateExecIds()).toContain(exec.id);
      } finally {
        await unpauseComposeService("orchestrator");
      }

      // Well past the paused click's accept-by time (10s after it was sent), so the resumed
      // worker refuses that update as expired if it ever validates it — it never decided the
      // gate. Generous margin: this spec runs alone, so slowness here costs nothing else.
      await new Promise((resolve) => setTimeout(resolve, 40_000));

      const stillUndecided = await api.getRun(run.id);
      expect(stillUndecided.nodeExecutions.find((ne) => ne.id === exec.id)?.status).toBe(
        "awaiting_human",
      );

      await api.signalNode(run.id, exec.id, {
        decision: "rejected",
        feedback: "Fresh decision after the orchestrator recovered.",
      });
      const finished = await api.waitForRunStatus(run.id, ["completed"], 60_000);
      expect(finished.status).toBe("completed");
      // The fresh decision is the one recorded, not the one sent during the outage.
      const gate = finished.nodeExecutions.find((ne) => ne.id === exec.id);
      expect(gate?.result).toContain("Fresh decision after the orchestrator recovered.");
      expect(gate?.result ?? "").not.toContain("Submitted while the orchestrator is paused.");
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });
});
