import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

/**
 * A story run seen from the UI: Start run on the Story, the graph with its Supervisor and End, the
 * Approve Plan gate's deletion list, the Task checklist, and a run that ends blocked. Epics are low
 * priority so an Autopilot tick from another worker does not start a run on these Stories first.
 */
test.describe("Story run UI", () => {
  test("a story run starts from its Story, and its gate, edges, checklist and Tasks follow it", async ({
    page,
    api,
    cloneableProject,
    runMonitorPage,
    roadmapPage,
  }) => {
    test.setTimeout(600_000);
    const epic = await api.createEpic({
      title: uniqueName("E2E Story Run UI Epic"),
      description: "Epic for story-run-ui.spec.ts",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    let runId = "";
    try {
      const story = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run UI Story"),
        description: "Story for story-run-ui.spec.ts",
      });
      const keep = await api.createTask(story.id, {
        title: uniqueName("E2E Keep"),
        description: "kept",
      });
      const drop = await api.createTask(story.id, {
        title: `${uniqueName("E2E Drop")} [e2e-plan:drop]`,
        description: "dropped",
      });

      await page.goto(`/roadmap/epics/${epic.id}/stories/${story.id}`);
      await roadmapPage.storyStartRunButton.click();
      await roadmapPage.storyStartRunConfirm.click();
      await page.waitForURL((u) => /^\/runs\/[0-9a-f-]+$/.test(u.pathname));
      runId = new URL(page.url()).pathname.split("/").pop()!;

      await api.waitForNodeStatus(
        runId,
        "approve_plan",
        ["awaiting_human"],
        240_000,
      );
      await runMonitorPage.goto(runId);
      await expect(runMonitorPage.dagEdge("forward", "ready")).toHaveAttribute(
        "data-edge-state",
        "arrived",
        { timeout: 30_000 },
      );
      // The plan's first screen and Context reach the approver as drawn diagrams.
      await runMonitorPage.selectNode("plan");
      await runMonitorPage.artifactBrowserItems
        .filter({ hasText: "plan.md" })
        .click();
      const planDiagrams =
        runMonitorPage.artifactViewerContent.getByTestId("mermaid-diagram");
      await expect(planDiagrams).toHaveCount(2);
      for (const diagram of await planDiagrams.all()) {
        await expect(diagram).toHaveAttribute("data-rendered", "true");
        await expect(diagram.locator("svg")).toBeVisible();
      }
      await page.keyboard.press("Escape");
      await expect(runMonitorPage.artifactViewerDialog).toBeHidden();
      await runMonitorPage.selectNode("approve_plan");
      await expect(runMonitorPage.gateStoryTaskDeletions).toContainText(
        drop.title,
      );
      await expect(runMonitorPage.gateStoryTaskDeletions).toContainText(
        "e2e drop marker",
      );
      await expect(runMonitorPage.gateStoryTaskDeletions).not.toContainText(
        keep.title,
      );
      // The mock plan's maps.json reaches the gate as the ArchCanvas box, an overview in the panel,
      // and stays out of the artifact list.
      const oneBoxCard = page.getByText("Only one ArchCanvas per page in this version");
      const inlineChanges = runMonitorPage.architectureBox.getByTestId("change-list");
      await expect(inlineChanges).toContainText("Changes (3)", { timeout: 60_000 });
      await expect(
        runMonitorPage.artifactListItems.filter({ hasText: "plan/plan.md" }),
      ).toHaveCount(1);
      await expect(
        runMonitorPage.artifactListItems.filter({ hasText: "maps.json" }),
      ).toHaveCount(0);
      // The walk needs the large view: the box covers its canvas with a step's details when narrow.
      await page
        .getByRole("button", { name: "Expand architecture changes" })
        .click();
      const largeChanges = runMonitorPage.architectureDialog.getByTestId("change-list");
      await expect(largeChanges).toContainText("Changes (3)", { timeout: 60_000 });
      await runMonitorPage.architectureDialog
        .getByRole("button", { name: "Next change" })
        .click();
      await expect(
        largeChanges.getByText("① reads repeat, so a cache answers them before the API"),
      ).toBeVisible();
      // Picking the other repo remounts the one box with that repo's copies.
      await runMonitorPage.architectureDialog
        .getByTestId("architecture-repo-picker")
        .click();
      await page.getByTestId("architecture-repo-option-mock-frontend").click();
      await expect(largeChanges).toContainText("Changes (1)", { timeout: 60_000 });
      // Closing gives the box back to the panel, never holding two.
      await runMonitorPage.architectureDialog
        .locator('[data-slot="dialog-close"]')
        .click();
      await expect(runMonitorPage.architectureDialog).toBeHidden();
      await expect(inlineChanges).toContainText("Changes (1)", { timeout: 60_000 });
      await expect(oneBoxCard).toHaveCount(0);
      await runMonitorPage.approveGate();

      await api.waitForNodeStatus(runId, "build", ["completed"], 300_000);
      // The meta chip shows only while a Task is unmerged, so merged Tasks are read from the panel's
      // list. The set is the kept Task plus the mock Plan's proposed follow-up.
      await runMonitorPage.showStoryTasks();
      await expect(runMonitorPage.storyTaskRows).toHaveCount(2);
      const row = runMonitorPage.storyTaskRows.filter({ hasText: keep.title });
      await expect(row).toHaveAttribute("data-state", "merged");
      await expect(runMonitorPage.storyTasksChip).toHaveCount(0);
      await expect(row.getByTestId("story-task-branch")).toHaveCount(1);
      await expect(
        runMonitorPage.storyTaskRows.filter({ hasText: drop.title }),
      ).toHaveCount(0);

      await page.goto(`/tasks/${keep.id}`);
      await expect(page.getByTestId("task-run-state")).toHaveText(
        `merged in run ${runId.slice(0, 8)}`,
      );
      await page.goto(`/roadmap/epics/${epic.id}/stories/${story.id}`);
      await expect(roadmapPage.storyRunLive).toHaveAttribute(
        "href",
        `/runs/${runId}`,
      );
      await expect(roadmapPage.storyRunLive).toContainText("2 of 2 merged", { timeout: 15_000 });
      await expect(roadmapPage.storyStartRunButton).toHaveCount(0);
    } finally {
      if (runId) await api.cancelRun(runId).catch(() => {});
      await api.deleteEpic(epic.id).catch((error: unknown) => {
        console.warn(
          `story-run-ui cleanup: could not delete Epic ${epic.id}`,
          error,
        );
      });
    }
  });

  test("a story run is titled by its Story on the run list and on its gate card", async ({
    page,
    api,
    cloneableProject,
    runListPage,
    approvalsPage,
  }) => {
    test.setTimeout(480_000);
    const epic = await api.createEpic({
      title: uniqueName("E2E Story Run Title Epic"),
      description: "Epic for story-run-ui.spec.ts",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    let runId = "";
    try {
      const story = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Title Story"),
        description: "Story for story-run-ui.spec.ts",
      });
      runId = (await api.startStoryRun(story.id)).id;
      await api.waitForNodeStatus(runId, "approve_plan", ["awaiting_human"], 240_000);
      // The run's status is written by a separate call from the node's, and the list refetches slowly.
      await api.waitForRunStatus(runId, ["awaiting_human"], 60_000);

      await runListPage.goto();
      await runListPage.filterByStatus("Awaiting Human");
      await expect(
        page.locator(`[data-run-id="${runId}"] [data-testid="run-row-title"]`),
      ).toHaveText(story.title);

      const card = approvalsPage.cardFor("approve_plan").filter({ hasText: story.title });
      // The pending-gates projection can lag the node status, so reload until the card shows. The
      // oldest gate sorts first, so a reload resets the sort and the newest-first pick is made again.
      await expect(async () => {
        await approvalsPage.goto();
        await page.getByTestId("sort-dropdown").click();
        await page.getByRole("option", { name: "Waiting (newest first)" }).click();
        await expect(card).toBeVisible({ timeout: 5_000 });
      }).toPass({ timeout: 30_000 });
      await expect(card.getByTestId("gate-card-title")).toHaveText("Approve Plan");
    } finally {
      if (runId) await api.cancelRun(runId).catch(() => {});
      await api.deleteEpic(epic.id).catch((error: unknown) => {
        console.warn(
          `story-run-ui cleanup: could not delete Epic ${epic.id}`,
          error,
        );
      });
    }
  });

  test("approving a plan onto an outside blocker ends the run blocked", async ({
    page,
    api,
    cloneableProject,
    runMonitorPage,
    roadmapPage,
  }) => {
    test.setTimeout(480_000);
    const epic = await api.createEpic({
      title: uniqueName("E2E Story Run UI Blocked Epic"),
      description: "Epic for story-run-ui.spec.ts",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    let runId = "";
    let depId: string | null = null;
    try {
      const storyA = await api.createStory(epic.id, {
        title: uniqueName("E2E Blocked Story A"),
        description: "Story for story-run-ui.spec.ts",
      });
      const taskA = await api.createTask(storyA.id, {
        title: uniqueName("E2E Blocked Task A"),
        description: "Task for story-run-ui.spec.ts",
      });
      const storyB = await api.createStory(epic.id, {
        title: uniqueName("E2E Blocker Story B"),
        description: "Story for story-run-ui.spec.ts",
      });
      const taskB = await api.createTask(storyB.id, {
        title: uniqueName("E2E Blocker Task B"),
        description: "Task for story-run-ui.spec.ts",
      });

      runId = (await api.startStoryRun(storyA.id)).id;
      await api.waitForNodeStatus(
        runId,
        "approve_plan",
        ["awaiting_human"],
        240_000,
      );
      await runMonitorPage.goto(runId);
      await runMonitorPage.selectNode("approve_plan");
      await expect(runMonitorPage.gateStoryTaskBlockers).toHaveCount(0);
      depId = (
        await api.createDependency({
          blockingItemType: "task",
          blockingItemId: taskB.id,
          blockedItemType: "task",
          blockedItemId: taskA.id,
        })
      ).id;
      // No reload: the open gate must pick the new dependency up before the click.
      await expect(runMonitorPage.gateStoryTaskBlockers).toContainText(
        `${taskA.title} waits on task ${taskB.title}`,
        { timeout: 15_000 },
      );
      await runMonitorPage.approveGate();
      await api.waitForRunStatus(runId, ["blocked"], 120_000);

      await runMonitorPage.goto(runId);
      await expect(runMonitorPage.runStatus).toHaveText("blocked");
      await expect(runMonitorPage.runStatus).toHaveClass(
        /bg-tint-status-neutral/,
      );
      await expect(runMonitorPage.endNode).toContainText(/blocked/i);
      // A terminal run's menu offers Rename but no Cancel; the check is only meaningful with it open.
      const menu = await runMonitorPage.openActionsMenu();
      await expect(runMonitorPage.cancelButton).toHaveCount(0);
      await expect(menu.getByTestId("run-rename-menu-item")).toBeVisible();
      await runMonitorPage.page.keyboard.press("Escape");
      await page.goto(`/roadmap/epics/${epic.id}/stories/${storyA.id}`);
      await expect(roadmapPage.storyRunLastBlocked).toBeVisible();
      // The API says the Task holds no run before the page's own zero-count can mean anything.
      await expect
        .poll(async () => (await api.getTask(taskA.id)).storyRun ?? null)
        .toBeNull();
      await page.goto(`/tasks/${taskA.id}`);
      await expect(page.getByTestId("task-detail-status")).toContainText(
        "backlog",
      );
      await page.reload();
      await expect(page.getByTestId("task-detail-status")).toContainText(
        "backlog",
      );
      await expect(page.getByTestId("task-run-state")).toHaveCount(0);
    } finally {
      if (depId) await api.deleteDependency(depId).catch(() => {});
      if (runId) await api.cancelRun(runId).catch(() => {});
      await api.deleteEpic(epic.id).catch((error: unknown) => {
        console.warn(
          `story-run-ui cleanup: could not delete Epic ${epic.id}`,
          error,
        );
      });
    }
  });
});
