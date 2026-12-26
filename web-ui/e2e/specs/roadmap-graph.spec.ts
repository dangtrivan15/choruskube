import { test, expect } from "../fixtures";
import { uniqueName, type Milestone } from "../helpers/api-client";

test.describe("Roadmap Graph View", () => {
  test("opens the graph view for an Epic and shows the Story/Task tree shape", async ({
    roadmapGraphPage,
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Epic"),
      description: "Epic for graph view e2e",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("Graph Story"),
      description: "desc",
    });
    const task1 = await api.createTask(story.id, {
      title: uniqueName("Graph Task One"),
      description: "desc",
    });
    const task2 = await api.createTask(story.id, {
      title: uniqueName("Graph Task Two"),
      description: "desc",
    });

    try {
      // Reachable from the Epic list, not just by direct URL.
      await roadmapPage.goto();
      await expect(roadmapPage.page.getByTestId("epic-graph-link").first()).toBeVisible();

      await roadmapGraphPage.goto(epic.id);
      await expect(roadmapGraphPage.nodeByLabel(epic.title)).toBeVisible();
      await expect(roadmapGraphPage.nodeByLabel(story.title)).toBeVisible();
      await expect(roadmapGraphPage.nodeByLabel(task1.title)).toBeVisible();
      await expect(roadmapGraphPage.nodeByLabel(task2.title)).toBeVisible();
      await expect(roadmapGraphPage.nodes).toHaveCount(4);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("clicking a Task node opens the detail panel with its run history", async ({
    roadmapGraphPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Detail Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, { title: "Detail Story", description: "desc" });
    const task = await api.createTask(story.id, { title: uniqueName("Detail Task"), description: "desc" });

    try {
      await roadmapGraphPage.goto(epic.id);
      await roadmapGraphPage.selectNode(task.title);

      await expect(roadmapGraphPage.detailStatus).toBeVisible();
      await expect(roadmapGraphPage.detailDescription).toBeVisible();
      await expect(roadmapGraphPage.taskRunHistoryList).toBeVisible();
      await expect(roadmapGraphPage.page.getByText(/No runs yet/i)).toBeVisible();

      await roadmapGraphPage.detailClose.click();
      await expect(roadmapGraphPage.detailPanel).not.toBeVisible();
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("creates a blocking dependency via the UI and draws a distinct dependency edge", async ({
    roadmapGraphPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Dependency Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, { title: "Dependency Story", description: "desc" });
    const blockingTask = await api.createTask(story.id, {
      title: uniqueName("Blocking Task"),
      description: "desc",
    });
    const blockedTask = await api.createTask(story.id, {
      title: uniqueName("Blocked Task"),
      description: "desc",
    });

    try {
      await roadmapGraphPage.goto(epic.id);
      await roadmapGraphPage.selectNode(blockedTask.title);
      await roadmapGraphPage.addBlocker(blockingTask.title);

      await expect(roadmapGraphPage.blockingDependencies).toBeVisible();
      await expect(roadmapGraphPage.blockingDependencyBadges).toContainText(blockingTask.title);

      // The new blocking edge renders as its own React Flow edge, distinct
      // from the Epic->Story/Story->Task hierarchy edges (see
      // roadmapDependencyEdgeId's "dep:" prefix in src/lib/elkLayout.ts).
      const dependencyEdge = roadmapGraphPage.page.locator('.react-flow__edge[data-id^="dep:"]');
      await expect(dependencyEdge).toHaveCount(1);

      // Clean up the edge itself via the remove button, then confirm it's gone.
      await roadmapGraphPage.blockingDependencyRemoveButtons.first().click();
      await expect(roadmapGraphPage.page.getByText("No blocking dependencies.")).toBeVisible();
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("adds a cross-Epic blocker via the picker and draws an external node", async ({
    roadmapGraphPage,
    api,
    workerRepo,
  }) => {
    const epicA = await api.createEpic({
      title: uniqueName("E2E Cross A"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const storyA = await api.createStory(epicA.id, { title: "Cross Story A", description: "desc" });
    const taskA = await api.createTask(storyA.id, { title: uniqueName("Cross Task A"), description: "desc" });

    const epicB = await api.createEpic({
      title: uniqueName("E2E Cross B"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const storyB = await api.createStory(epicB.id, { title: "Cross Story B", description: "desc" });
    const taskB = await api.createTask(storyB.id, { title: uniqueName("Cross Task B"), description: "desc" });

    try {
      await roadmapGraphPage.goto(epicA.id);
      await roadmapGraphPage.selectNode(taskA.title);
      // Pick a blocker that lives in Epic B — the created edge crosses Epics, so
      // Epic A's graph gains an external "ghost" node for Epic B's Task.
      await roadmapGraphPage.addCrossEpicBlocker(epicB.title, taskB.title);

      await expect(roadmapGraphPage.externalNodeByLabel(taskB.title)).toBeVisible();
    } finally {
      await api.deleteEpic(epicA.id);
      await api.deleteEpic(epicB.id);
    }
  });

  test("reflects a dependency created out-of-band without a manual refresh", async ({
    roadmapGraphPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Live Update Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, { title: "Live Update Story", description: "desc" });
    const blockingTask = await api.createTask(story.id, {
      title: uniqueName("Live Blocking Task"),
      description: "desc",
    });
    const blockedTask = await api.createTask(story.id, {
      title: uniqueName("Live Blocked Task"),
      description: "desc",
    });

    try {
      await roadmapGraphPage.goto(epic.id);
      await roadmapGraphPage.selectNode(blockedTask.title);
      await expect(roadmapGraphPage.page.getByText("No blocking dependencies.")).toBeVisible();

      // Simulate a second session creating the dependency directly via the API
      // (mirrors real-time-updates.spec.ts's "drive state via API, assert the
      // already-open page updates via STOMP without a reload" pattern).
      await api.createDependency({
        blockingItemType: "task",
        blockingItemId: blockingTask.id,
        blockedItemType: "task",
        blockedItemId: blockedTask.id,
      });

      await expect(roadmapGraphPage.blockingDependencyBadges).toContainText(blockingTask.title, {
        timeout: 15_000,
      });
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("clicking an external blocker's link navigates to its owning Epic's detail page", async ({
    roadmapGraphPage,
    api,
    workerRepo,
    page,
  }) => {
    const firstEpic = await api.createEpic({
      title: uniqueName("E2E External Blocker Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const secondEpic = await api.createEpic({
      title: uniqueName("E2E Owning Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const firstStory = await api.createStory(firstEpic.id, { title: "Blocked Story", description: "desc" });
    const blockedTask = await api.createTask(firstStory.id, {
      title: uniqueName("Externally Blocked Task"),
      description: "desc",
    });
    const secondStory = await api.createStory(secondEpic.id, { title: "Blocking Story", description: "desc" });
    const blockingTask = await api.createTask(secondStory.id, {
      title: uniqueName("External Blocking Task"),
      description: "desc",
    });

    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blockingTask.id,
      blockedItemType: "task",
      blockedItemId: blockedTask.id,
    });

    try {
      await roadmapGraphPage.goto(firstEpic.id);
      await roadmapGraphPage.selectNode(blockedTask.title);

      await expect(roadmapGraphPage.externalBlockers).toBeVisible();
      await expect(roadmapGraphPage.externalBlockerBadges).toContainText(secondEpic.title);

      await roadmapGraphPage.externalBlockerLink(blockingTask.title).click();

      await expect(page).toHaveURL(`/roadmap/epics/${secondEpic.id}`);
      await expect(page.getByTestId("epic-detail-title")).toHaveText(secondEpic.title);
    } finally {
      await api.deleteEpic(firstEpic.id);
      await api.deleteEpic(secondEpic.id);
    }
  });

  test("renders a cross-Epic blocker as a canvas edge and external node, and navigates to the other Epic's graph on click", async ({
    roadmapGraphPage,
    api,
    workerRepo,
    page,
  }) => {
    const firstEpic = await api.createEpic({
      title: uniqueName("E2E Cross-Epic Canvas Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const secondEpic = await api.createEpic({
      title: uniqueName("E2E Cross-Epic Owning Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const firstStory = await api.createStory(firstEpic.id, { title: "Blocked Story", description: "desc" });
    const blockedTask = await api.createTask(firstStory.id, {
      title: "Canvas Externally Blocked Task",
      description: "desc",
    });
    const secondStory = await api.createStory(secondEpic.id, { title: "Blocking Story", description: "desc" });
    const blockingTask = await api.createTask(secondStory.id, {
      title: uniqueName("Canvas External Blocking Task"),
      description: "desc",
    });

    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blockingTask.id,
      blockedItemType: "task",
      blockedItemId: blockedTask.id,
    });

    try {
      // Open the *blocked* Task's own Epic graph — the cross-Epic blocker
      // originates in the other Epic, so this is the canvas that must show
      // the edge + external node for it.
      await roadmapGraphPage.goto(firstEpic.id);

      await expect(roadmapGraphPage.crossEpicEdges).toHaveCount(1);
      await expect(roadmapGraphPage.externalNodeByLabel(blockingTask.title)).toBeVisible();

      // Distinct from the pre-existing sidebar-link test above, which
      // asserts the Epic *detail* route (no "/graph" suffix) — the canvas
      // external node targets the graph view instead.
      await roadmapGraphPage.externalNodeByLabel(blockingTask.title).click();
      await expect(page).toHaveURL(`/roadmap/epics/${secondEpic.id}/graph`);
    } finally {
      await api.deleteEpic(firstEpic.id);
      await api.deleteEpic(secondEpic.id);
    }
  });

  test("collapsing and expanding a large Story branch shows/hides its Tasks", async ({
    roadmapGraphPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Collapse Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const bigStory = await api.createStory(epic.id, { title: uniqueName("Big Story"), description: "desc" });
    // One more Task than RoadmapGraph's AUTO_COLLAPSE_TASK_THRESHOLD (8), so
    // this branch starts collapsed by default.
    const collapseTaskPrefix = uniqueName("Collapse Task");
    const tasks = [];
    for (let i = 0; i < 9; i++) {
      tasks.push(
        await api.createTask(bigStory.id, { title: `${collapseTaskPrefix} ${i}`, description: "desc" }),
      );
    }

    try {
      await roadmapGraphPage.goto(epic.id);

      expect(await roadmapGraphPage.isCollapsed(bigStory.title)).toBe(true);
      await expect(roadmapGraphPage.nodeByLabel(tasks[0].title)).not.toBeVisible();

      await roadmapGraphPage.toggleCollapse(bigStory.title);
      expect(await roadmapGraphPage.isCollapsed(bigStory.title)).toBe(false);
      await expect(roadmapGraphPage.nodeByLabel(tasks[0].title)).toBeVisible();

      await roadmapGraphPage.toggleCollapse(bigStory.title);
      expect(await roadmapGraphPage.isCollapsed(bigStory.title)).toBe(true);
      await expect(roadmapGraphPage.nodeByLabel(tasks[0].title)).not.toBeVisible();
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("the graph names its Epic, opens its panel on what is blocked, and shows each item's fields", async ({
    roadmapGraphPage,
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Header Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    let milestone: Milestone | undefined;

    try {
      milestone = await api.createMilestone({
        name: uniqueName("E2E Graph Milestone"),
        softwareProjectId: workerRepo.gitRepo.id,
      });
      await api.setEpicTargetDate(epic.id, "2026-08-13");
      await api.assignEpicToMilestone(epic.id, milestone.id);
      const blocker = await api.createStory(epic.id, { title: uniqueName("Graph Blocker"), description: "desc" });
      const blocked = await api.createStory(epic.id, { title: uniqueName("Graph Blocked"), description: "desc" });
      const task = await api.createTask(blocked.id, { title: uniqueName("Graph Blocked Task"), description: "desc" });
      await api.createDependency({
        blockingItemType: "story",
        blockingItemId: blocker.id,
        blockedItemType: "story",
        blockedItemId: blocked.id,
      });

      await roadmapGraphPage.goto(epic.id);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(roadmapGraphPage.heading).toHaveText("Roadmap");
      await expect(roadmapGraphPage.trail.getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
      await expect(roadmapGraphPage.backToEpicLink).toHaveText(epic.title);
      await expect(roadmapGraphPage.backToEpicLink).toHaveAttribute("href", `/roadmap/epics/${epic.id}`);

      await expect(roadmapGraphPage.panel).toBeVisible();
      await expect(roadmapGraphPage.panelEmptyItems).toHaveCount(1);
      await expect(roadmapGraphPage.panelEmptyItems).toHaveText(blocked.title);

      await roadmapGraphPage.panelEmptyItems.click();
      await expect(roadmapGraphPage.detailTitle).toHaveText(blocked.title);
      await expect(roadmapGraphPage.detailPanel.getByTestId("roadmap-detail-readiness-badge")).toBeVisible();
      await expect(roadmapGraphPage.detailPanel.getByTestId("roadmap-detail-progress")).toHaveText("0/1 tasks done");
      await expect(roadmapGraphPage.detailOpenLink).toHaveAttribute(
        "href",
        `/roadmap/epics/${epic.id}/stories/${blocked.id}`,
      );

      await roadmapGraphPage.selectNode(task.title);
      await expect(roadmapGraphPage.detailProperties.getByTestId("roadmap-detail-priority-badge")).toHaveText(/Medium/);
      await expect(roadmapGraphPage.detailOpenLink).toHaveAttribute("href", `/tasks/${task.id}`);

      await roadmapGraphPage.selectNode(epic.title);
      await expect(roadmapGraphPage.detailPanel.getByTestId("roadmap-detail-progress")).toHaveText("0/1 tasks done");
      await expect(roadmapGraphPage.detailProperties.getByTestId("roadmap-detail-target-date")).toHaveText(
        "Aug 13, 2026",
      );
      await expect(roadmapGraphPage.detailProperties.getByTestId("roadmap-detail-milestone-badge")).toHaveText(
        milestone.name,
      );
      await expect(roadmapGraphPage.detailOpenLink).toHaveAttribute("href", `/roadmap/epics/${epic.id}`);

      await roadmapGraphPage.detailClose.click();
      await expect(roadmapGraphPage.panel).not.toBeVisible();
      await expect(roadmapGraphPage.panelOpenButton).toBeVisible();
      await roadmapGraphPage.panelOpenButton.click();
      await expect(roadmapGraphPage.panelEmpty).toBeVisible();
      await expect(roadmapGraphPage.panelOpenButton).toHaveCount(0);
    } finally {
      await api.deleteEpic(epic.id);
      if (milestone) await api.deleteMilestone(milestone.id).catch(() => {});
    }
  });

  test("a picked blocker is named in its picker", async ({ roadmapGraphPage, api, workerRepo }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Graph Picker Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, { title: uniqueName("Picker Story"), description: "desc" });
    const blockingTask = await api.createTask(story.id, {
      title: uniqueName("Picked Blocking Task"),
      description: "desc",
    });
    const blockedTask = await api.createTask(story.id, {
      title: uniqueName("Picker Blocked Task"),
      description: "desc",
    });

    try {
      await roadmapGraphPage.goto(epic.id);
      await roadmapGraphPage.selectNode(blockedTask.title);

      await roadmapGraphPage.addBlockerSelect.click();
      await roadmapGraphPage.page.getByRole("option", { name: blockingTask.title }).click();
      await expect(roadmapGraphPage.addBlockerSelect).toContainText(blockingTask.title);
      await expect(roadmapGraphPage.addBlockerSelect).not.toContainText(blockingTask.id);

      await roadmapGraphPage.addBlockerSubmit.click();
      await expect(roadmapGraphPage.blockingDependencies).toBeVisible();
      await expect(roadmapGraphPage.blockingDependencyBadges).toContainText(blockingTask.title);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });
});
