import { test, expect } from "../fixtures";
import { uniqueName, type Epic, type TestApiClient } from "../helpers/api-client";
import { agentLogLinesForRun } from "../helpers/docker";
import { addWireMockStub, findWireMockRequests, headerOf, removeWireMockStub } from "../helpers/wiremock";
import type { RunPullRequestResponse } from "../../src/lib/types";

/**
 * A Story run on E2eTestDataSeeder's mock copy of Story Run. mock-agent.sh's story_plan keeps the
 * Story's backlog Tasks, drops each one whose title holds `[e2e-plan:drop]` and proposes one
 * `Follow-up for <story id>` Task; story_build moves every Task of the set through started, built
 * and merged, pushes a marker commit and registers PR 7001, which WireMock merges; story_review
 * approves. Test keeps production's config, so its commit check runs on what Build recorded.
 *
 * The Worker's cleanup lists Task branches through the GitHub stub, which no push reaches, so the
 * first test stubs that list for its run: the merged Tasks' branches, and a branch for the Task the
 * plan dropped, as a Task dropped by a later re-plan after Build pushed it would leave.
 */

// An Autopilot tick from another worker starts story runs board-wide in priority order, and its run
// on one of these Stories would refuse this spec's own start: low priority puts them last.
async function epicOnProject(api: TestApiClient, projectId: string): Promise<Epic> {
  return api.createEpic({
    title: uniqueName("E2E Story Run Epic"),
    description: "Epic for story-run.spec.ts",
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

test.describe("Story run", () => {
  test("a story run plans, builds, reviews, tests and merges, closing its Tasks; the Story then waits in Done", async ({
    api,
    cloneableProject,
    page,
    storyBoardPage,
    roadmapBoardPage,
    roadmapPage,
  }) => {
    test.setTimeout(540_000);
    const epic = await epicOnProject(api, cloneableProject.id);
    let runId: string | null = null;
    const stubs: string[] = [];
    try {
      const story = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Story"),
        description: "Story for story-run.spec.ts",
      });
      const task = (title: string) =>
        api.createTask(story.id, { title, description: "Task for story-run.spec.ts" });
      const a = await task(uniqueName("E2E Story Run Task A"));
      const b = await task(uniqueName("E2E Story Run Task B"));
      const c = await task(`${uniqueName("E2E Story Run Task C")} [e2e-plan:drop]`);

      const run = await api.startStoryRun(story.id);
      runId = run.id;
      const gate = await api.waitForGate(run.id, "approve_plan", 180_000);
      const atGate = (await api.getRun(run.id)).nodeExecutions.find((n) => n.id === gate.id)!;
      expect(atGate.storyTaskDeletions).toEqual([
        { taskId: c.id, title: c.title, reason: "e2e drop marker", waiting: [] },
      ]);
      await api.signalNode(run.id, gate.id, { decision: "approved" });

      const fa = await api.waitForGate(run.id, "final_approval", 300_000);
      const rows = await api.listStoryTasks(run.id);
      const followUp = rows.find((r) => r.title === `Follow-up for ${story.id}`);
      expect(followUp, "the follow-up Task the plan proposed joins the set").toBeDefined();
      expect(rows.map((r) => r.taskId).sort()).toEqual([a.id, b.id, followUp!.taskId].sort());
      expect(rows.map((r) => r.state)).toEqual(["merged", "merged", "merged"]);
      await expect(api.getTask(c.id)).rejects.toThrow(/→ 404:/);

      const taskBranch = (taskId: string) => `choruskube-run-${run.id}-task-${taskId}`;
      const taskCompare = (taskId: string) => `/repos/e2e-test/mock-repo/compare/.+\\.\\.\\.${taskBranch(taskId)}`;
      const taskDelete = (taskId: string) => `/repos/e2e-test/mock-repo/git/refs/heads/${taskBranch(taskId)}`;
      stubs.push(
        await addWireMockStub({
          priority: 1,
          request: {
            method: "GET",
            urlPath: `/repos/e2e-test/mock-repo/git/matching-refs/heads/choruskube-run-${run.id}-task-`,
          },
          response: {
            status: 200,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(
              [...rows.map((r) => r.taskId), c.id].map((id) => ({ ref: `refs/heads/${taskBranch(id)}` })),
            ),
          },
        }),
        await addWireMockStub({
          priority: 1,
          request: { method: "GET", urlPathPattern: taskCompare(c.id) },
          response: {
            status: 200,
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ahead_by: 2, status: "ahead" }),
          },
        }),
      );

      // story_build --probe-check exits 1 unless the Build check refused 'built' while the last
      // Task was unmerged, naming it; summary.md carries the refusal it saw.
      const build = (await api.getRun(run.id)).nodeExecutions.find((n) => n.label === "build")!;
      const summary = await api.getArtifactText(run.id, build.id, "summary.md");
      expect(summary).toContain("Cannot finish with 'built'");
      expect(rows.some((r) => summary.includes(`(${r.taskId}) is built, not merged`))).toBe(true);

      // A passing commit check leaves no execution log or artifact, only the driver's stdout: without
      // this, a story_commit_check lost on its way to Test's pod would still read as passed.
      expect(await agentLogLinesForRun(run.id)).toContain("Story commit check passed");

      await api.signalNode(run.id, fa.id, { decision: "approved" });
      await api.waitForRunCompletion(run.id, 150_000);
      for (const r of rows) await api.waitForTaskStatus(r.taskId, ["done"], 60_000);
      await api.waitForStorySpecVersion(story.id, 1, 90_000);

      const merged = (await api.getRun(run.id)) as unknown as { pullRequests: RunPullRequestResponse[] };
      expect(merged.pullRequests.length).toBeGreaterThan(0);
      expect(merged.pullRequests.every((pr) => pr.mergedAt != null)).toBe(true);

      // Cleanup runs after the run's completed status is written, so poll for its last deletes. A
      // merged Task's branch goes without a compare; the dropped Task's branch is compared and kept.
      // A retried cleanup activity repeats its calls, so each is counted at least once, not exactly.
      await expect(async () => {
        for (const r of rows) {
          const deletes = await findWireMockRequests({ method: "DELETE", url: taskDelete(r.taskId) });
          expect(deletes.length).toBeGreaterThan(0);
        }
        const compares = await findWireMockRequests({ method: "GET", urlPattern: taskCompare(c.id) });
        expect(compares.length).toBeGreaterThan(0);
      }).toPass({ timeout: 60_000 });
      const cleanup = [];
      for (const r of rows) {
        cleanup.push(...(await findWireMockRequests({ method: "DELETE", url: taskDelete(r.taskId) })));
        expect(await findWireMockRequests({ method: "GET", urlPattern: taskCompare(r.taskId) })).toHaveLength(0);
      }
      const droppedCompares = await findWireMockRequests({ method: "GET", urlPattern: taskCompare(c.id) });
      expect(await findWireMockRequests({ method: "DELETE", url: taskDelete(c.id) })).toHaveLength(0);
      for (const req of [...cleanup, ...droppedCompares]) {
        expect(headerOf(req, "User-Agent")).toBe("choruskube-worker");
      }

      // Every Task is done and nothing has rolled the Story out, so the boards show it, and its Epic,
      // in Done. Only Rolled Out takes it from there; Start offers that move before a new run.
      await storyBoardPage.goto();
      await storyBoardPage.expectCardInColumn(story.title, "done");
      expect(
        await storyBoardPage.dropCardOnColumn(story.title, "in_progress"),
        "a Done card dropped on In Progress writes nothing",
      ).toBeNull();
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: "Its Tasks are all done." })).toBeVisible();
      await storyBoardPage.expectCardInColumn(story.title, "done");
      await roadmapBoardPage.goto();
      await roadmapBoardPage.expectCardInColumn(epic.title, "done");

      await page.goto(`/roadmap/epics/${epic.id}/stories/${story.id}`);
      await roadmapPage.storyStartRunButton.click();
      await expect(roadmapPage.storyStartRunDialog).toContainText(
        `All ${rows.length} Tasks of this Story are done`,
      );
      await expect(roadmapPage.storyStartRunConfirm).toHaveText("Start a new run anyway");
      await roadmapPage.storyStartRunRollOut.click();
      await expect(roadmapPage.storyStartRunDialog).toHaveCount(0);
      await expect.poll(async () => (await api.getStory(story.id)).stage).toBe("rolled_out");
      await storyBoardPage.goto();
      await storyBoardPage.expectCardInColumn(story.title, "rolled_out");
    } finally {
      for (const id of stubs) await removeWireMockStub(id).catch(() => {});
      // Left open, the run would park at a gate for the rest of the suite.
      if (runId) await api.cancelRun(runId).catch(() => {});
      await deleteEpicUnlessDelivered(api, epic.id);
    }
  });

  test("approving a plan that deletes a Task other work waits on asks first, then deletes the wait with it", async ({
    api,
    cloneableProject,
    runMonitorPage,
  }) => {
    test.setTimeout(300_000);
    const epic = await epicOnProject(api, cloneableProject.id);
    let runId: string | null = null;
    try {
      const s = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Dropping Story"),
        description: "Story for story-run.spec.ts",
      });
      await api.createTask(s.id, {
        title: uniqueName("E2E Story Run Kept Task"),
        description: "Task for story-run.spec.ts",
      });
      const dropped = await api.createTask(s.id, {
        title: `${uniqueName("E2E Story Run Waited-On Task")} [e2e-plan:drop]`,
        description: "Task for story-run.spec.ts",
      });
      const other = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Waiting Story"),
        description: "Story for story-run.spec.ts",
      });
      const waiting = await api.createTask(other.id, {
        title: uniqueName("E2E Story Run Waiting Task"),
        description: "Task for story-run.spec.ts",
      });
      const edge = await api.createDependency({
        blockingItemType: "task",
        blockingItemId: dropped.id,
        blockedItemType: "task",
        blockedItemId: waiting.id,
      });

      const run = await api.startStoryRun(s.id);
      runId = run.id;
      const gate = await api.waitForGate(run.id, "approve_plan", 180_000);
      const atGate = (await api.getRun(run.id)).nodeExecutions.find((n) => n.id === gate.id)!;
      expect(atGate.storyTaskDeletions).toEqual([
        {
          taskId: dropped.id,
          title: dropped.title,
          reason: "e2e drop marker",
          waiting: [
            {
              dependencyId: edge.id,
              type: "task",
              id: waiting.id,
              title: waiting.title,
              parentType: "story",
              parentId: other.id,
              parentTitle: other.title,
            },
          ],
        },
      ]);

      await runMonitorPage.goto(run.id);
      await runMonitorPage.selectNode("approve_plan");
      const page = runMonitorPage.page;
      await expect(page.getByTestId("gate-story-task-waiter")).toHaveText(
        `Task '${waiting.title}' in Story '${other.title}'`,
      );
      await runMonitorPage.approveGate();
      const dialog = page.getByTestId("gate-outside-waits-dialog");
      await expect(dialog).toContainText(waiting.title);
      await page.getByTestId("gate-outside-waits-confirm").click();

      await api.waitForNodeStatus(run.id, "approve_plan", ["completed"], 90_000);
      await expect(api.getTask(dropped.id)).rejects.toThrow(/→ 404:/);
      expect((await api.getGraph(epic.id)).dependencies.map((d) => d.id)).not.toContain(edge.id);
      expect((await api.getTask(waiting.id)).status).toBe("backlog");
    } finally {
      if (runId) await api.cancelRun(runId).catch(() => {});
      await deleteEpicUnlessDelivered(api, epic.id);
    }
  });

  test("an approval that leaves a Task waiting outside the Story ends the run blocked", async ({
    api,
    cloneableProject,
  }) => {
    test.setTimeout(300_000);
    const epic = await epicOnProject(api, cloneableProject.id);
    let runId: string | null = null;
    try {
      const s = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Blocked Story"),
        description: "Story for story-run.spec.ts",
      });
      const e = await api.createTask(s.id, {
        title: uniqueName("E2E Story Run Waiting Task"),
        description: "Task for story-run.spec.ts",
      });
      const t = await api.createStory(epic.id, {
        title: uniqueName("E2E Story Run Blocker Story"),
        description: "Story for story-run.spec.ts",
      });
      const f = await api.createTask(t.id, {
        title: uniqueName("E2E Story Run Blocker Task"),
        description: "Task for story-run.spec.ts",
      });
      await api.createDependency({
        blockingItemType: "task",
        blockingItemId: f.id,
        blockedItemType: "task",
        blockedItemId: e.id,
      });

      const run = await api.startStoryRun(s.id);
      runId = run.id;
      const gate = await api.waitForGate(run.id, "approve_plan", 180_000);
      await api.signalNode(run.id, gate.id, { decision: "approved" });

      // The approval is rewritten from live state, so the gate itself records the outcome and why.
      const approval = await api.waitForNodeStatus(run.id, "approve_plan", ["completed"], 90_000);
      expect(approval.decision).toBe("blocked");
      expect(approval.result ?? "").toContain(f.id);
      await api.waitForRunStatus(run.id, ["blocked"], 90_000);
      expect((await api.getTask(e.id)).status).toBe("backlog");
      expect((await api.listStoryTasks(run.id)).find((r) => r.taskId === e.id)?.state).toBe("planned");
    } finally {
      if (runId) await api.cancelRun(runId).catch(() => {});
      await deleteEpicUnlessDelivered(api, epic.id);
    }
  });
});
