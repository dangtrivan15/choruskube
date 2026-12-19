import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

// Single-session flow: open the Task Board, drop a Task card on a column it may not enter,
// then reload and confirm the card stayed put server-side.
//
// Scoped down the same way roadmap-board.spec.ts is: this does not drive a
// two-browser-context live-update scenario (another viewer seeing the drag
// over the roadmap-items STOMP feed) — that's covered at the unit level by
// TaskBoardPage.test.tsx's STOMP-triggered-refetch test.
test.describe("Task Board", () => {
  test("displays board with columns", async ({ taskBoardPage }) => {
    await taskBoardPage.goto();
    await expect(taskBoardPage.column("backlog")).toBeVisible();
    await expect(taskBoardPage.column("in_progress")).toBeVisible();
    await expect(taskBoardPage.column("done")).toBeVisible();
  });

  test("switching the ticket type to Epics keeps the Board view", async ({ taskBoardPage, page }) => {
    await taskBoardPage.goto();
    await taskBoardPage.viewControls.selectTicketType("epic");
    await expect(page.getByTestId("roadmap-board-heading")).toBeVisible();
    await expect(page).toHaveURL(/\/roadmap\/board$/);
  });

  test("List view opens the Task list, not the Epic list", async ({ taskBoardPage, page }) => {
    await taskBoardPage.goto();
    await taskBoardPage.listViewLink.click();
    await expect(page.getByTestId("task-list-heading")).toBeVisible();
    await expect(page).toHaveURL(/\/roadmap\/tasks$/);
  });

  test("Timeline is not offered for Tasks at all", async ({ taskBoardPage }) => {
    await taskBoardPage.goto();
    // The timeline endpoint returns Epic lanes and Story markers and no Task data, so there is
    // nothing to render — the button is absent rather than disabled.
    await expect(taskBoardPage.viewControls.view("timeline")).toHaveCount(0);
  });

  test("switching the ticket type from the Epic board reaches the Task board", async ({
    roadmapBoardPage,
    page,
  }) => {
    await roadmapBoardPage.goto();
    await roadmapBoardPage.viewControls.selectTicketType("task");
    await expect(page.getByTestId("task-board-heading")).toBeVisible();
    await expect(page).toHaveURL(/\/roadmap\/board\/tasks$/);
  });

  test("a backlog card dropped on In Progress stays in Backlog", async ({
    taskBoardPage,
    api,
    cloneableProject,
  }) => {
    const uniqueTitle = uniqueName("E2E Board Task");
    const epic = await api.createEpic({
      title: `Epic for ${uniqueTitle}`,
      description: "Epic for the task board E2E test",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("Task board test story"),
      description: "A story holding the fixture task",
    });
    await api.createTask(story.id, {
      title: uniqueTitle,
      description: "Task for the task board E2E test",
    });

    try {
      await taskBoardPage.goto();
      await taskBoardPage.expectCardInColumn(uniqueTitle, "backlog");

      // A Task starts only with its Story's run: the board refuses the drop with a toast, sends no
      // write, and the card stays put. The toast is what proves the refusal; the short no-write
      // window alone cannot tell "refused" from "a slow write".
      const write = await taskBoardPage.dropCardOnColumn(uniqueTitle, "in_progress");
      expect(write).toBeNull();
      await expect(taskBoardPage.page.getByText("A Task starts with its Story's run").first()).toBeVisible();
      await taskBoardPage.expectCardInColumn(uniqueTitle, "backlog");

      await taskBoardPage.goto();
      await taskBoardPage.expectCardInColumn(uniqueTitle, "backlog");
    } finally {
      await api.deleteEpic(epic.id);
    }
  });
});
