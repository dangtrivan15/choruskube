import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import type { RoadmapPage } from "../pages/roadmap.page";

/**
 * Asserts `epicTitle`'s row sorted to the front of `tier` ("High"/"Low"): every row ahead of
 * it on page 1 is also `tier`. Deliberately not "is row 0" — another spec's fixture, or an
 * unculled Epic from an earlier failed attempt at this very test, may share the tier, and a
 * tie within a tier is not a sort bug. A row of any *other* tier ahead of ours would be.
 *
 * Wrapped in `toPass()`: `useEpics` sets `placeholderData: (prev) => prev`, so right after
 * `selectSort` the list still renders the *previous* sort's order for one render — reading
 * it with a one-shot `allTextContents()` races that placeholder frame instead of the
 * resorted response. Retrying until the rows actually reflect `tier` avoids asserting
 * against that transient, pre-refetch frame.
 */
async function assertSortedToFrontOfTier(roadmapPage: RoadmapPage, epicTitle: string, tier: "High" | "Low") {
  await expect(async () => {
    const rowTexts = await roadmapPage.epicItems.allTextContents();
    const tiers = await roadmapPage.epicPriorityTiers();
    const targetIndex = rowTexts.findIndex((text) => text.includes(epicTitle));
    expect(targetIndex, `${epicTitle} should be visible on page 1`).toBeGreaterThanOrEqual(0);
    for (let i = 0; i < targetIndex; i++) {
      expect(tiers[i], `row ${i} ("${rowTexts[i]}") outranks ${epicTitle} under a ${tier} sort`).toContain(tier);
    }
  }).toPass();
}

test.describe("Roadmap drill-down", () => {
  test("displays roadmap page with heading", async ({ roadmapPage }) => {
    await roadmapPage.goto();
    await expect(roadmapPage.heading).toHaveText("Roadmap");
    await expect(roadmapPage.newEpicButton).toBeVisible();
  });

  test("the Epic list settles after its rise, so rows that arrive later appear in place", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const title = uniqueName("E2E Settle Epic");
    const epic = await api.createEpic({
      title,
      description: "Epic for the page-enter settle check",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    try {
      await roadmapPage.goto();
      await expect(roadmapPage.epicItems.filter({ hasText: title })).toBeVisible();

      const shell = roadmapPage.page.locator("[data-slot=page-shell]");
      await expect.poll(() => shell.getAttribute("data-page-enter")).toBe("done");

      const names = await roadmapPage.page
        .locator('[data-testid="epic-item"], [data-slot=page-header]')
        .evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
      expect(names.length).toBeGreaterThan(1);
      expect(names.every((n) => n === "none")).toBe(true);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("the Story and Task lists share the Roadmap title and settle after their rise", async ({ page }) => {
    for (const [path, heading] of [
      ["/roadmap/stories", "story-list-heading"],
      ["/roadmap/tasks", "task-list-heading"],
    ] as const) {
      await page.goto(path);
      await expect(page.getByTestId(heading)).toHaveText("Roadmap");
      const shell = page.locator("[data-slot=page-shell]");
      await expect.poll(() => shell.getAttribute("data-page-enter")).toBe("done");
    }
  });

  test("opens create epic dialog", async ({ roadmapPage }) => {
    await roadmapPage.goto();
    await roadmapPage.openCreateDialog();

    await expect(roadmapPage.createTitleInput).toBeVisible();
    await expect(roadmapPage.createDescriptionInput).toBeVisible();
    await expect(roadmapPage.createSoftwareProjectSelect).toBeVisible();
    await expect(roadmapPage.createSubmitButton).toBeVisible();
  });

  test("create epic submit is disabled without required fields", async ({
    roadmapPage,
  }) => {
    await roadmapPage.goto();
    await roadmapPage.openCreateDialog();

    // Submit should be disabled initially
    await expect(roadmapPage.createSubmitButton).toBeDisabled();
  });

  test("create an Epic, drill into its Story, then its Task", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const repo = workerRepo.gitRepo;
    // Single-repo SoftwareProjects share the git_repo's id; the dropdown
    // labels them by `repoDisplayName(url)` (last 2 path segments).
    const projectName = repo.url
      .replace(/^https?:\/\/[^/]+\//, "")
      .replace(/\.git$/, "");
    const uniqueTitle = uniqueName("E2E Epic");

    await roadmapPage.goto();
    await roadmapPage.createEpic(
      uniqueTitle,
      "This is an E2E test epic description",
      projectName,
      "E2E test motivation",
    );

    await expect(roadmapPage.epicItems.filter({ hasText: uniqueTitle })).toBeVisible();

    // Open the epic and verify details
    await roadmapPage.openEpic(uniqueTitle);
    await expect(roadmapPage.epicDetailTitle).toContainText(uniqueTitle);
    await expect(roadmapPage.epicDetailDescription).toBeVisible();
    // The three hierarchy levels render a distinct "kind" identity (icon + label).
    await expect(roadmapPage.page.getByTestId("level-badge-epic")).toHaveText(/Epic/);

    // Create a Story under it, then a Task under that Story.
    const storyTitle = uniqueName("E2E Story");
    await roadmapPage.newStoryButton.click();
    await expect(roadmapPage.createStoryTitleInput).toBeFocused();
    await roadmapPage.createStoryTitleInput.fill(storyTitle);
    await roadmapPage.createStoryDescriptionInput.fill("A story description");
    await roadmapPage.createStorySubmitButton.click();

    await roadmapPage.openStory(storyTitle);
    // The breadcrumb names the level; the Story page carries no badge for it.
    await expect(roadmapPage.page.getByTestId("roadmap-breadcrumb-epic")).toBeVisible();
    await expect(roadmapPage.page.getByTestId("level-badge-story")).toHaveCount(0);

    // Edit the Story's title/description and confirm the new values persist across reload.
    const editedStoryTitle = uniqueName("E2E Story Edited");
    await roadmapPage.editStory(editedStoryTitle, "An edited story description");
    await expect(roadmapPage.storyDetailTitle).toContainText(editedStoryTitle);
    await roadmapPage.page.reload();
    await expect(roadmapPage.storyDetailTitle).toContainText(editedStoryTitle);
    await expect(roadmapPage.page.getByTestId("story-detail-description")).toContainText(
      "An edited story description",
    );

    const taskTitle = uniqueName("E2E Task");
    await roadmapPage.newTaskButton.click();
    await expect(roadmapPage.createTaskTitleInput).toBeFocused();
    await roadmapPage.createTaskTitleInput.fill(taskTitle);
    await roadmapPage.createTaskDescriptionInput.fill("A task description");
    await roadmapPage.createTaskSubmitButton.click();

    await roadmapPage.openTask(taskTitle);
    await expect(roadmapPage.taskDetailTitle).toContainText(taskTitle);
    await expect(roadmapPage.taskRunsWithStory).toBeVisible();
    await expect(roadmapPage.page.getByTestId("level-badge-task")).toHaveText(/Task/);

    // Edit the Task's title/description and confirm the new values persist across reload.
    const editedTaskTitle = uniqueName("E2E Task Edited");
    await roadmapPage.editTask(editedTaskTitle, "An edited task description");
    await expect(roadmapPage.taskDetailTitle).toContainText(editedTaskTitle);
    await roadmapPage.page.reload();
    await expect(roadmapPage.taskDetailTitle).toContainText(editedTaskTitle);
    await expect(roadmapPage.page.getByTestId("task-detail-description")).toContainText(
      "An edited task description",
    );

    // The Task's real parent is its Story, not the roadmap root — the trail's Story crumb
    // must land on the parent Story's detail page.
    await roadmapPage.backToStoryLink.click();
    await expect(roadmapPage.storyDetailTitle).toContainText(editedStoryTitle);

    // Clean up — deleting the Epic cascades to its Story and Task.
    await api.listEpics().then(async (epics) => {
      const created = epics.content.find((e) => e.title === uniqueTitle);
      if (created) await api.deleteEpic(created.id);
    });
  });

  test("task detail of a backlog task offers Edit and Delete and points to its Story", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const uniqueTitle = uniqueName("E2E Actions");
    // git_repo.id IS software_project.id post-V45 — pass it directly.
    const epic = await api.createEpic({
      title: uniqueTitle,
      description: "Testing action buttons",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: "Story for action test",
      description: "desc",
    });
    const taskTitle = uniqueName("Task for action test");
    const task = await api.createTask(story.id, {
      title: taskTitle,
      description: "desc",
    });

    await roadmapPage.page.goto(`/tasks/${task.id}`);
    await expect(roadmapPage.taskDetailTitle).toContainText(taskTitle);
    await expect(roadmapPage.taskRunsWithStory).toBeVisible();
    await roadmapPage.openTaskActions();
    await expect(roadmapPage.taskEditButton).toBeVisible();
    await expect(roadmapPage.taskDeleteButton).toBeVisible();
    await roadmapPage.page.keyboard.press("Escape");

    // Clean up
    await api.deleteEpic(epic.id);
  });

  test("Edit affordance is hidden on a Story with a started Task and on a Task that isn't in backlog", async ({
    roadmapPage,
    api,
    cloneableProject,
  }) => {
    test.setTimeout(480_000);
    const uniqueTitle = uniqueName("E2E Edit Guard");
    const epic = await api.createEpic({
      title: uniqueTitle,
      description: "Testing the edit affordance guard",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    const story = await api.createStory(epic.id, {
      title: "Story for edit guard test",
      description: "desc",
    });
    const task = await api.createTask(story.id, {
      title: uniqueName("Task for edit guard test"),
      description: "desc",
    });
    await api.runStoryToFinalApproval(story.id);

    await roadmapPage.page.goto(`/tasks/${task.id}`);
    await expect(roadmapPage.taskDetailStatus).toHaveText(/in progress/);
    await expect(roadmapPage.taskActionsMenuTrigger).toHaveCount(0);

    await roadmapPage.page.goto(`/roadmap/epics/${epic.id}/stories/${story.id}`);
    // Loaded first: while the page loads there is no menu either.
    await expect(roadmapPage.storyDetailTitle).toBeVisible();
    await expect(roadmapPage.storyActionsMenuTrigger).toHaveCount(0);

    // No cleanup: DefaultEpicService#delete rejects an Epic with any started
    // descendant Task, and that's permanent — the Story's run above means this
    // Epic can never be deleted. `uniqueTitle` keeps it from affecting other specs.
  });

  test("delete confirmation dialog works for an Epic", async ({ roadmapPage, api, workerRepo }) => {
    const uniqueTitle = uniqueName("E2E Delete");
    await api.createEpic({
      title: uniqueTitle,
      description: "Will be deleted",
      softwareProjectId: workerRepo.gitRepo.id,
    });

    await roadmapPage.goto();
    await roadmapPage.openEpic(uniqueTitle);

    // Click delete
    await roadmapPage.openEpicActions();
    await roadmapPage.epicDeleteButton.click();

    // Confirmation dialog should appear
    await expect(roadmapPage.deleteEpicConfirmButton).toBeVisible();
    await roadmapPage.deleteEpicConfirmButton.click();

    // The detail page returns to the list only once the delete has succeeded.
    await expect(roadmapPage.page).toHaveURL(/\/roadmap$/);
    await roadmapPage.goto();

    // The epic should no longer appear
    const items = roadmapPage.epicItems.filter({ hasText: uniqueTitle });
    await expect(items).toHaveCount(0);
  });

  test("Story and Task list rows show a Blocked badge without opening the graph, and it clears without a manual refresh once the blocker completes", async ({
    roadmapPage,
    api,
    cloneableProject,
  }) => {
    test.setTimeout(480_000);
    const epic = await api.createEpic({
      title: uniqueName("E2E List Readiness Epic"),
      description: "desc",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("List Readiness Story"),
      description: "desc",
    });
    // The blocker has a Story of its own: a Story run delivers all of its Story's Tasks, and the
    // blocked Task's own Story must stay unrun.
    const blockingStory = await api.createStory(epic.id, {
      title: uniqueName("List Readiness Blocking Story"),
      description: "desc",
    });
    const blockingTask = await api.createTask(blockingStory.id, {
      title: uniqueName("List Readiness Blocking Task"),
      description: "desc",
    });
    const blockedTask = await api.createTask(story.id, {
      title: uniqueName("List Readiness Blocked Task"),
      description: "desc",
    });
    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blockingTask.id,
      blockedItemType: "task",
      blockedItemId: blockedTask.id,
    });
    // Readiness is computed per-item from its own direct/transitive dependency
    // edges, not rolled up from a Story's child Tasks. A Task-to-Task edge leaves
    // the parent Story itself un-blocked, so a second, independent edge blocks
    // a Story directly — exactly how a user would flag "this Story can't
    // start yet" via the same dependency picker used for Task-to-Task edges.
    // That blocked Story is a second, otherwise-empty Story rather than
    // `story` itself: blockingTask blocking `story` — its own container —
    // would, once the containment cascade lands, cascade `story`'s BLOCKED
    // status back down onto blockingTask (a child blocking its own blocked
    // parent), a real deadlock the containment-aware cycle check correctly
    // rejects with 409. A second Story under the same Epic sidesteps that
    // without changing what this test demonstrates, and lets blockingTask
    // keep doing double duty — one Task, one completion, both badges clear.
    const blockedStory = await api.createStory(epic.id, {
      title: uniqueName("List Readiness Blocked Story"),
      description: "desc",
    });
    await api.createDependency({
      blockingItemType: "task",
      blockingItemId: blockingTask.id,
      blockedItemType: "story",
      blockedItemId: blockedStory.id,
    });
    // Settle the blocker's run at its final approval before the page opens, so its pushes cannot
    // re-render the page mid-assertion; its Task is still in progress, so it still blocks.
    const blockingRun = await api.runStoryToFinalApproval(blockingStory.id);

    // Not the graph — the Epic detail page's flat Story list.
    await roadmapPage.goto();
    await roadmapPage.openEpic(epic.title);
    await expect(roadmapPage.storyItemReadinessBadge(blockedStory.title)).toBeVisible();
    // Proves the comment above: a Task-to-Task edge inside `story` never
    // propagates up to block `story` itself.
    await expect(roadmapPage.storyItemReadinessBadge(story.title)).not.toBeVisible();

    // Not the graph — the Story detail page's flat Task list.
    await roadmapPage.openStory(story.title);
    await expect(roadmapPage.taskItemReadinessBadge(blockedTask.title)).toBeVisible();
    await expect(roadmapPage.taskItemReadinessBadge(blockingTask.title)).not.toBeVisible();

    // Deliver the blocking Task through its Story's run and confirm the Task row's badge clears on
    // the already-open Story detail page without a manual reload — exercises the realtime
    // push-driven update flow.
    await api.finishStoryRun(blockingRun.id);
    await api.waitForTaskStatus(blockingTask.id, ["done"]);

    await expect(roadmapPage.taskItemReadinessBadge(blockedTask.title)).not.toBeVisible();

    await roadmapPage.page.goto(`/roadmap/epics/${epic.id}`);
    await expect(roadmapPage.storyItemReadinessBadge(blockedStory.title)).not.toBeVisible();

    // No cleanup: the blocking Story's run moved its Tasks out of backlog, and
    // DefaultEpicService#delete refuses to delete an Epic with any started
    // descendant Task — the uniqueName() title keeps this fixture from
    // colliding with concurrent runs.
  });

  test("set an Epic's priority, then filter and sort the Roadmap list by priority", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    // Two Epics at opposite ends of the priority scale (created via API so the
    // flow under test is the read/filter/sort/re-prioritize path, not create).
    const highEpic = await api.createEpic({
      title: uniqueName("E2E Priority High Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
      priority: "high",
    });
    const lowEpic = await api.createEpic({
      title: uniqueName("E2E Priority Low Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
      priority: "low",
    });

    try {
      await roadmapPage.goto();
      // Each row surfaces its priority badge.
      await expect(roadmapPage.epicItemPriorityBadge(highEpic.title)).toHaveText(/High/);
      await expect(roadmapPage.epicItemPriorityBadge(lowEpic.title)).toHaveText(/Low/);

      // Filter to High-only: the high Epic stays, the low one is hidden.
      await roadmapPage.filterByPriority("high");
      await expect(roadmapPage.epicItems.filter({ hasText: highEpic.title })).toBeVisible();
      await expect(roadmapPage.epicItems.filter({ hasText: lowEpic.title })).toHaveCount(0);

      // Clearing the filter brings the low Epic back.
      await roadmapPage.filterByPriority("all");
      await expect(roadmapPage.epicItems.filter({ hasText: lowEpic.title })).toBeVisible();

      // Priority sort: every other spec's Epics default to "medium", so highEpic/lowEpic
      // are each expected to be the sole occupant of their tier org-wide — but this only
      // asserts each sorts to the FRONT of its own tier (assertSortedToFrontOfTier), not
      // literal row 0, so a stray non-medium Epic elsewhere (another spec's fixture that
      // regresses its own default, or this very test's own fixture left behind by an
      // earlier failed/retried attempt) ties instead of failing the sort check.
      // (A single cross-tier y-position comparison, as this used to do, breaks as
      // soon as the org accumulates more than a page of "medium" Epics — the
      // "low" Epic sorts last org-wide and falls off page 1 long before the "high"
      // one does, silently no-op'ing the old `if (highBox && lowBox)` guard.)

      await roadmapPage.selectSort(/Priority \(High/);
      await assertSortedToFrontOfTier(roadmapPage, highEpic.title, "High");

      await roadmapPage.selectSort(/Priority \(Low/);
      await assertSortedToFrontOfTier(roadmapPage, lowEpic.title, "Low");

      // Re-prioritize the low Epic to High via the inline detail-page selector.
      await roadmapPage.page.goto(`/roadmap/epics/${lowEpic.id}`);
      await expect(roadmapPage.epicDetailPriorityBadge).toHaveText(/Low/);
      await roadmapPage.setPriorityViaSelect(roadmapPage.epicDetailPrioritySelect, "high");
      await expect(roadmapPage.epicDetailPriorityBadge).toHaveText(/High/);
    } finally {
      // Clean up even on failure: left behind, either Epic keeps tying for its tier's front
      // row on every future run of this same test (that is exactly how this test previously
      // regressed itself after a transient failure).
      await api.deleteEpic(highEpic.id);
      await api.deleteEpic(lowEpic.id);
    }
  });

  test("set and clear a target date on an Epic detail view", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Target Date Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });

    await roadmapPage.page.goto(`/roadmap/epics/${epic.id}`);
    await expect(roadmapPage.epicDetailTargetDateInput).toHaveValue("");

    await roadmapPage.fillTargetDate(roadmapPage.epicDetailTargetDateInput, "2026-08-13");
    await expect(roadmapPage.epicDetailTargetDateInput).toHaveValue("2026-08-13");

    // Reload — the value must have persisted server-side, not just in local state.
    await roadmapPage.page.reload();
    await expect(roadmapPage.epicDetailTargetDateInput).toHaveValue("2026-08-13");

    await roadmapPage.clearTargetDate(roadmapPage.epicDetailTargetDateInput);
    await expect(roadmapPage.epicDetailTargetDateInput).toHaveValue("");

    // Clean up.
    await api.deleteEpic(epic.id);
  });

  test("set and clear a target date on a Story detail view", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Target Date Story Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("E2E Target Date Story"),
      description: "desc",
    });

    await roadmapPage.page.goto(`/roadmap/epics/${epic.id}/stories/${story.id}`);
    await expect(roadmapPage.storyDetailTargetDateInput).toHaveValue("");

    await roadmapPage.fillTargetDate(roadmapPage.storyDetailTargetDateInput, "2026-08-13");
    await expect(roadmapPage.storyDetailTargetDateInput).toHaveValue("2026-08-13");

    // Reload — the value must have persisted server-side, not just in local state.
    await roadmapPage.page.reload();
    await expect(roadmapPage.storyDetailTargetDateInput).toHaveValue("2026-08-13");

    await roadmapPage.clearTargetDate(roadmapPage.storyDetailTargetDateInput);
    await expect(roadmapPage.storyDetailTargetDateInput).toHaveValue("");

    // Clean up.
    await api.deleteEpic(epic.id);
  });

  test("the detail pages name their place on the roadmap, say what blocks a Story, and show each field once", async ({
    roadmapPage,
    api,
    workerRepo,
  }) => {
    const page = roadmapPage.page;
    const epic = await api.createEpic({
      title: uniqueName("E2E Detail Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    let dep: { id: string } | undefined;
    try {
      const blocker = await api.createStory(epic.id, { title: uniqueName("E2E Detail Blocker"), description: "desc" });
      const blocked = await api.createStory(epic.id, { title: uniqueName("E2E Detail Blocked"), description: "desc" });
      const task = await api.createTask(blocked.id, { title: uniqueName("E2E Detail Task"), description: "desc" });
      dep = await api.createDependency({
        blockingItemType: "story",
        blockingItemId: blocker.id,
        blockedItemType: "story",
        blockedItemId: blocked.id,
      });

      await page.goto(`/roadmap/epics/${epic.id}`);
      await expect(roadmapPage.epicDetailTitle).toHaveText(epic.title);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
      await expect(page.getByTestId("epic-detail-meta").locator("time")).toHaveCount(1);
      await expect(roadmapPage.epicDetailPrioritySelect.getByTestId("epic-detail-priority-badge")).toHaveText("Medium");

      await page.goto(`/roadmap/epics/${epic.id}/stories/${blocked.id}`);
      await expect(roadmapPage.storyDetailTitle).toHaveText(blocked.title);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      const epicCrumb = page.getByTestId("roadmap-breadcrumb-epic");
      await expect(epicCrumb).toHaveText(epic.title);
      await expect(epicCrumb).toHaveAttribute("href", `/roadmap/epics/${epic.id}`);
      const reason = page.getByTestId("story-start-run-reason");
      await expect(reason).toContainText(blocker.title);
      await expect(roadmapPage.storyStartRunButton).toBeDisabled();
      await expect(roadmapPage.storyStartRunButton).toHaveAccessibleDescription(`Blocked by: ${blocker.title}`);
      const reasonLeads = await reason.evaluate((el) => {
        const fields = document.querySelector('[data-testid="story-detail-properties"]');
        return fields != null && (el.compareDocumentPosition(fields) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      });
      expect(reasonLeads, "what blocks the Story sits above its fields").toBe(true);

      await page.goto(`/tasks/${task.id}`);
      await expect(roadmapPage.taskDetailTitle).toHaveText(task.title);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByTestId("roadmap-breadcrumb-epic")).toHaveText(epic.title);
      await expect(roadmapPage.backToStoryLink).toHaveText(blocked.title);
      await expect(page.getByTestId("task-detail-priority-badge")).toHaveText("Medium");
      await expect(page.getByTestId("task-detail-meta").locator("time")).toHaveCount(1);
    } finally {
      if (dep) await api.deleteDependency(dep.id);
      await api.deleteEpic(epic.id);
    }
  });

  test("'Ready to start' filter on the Roadmap list shows only Epics with unblocked work", async ({
    roadmapPage,
    api,
    cloneableProject,
  }) => {
    test.setTimeout(300_000);
    const readyEpic = await api.createEpic({
      title: uniqueName("E2E Ready Filter Ready Epic"),
      description: "desc",
      softwareProjectId: cloneableProject.id,
    });
    const unblockedStory = await api.createStory(readyEpic.id, {
      title: "Unblocked story",
      description: "desc",
    });
    // The filter counts startable Tasks, not Stories, so each Epic needs real backlog work under
    // it — otherwise both would be filtered out for being empty and the blocked one would drop
    // out for the wrong reason.
    await api.createTask(unblockedStory.id, { title: "Unblocked task", description: "desc" });

    const blockedEpic = await api.createEpic({
      title: uniqueName("E2E Ready Filter Blocked Epic"),
      description: "desc",
      softwareProjectId: cloneableProject.id,
    });
    const blockedStory = await api.createStory(blockedEpic.id, {
      title: "Blocked story",
      description: "desc",
    });
    await api.createTask(blockedStory.id, { title: "Blocked task", description: "desc" });
    const blockerEpic = await api.createEpic({
      title: uniqueName("E2E Ready Filter Blocker Owner Epic"),
      description: "desc",
      softwareProjectId: cloneableProject.id,
    });
    const blockerStory = await api.createStory(blockerEpic.id, {
      title: "Blocker story",
      description: "desc",
    });
    await api.createDependency({
      blockingItemType: "story",
      blockingItemId: blockerStory.id,
      blockedItemType: "story",
      blockedItemId: blockedStory.id,
    });

    await roadmapPage.goto();
    await expect(roadmapPage.epicItems.filter({ hasText: readyEpic.title })).toBeVisible();
    await expect(roadmapPage.epicItems.filter({ hasText: blockedEpic.title })).toBeVisible();

    await roadmapPage.readyToStartToggle.click();

    await expect(roadmapPage.epicItems.filter({ hasText: readyEpic.title })).toBeVisible();
    await expect(roadmapPage.epicItems.filter({ hasText: blockedEpic.title })).toHaveCount(0);

    // Clean up.
    await api.deleteEpic(readyEpic.id);
    await api.deleteEpic(blockedEpic.id);
    await api.deleteEpic(blockerEpic.id);
  });
});
