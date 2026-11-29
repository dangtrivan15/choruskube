import { test, expect, seededRepos } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

/**
 * Exercises the Workflow-Update path a human gate's decision now takes once its workflow opens
 * it under the `decisionIntake: "update"` marker — every freshly-started run's gate, since the
 * orchestrator always offers it and the API confirms it for any gate newly opened
 * `awaiting_human` (see `InternalRunService#updateNodeExecutionStatus`). The HTTP contract at
 * `/api/v1/runs/{runId}/nodes/{nodeExecId}/signal` is unchanged from a reviewer's point of view;
 * only Temporal's own update-id deduplication (exercised in the "resend" case below) requires the
 * real stack rather than a mock, which is why this lives here and not in a unit test.
 */
test.describe("Gate decisions via Workflow Update", () => {
  test("a second click on an already-decided gate is refused with today's exact text", async ({ api }) => {
    const template = await api.getTemplateByName("e2e-human-gate");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("gdu-second-click"),
    });

    try {
      const exec = await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

      // First decision: the rejected edge (draft -> review_gate -> revise) needs no finalizing,
      // so this is the simpler of the two decision paths to set up.
      await api.signalNode(run.id, exec.id, { decision: "rejected", feedback: "First decision." });
      await api.waitForNodeStatus(run.id, "review_gate", ["completed"], 30_000);

      // Same node execution, decided again with no click key: a keyless request can never be a
      // resend, so the API refuses it from the gate's recorded status before reaching Temporal.
      const second = await api.signalNodeRaw(run.id, exec.id, {
        decision: "rejected",
        feedback: "Second decision — must be refused.",
      });

      expect(second.status).toBe(409);
      expect(second.body).toBe(
        "Cannot signal decision: node execution is not awaiting a human " +
          "decision (already decided, or a concurrent request already claimed it)",
      );
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("resending an identical decision with the same clickKey returns the same response and advances the run once", async ({
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-human-gate");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("gdu-resend"),
    });

    try {
      const exec = await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);
      const before = await api.getRun(run.id);
      const beforeNodeCount = before.nodeExecutions.length;

      // Identical body, including clickKey, on both calls — Temporal derives the same Workflow
      // Update id from it (see GateDecisionUpdateService#deliver), so the second call is answered
      // from the first's recorded result rather than being accepted as a fresh decision.
      const body = { decision: "rejected", feedback: "Resend test.", clickKey: uniqueName("click") };
      const first = await api.signalNodeRaw(run.id, exec.id, body);
      const second = await api.signalNodeRaw(run.id, exec.id, body);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(second.body).toBe(first.body);

      // The resend is answered from the first decision's recorded outcome, so the rejected edge
      // dispatches exactly one downstream node ("revise").
      const finished = await api.waitForRunStatus(run.id, ["completed"], 60_000);
      expect(finished.nodeExecutions.length).toBe(beforeNodeCount + 1);
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("an injected claim-answer failure still finalizes the approval exactly once", async ({
    runMonitorPage,
    api,
  }) => {
    test.setTimeout(150_000);

    const reposPage = await api.listGitRepos();
    const seeded = seededRepos(reposPage.content);
    const mockRepo = seeded.find((r) => r.url.endsWith("/mock-repo"));
    const mockFrontend = seeded.find((r) => r.url.endsWith("/mock-frontend"));
    if (!mockRepo || !mockFrontend) {
      throw new Error(
        "E2eTestDataSeeder must seed both e2e-test/mock-repo and e2e-test/mock-frontend for this spec",
      );
    }

    const group = await api.createRepoGroup({
      name: uniqueName("gdu-claim-fault"),
      memberRepoIds: [mockRepo.id, mockFrontend.id],
    });

    const template = await api.getTemplateByName("e2e-merge-on-approval");
    let runId: string | null = null;

    try {
      const run = await api.startRun({
        graphTemplateId: template.id,
        inputs: { software_project_id: group.id },
        name: uniqueName("gdu-claim-fault-run"),
      });
      runId = run.id;

      await api.waitForNodeStatus(run.id, "final_approval", ["awaiting_human"], 60_000);

      // Arms a one-shot fault: the orchestrator's NEXT gate-decision claim call commits as
      // normal, then gets a 500 back once. Its activity retries, recognizes the already-committed
      // claim as its own, and the approval finalizes exactly once — no second merge, no stuck gate.
      await api.failNextClaimAnswer(run.id);

      await runMonitorPage.goto(run.id);
      await runMonitorPage.selectNode("final_approval");
      await runMonitorPage.approveGate("Approving through an injected claim-answer failure.");

      const finished = await api.waitForRunStatus(run.id, ["completed"], 120_000);
      expect(finished.status).toBe("completed");

      // Gate stamps are per-run, so this holds regardless of what other parallel workers are
      // doing against the same WireMock PR fixtures at the same time.
      const stamps = await api.getGateStamps(run.id);
      expect(stamps).toHaveLength(1);
      expect(stamps[0].status).toBe("consumed");
      // The fault fired: without this the spec would pass with the claim answered cleanly.
      expect(await api.claimAnswerFaultArmed(run.id)).toBe(false);
      const gates = finished.nodeExecutions.filter((ne) => ne.label === "final_approval");
      expect(gates).toHaveLength(1);
      expect(gates[0].status).toBe("completed");
    } finally {
      try {
        if (runId) await api.cancelRun(runId);
      } catch {
        // best-effort cleanup — cancelling an already-completed run is refused
      }
      try {
        await api.deleteRepoGroup(group.id);
      } catch {
        // best-effort cleanup
      }
    }
  });
});
