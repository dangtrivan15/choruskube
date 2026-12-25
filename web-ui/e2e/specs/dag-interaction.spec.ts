import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("DAG Interaction", () => {
  test("DAG renders with correct number of nodes", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-dag-node-count-test",
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Linear pipeline has 3 nodes: step_1, step_2, step_3
    const nodeCount = await runMonitorPage.dagNodes.count();
    expect(nodeCount).toBeGreaterThanOrEqual(3);
  });

  test("selecting a node shows its label in detail panel", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-dag-select-label-test",
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Click a node
    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();

    // Detail panel should show the node label
    await expect(runMonitorPage.detailNodeLabel).toBeVisible();
    const labelText = await runMonitorPage.detailNodeLabel.textContent();
    expect(labelText).toBeTruthy();
  });

  test("clicking DAG background deselects node", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-dag-deselect-test",
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Select a node
    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();

    // Click the DAG background (ReactFlow pane)
    await runMonitorPage.dagContainer.click({ position: { x: 10, y: 10 } });

    // Detail panel should be hidden
    await expect(runMonitorPage.detailPanel).not.toBeVisible();
  });

  test("completed nodes show completed status in DAG", async ({
    runMonitorPage,
    completedRun,
  }) => {
    await runMonitorPage.goto(completedRun.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Every node completed — the DAG must surface "completed" status text.
    await expect(
      runMonitorPage.page.locator('[data-testid="dag-node"]').filter({
        hasText: /completed/i,
      }).first(),
    ).toBeVisible();
  });

  test("parallel fanout template renders multiple branch nodes", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-parallel-fanout");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-dag-parallel-test",
    });

    try {
      await runMonitorPage.goto(run.id);
      await expect(runMonitorPage.dagNodes.first()).toBeVisible({
        timeout: 15_000,
      });

      // Parallel fanout has 5 nodes: start, branch_a, branch_b, branch_c, merge
      const nodeCount = await runMonitorPage.dagNodes.count();
      expect(nodeCount).toBeGreaterThanOrEqual(5);
    } finally {
      await api.cancelRun(run.id).catch(() => {});
    }
  });

  test("summary strip and node panel are visible together after selecting a node", async ({
    runMonitorPage,
    api,
    workerRepo,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    // The strip renders only when the run has something to show, so give it a software project.
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-summary-coexist-test",
      inputs: { software_project_id: workerRepo.gitRepo.id },
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Run info is never hidden by node selection any more — this is the core
    // premise of the summary-strip redesign.
    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.runSummary).toBeVisible();
    await expect(runMonitorPage.runSummary.getByTestId("run-summary-software-project")).toBeVisible();
  });

  test("finished run shows the empty node panel", async ({
    runMonitorPage,
    completedRun,
  }) => {
    // A clean completed run has nothing needing attention, so nothing is
    // auto-focused — the panel shows the empty state, not a node.
    await runMonitorPage.goto(completedRun.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    await expect(runMonitorPage.nodeDetailEmpty).toBeVisible();
    await expect(runMonitorPage.detailPanel).not.toBeVisible();
  });

  test("close button clears selection and the ?node param", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-close-button-test",
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.page).toHaveURL(/[?&]node=/);

    await runMonitorPage.detailPanelClose.click();
    await expect(runMonitorPage.detailPanel).not.toBeVisible();
    await expect(runMonitorPage.page).not.toHaveURL(/[?&]node=/);
  });

  test("minimap is absent from the DAG canvas", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: "e2e-minimap-absent-test",
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // MiniMap element should not be present in the DOM
    await expect(runMonitorPage.page.locator(".react-flow__minimap")).not.toBeAttached();
  });


  test("✕ hides the panel and clears ?node; Details reopens it on the empty state; a node click reopens it on that node", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-panel-hide-test"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    // Select a node explicitly so the panel's content is deterministic — desktop
    // auto-focus may otherwise have already selected a running node by now.
    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.detailPanelClose).toBeVisible();

    await runMonitorPage.detailPanelClose.click();
    await expect(runMonitorPage.nodePanel).toBeHidden();
    await expect(runMonitorPage.page).not.toHaveURL(/[?&]node=/);
    await expect(runMonitorPage.detailPanelOpen).toBeVisible();

    await runMonitorPage.detailPanelOpen.click();
    await expect(runMonitorPage.nodePanel).toBeVisible();
    await expect(runMonitorPage.nodeDetailEmpty).toBeVisible();
    await expect(runMonitorPage.detailPanel).toBeHidden();
    await expect(runMonitorPage.detailPanelOpen).toHaveCount(0);

    // Hide it again, then a node click brings it back on that node.
    await runMonitorPage.detailPanelClose.click();
    await expect(runMonitorPage.nodePanel).toBeHidden();
    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.nodePanel).toBeVisible();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.page).toHaveURL(/[?&]node=/);
  });

  test("Escape deselects and keeps the panel open", async ({ runMonitorPage, api }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-panel-escape-test"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });

    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.detailPanel).toBeVisible();

    await runMonitorPage.page.keyboard.press("Escape");
    await expect(runMonitorPage.detailPanel).toBeHidden();
    await expect(runMonitorPage.nodeDetailEmpty).toBeVisible();
    await expect(runMonitorPage.nodePanel).toBeVisible();
    await expect(runMonitorPage.page).not.toHaveURL(/[?&]node=/);
  });

  test("the fit leaves the panel's side clear", async ({ runMonitorPage, api }) => {
    // Reduced motion makes the fit instant, so the measurement never catches an ease.
    await runMonitorPage.page.emulateMedia({ reducedMotion: "reduce" });
    const template = await api.getTemplateByName("e2e-linear-pipeline");

    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-fit-inset-test"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({
      timeout: 15_000,
    });
    await runMonitorPage.waitForViewportReady();
    await expect(runMonitorPage.nodePanel).toBeVisible();

    const panel = await runMonitorPage.nodePanel.boundingBox();
    const canvas = await runMonitorPage.dagContainer.boundingBox();
    expect(panel).not.toBeNull();
    expect(canvas).not.toBeNull();
    const nodes = await runMonitorPage.dagNodes.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right };
      }),
    );
    expect(nodes.length).toBeGreaterThan(0);

    for (const node of nodes) expect(node.right).toBeLessThanOrEqual(panel!.x);

    // The fit centres the graph in the width left of the panel and its 28px of inset, so it
    // fails if the inset is ignored: the graph would centre on the whole canvas.
    const inset = panel!.width + 28;
    const centre = (Math.min(...nodes.map((n) => n.left)) + Math.max(...nodes.map((n) => n.right))) / 2;
    expect(Math.abs(centre - canvas!.x - (canvas!.width - inset) / 2)).toBeLessThanOrEqual(8);
  });
});
