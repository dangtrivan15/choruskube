import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

// The DAG test covers the Supervisor's rendering. The route test drives the escalate -> route round
// trip: the mock runtime plays an `ai` node's decision, so a node can legally submit `escalate`. The
// withdrawal test runs an escalated node again on newer input before the Supervisor decides.
test.describe("Supervisor node", () => {
  test("the Supervisor is visible in the DAG before it has ever run", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-supervisor-node");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-supervisor-dag"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({ timeout: 15_000 });

    // The Supervisor (config_overrides.routing_hub) has no edges pointing to it, so nothing in
    // this template's own run ever dispatches it — it renders purely from the graph snapshot,
    // never from a NodeExecution row, and so starts (and stays) "pending".
    const supervisorNode = runMonitorPage.page.locator(
      '[data-testid="dag-node"][data-label="supervisor"]',
    );
    await expect(supervisorNode).toBeVisible();
    await expect(supervisorNode).toHaveAttribute("data-routing-hub", "true");
    await expect(supervisorNode).toContainText(/pending/i);

    // RunDag.tsx excludes the Supervisor from the ELK-laid-out flow and pins it beside the graph
    // instead; DagNode.tsx surfaces that as the "Out of graph" caption, dashed border aside.
    await expect(supervisorNode.getByTestId("dag-node-routing-hub-caption")).toBeVisible();
    await expect(supervisorNode.getByTestId("dag-node-routing-hub-caption")).toContainText(
      /out of graph/i,
    );
  });

  test("an escalation reaches the Supervisor through its edge, and its route releases the target", async ({
    api,
  }) => {
    test.setTimeout(240_000);
    const template = await api.getTemplateByName("e2e-supervisor-route");
    const started = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-supervisor-route"),
    });
    const supervisor = await api.waitForNodeStatus(started.id, "supervisor", ["awaiting_human"], 180_000);

    await api.signalNode(started.id, supervisor.id, { decision: "route:done" });
    const run = await api.waitForRunStatus(started.id, ["completed", "failed", "blocked"], 180_000);
    expect(run.status).toBe("completed");

    const executions = (label: string) => run.nodeExecutions.filter((ne) => ne.label === label);
    expect(executions("triage")).toHaveLength(1);
    expect(executions("triage")[0].decision).toBe("escalate");
    expect(executions("supervisor")[0].decision).toBe("route:done");
    expect(executions("done")).toHaveLength(1);
  });

  test("a request whose escalation is superseded is withdrawn, and the run completes without it", async ({
    api,
  }) => {
    test.setTimeout(360_000);
    const template = await api.getTemplateByName("e2e-supervisor-withdrawn");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-supervisor-withdrawn"),
    });

    try {
      // review holds draft's second pass until triage's escalation has opened the request.
      const supervisor = await api.waitForGate(run.id, "supervisor", 180_000);
      const review = await api.waitForGate(run.id, "review", 180_000);
      // The Supervisor is left undecided: deciding it would complete it, and nothing would be left to
      // withdraw. The rejection carries feedback, as completing a rejection without it is refused and
      // draft would never run again.
      await api.signalNode(run.id, review.id, { decision: "rejected", feedback: "Draft it again" });

      // draft's second pass runs triage again, so triage's escalation no longer stands.
      await api.waitForNodeIteration(run.id, "supervisor", supervisor.iteration, ["invalidated"], 180_000);
      await expect(
        api.signalNode(run.id, supervisor.id, { decision: "route:finish" }),
      ).rejects.toThrow(/→ 409:/);
      // The orchestrator writes the warning after the invalidated status.
      await expect
        .poll(async () => (await api.getNodeLogs(run.id, supervisor.id)).map((l) => l.message), {
          timeout: 30_000,
        })
        .toContain(
          "Withdrawn: triage, whose escalation this pass answered, runs again on newer input from draft; " +
            "no escalation is left to answer",
        );

      const reviewAgain = await api.waitForNodeIteration(run.id, "review", 2, ["awaiting_human"], 180_000);
      await api.signalNode(run.id, reviewAgain.id, { decision: "approved" });
      const finished = await api.waitForRunCompletion(run.id, 180_000);

      const executions = (label: string) =>
        finished.nodeExecutions
          .filter((ne) => ne.label === label)
          .sort((a, b) => a.iteration - b.iteration);
      expect(executions("supervisor").map((ne) => [ne.id, ne.status, ne.decision ?? null])).toEqual([
        [supervisor.id, "invalidated", null],
      ]);
      expect(executions("triage").map((ne) => ne.decision)).toEqual(["escalate", "approved"]);
      expect(executions("finish")).toHaveLength(1);
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });
});
