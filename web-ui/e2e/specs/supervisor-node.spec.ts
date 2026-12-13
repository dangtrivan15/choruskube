import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

// The DAG test covers the Supervisor's rendering. The route test drives the escalate -> route round
// trip: the mock runtime plays an `ai` node's decision, so a node can legally submit `escalate`.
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
});
