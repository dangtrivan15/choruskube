import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("Run Lifecycle", () => {
  test.describe("Run List", () => {
    test("displays the runs page with table", async ({ runListPage }) => {
      await runListPage.goto();
      await expect(runListPage.heading).toBeVisible();
      await expect(runListPage.startRunButton).toBeVisible();
    });

    test("shows empty state or run rows after load", async ({ runListPage }) => {
      await runListPage.goto();
      await runListPage.waitForTableLoad();
      // Either we have runs or the empty state
      const rowCount = await runListPage.getRunCount();
      if (rowCount === 0) {
        await expect(runListPage.emptyState).toBeVisible();
      } else {
        await expect(runListPage.runRows.first()).toBeVisible();
      }
    });

    // completedRun only guarantees the filtered page is not empty.
    test("status filter shows only runs in the chosen status", async ({ runListPage, completedRun: _ }) => {
      await runListPage.goto();
      await runListPage.waitForTableLoad();

      await runListPage.filterByStatus("Completed");

      // The table keeps the unfiltered rows on screen until the filtered page arrives, so both
      // counts are read together and retried until they describe the filtered page.
      const otherStatusRows = runListPage.runRows.filter({
        hasNot: runListPage.page.getByText("completed", { exact: true }),
      });
      await expect(async () => {
        expect(await runListPage.runRows.count()).toBeGreaterThan(0);
        expect(await otherStatusRows.count()).toBe(0);
      }).toPass();
    });
  });

  test.describe("Start Run Dialog", () => {
    test("opens and shows template selector", async ({ runListPage }) => {
      await runListPage.goto();
      await runListPage.openStartRunDialog();

      // Dialog should be visible with template selector
      await expect(runListPage.templateSelect).toBeVisible();
    });

    test("start button is disabled until template is selected", async ({ runListPage }) => {
      await runListPage.goto();
      await runListPage.openStartRunDialog();

      // Start button should be disabled without template selection
      await expect(runListPage.startButton).toBeDisabled();
    });

    test("lists the templates only a Story or a Task starts as disabled, with where to start them", async ({
      runListPage,
      api,
    }) => {
      const templates = (await api.listTemplates()).content;
      const roadmapOnly = ["story-run", "delivery-check"].map((graphId) => {
        const t = templates.find((c) => c.graphId === graphId);
        expect(t, `${graphId} should be seeded`).toBeDefined();
        expect(t!.standaloneStartRefusal, `${graphId} should carry its refusal`).toBeTruthy();
        return t!;
      });

      await runListPage.goto();
      await runListPage.openStartRunDialog();
      await runListPage.templateSelect.click();

      for (const t of roadmapOnly) {
        const option = runListPage.page.getByRole("option", { name: new RegExp(`^${t.name} v${t.version}`) });
        await expect(option).toHaveAttribute("aria-disabled", "true");
        await expect(option).toContainText(t.standaloneStartRefusal!);
      }
      await expect(runListPage.page.getByRole("option", { name: /^e2e-linear-pipeline v/ })).not.toHaveAttribute(
        "aria-disabled",
        "true",
      );
    });

    test("can start a run with a template", async ({ runListPage, api }) => {
      // Assert the fixture exists so a seeder rename fails loudly, then drive
      // the dialog with the same UI-visible name (the picker renders t.name).
      await api.getTemplateByName("e2e-linear-pipeline");

      // Run names are capped at 30 chars server-side (RunService.RUN_NAME_MAX_LENGTH)
      // and silently truncated with a "…" marker past that — keep the uniqueName()
      // prefix short so this stays under the limit (the poll below does an exact
      // name match against the server-stored, possibly-truncated value).
      const runName = uniqueName("e2e-lc");
      await runListPage.goto();
      await runListPage.startRun("e2e-linear-pipeline", runName);

      // The dialog closed on success — the run now exists server-side. Find it
      // by its UI name, then drive the mock-agent pipeline to completion via the
      // polling helper (proves the UI-initiated run actually executes).
      let startedId: string | null = null;
      await expect
        .poll(
          async () => {
            const runs = await api.listRuns(undefined, runName);
            startedId = runs.content.find((r) => r.name === runName)?.id ?? null;
            return startedId;
          },
          { timeout: 15_000, message: "run started via the UI dialog should be listed" },
        )
        .not.toBeNull();

      const finished = await api.waitForRunStatus(startedId!, ["completed"], 120_000);
      expect(finished.status).toBe("completed");
    });
  });

  test.describe("Run Monitor", () => {
    test("navigating from run list to run detail", async ({ runListPage, api }) => {
      // Start a run via API for reliable setup
      const template = await api.getTemplateByName("e2e-linear-pipeline");

      const run = await api.startRun({
        graphTemplateId: template.id,
        name: "e2e-monitor-nav-test",
      });

      await runListPage.goto();
      await runListPage.waitForTableLoad();
      await runListPage.clickRunById(run.id);

      // Should be on the run monitor page
      await expect(runListPage.page).toHaveURL(new RegExp(`/runs/${run.id}`));
    });

    test("shows run header with status", async ({ runMonitorPage, api }) => {
      const template = await api.getTemplateByName("e2e-linear-pipeline");

      const run = await api.startRun({
        graphTemplateId: template.id,
        name: "e2e-header-test",
      });

      await runMonitorPage.goto(run.id);
      await expect(runMonitorPage.runTitle).toBeVisible();
      await expect(runMonitorPage.runStatus).toBeVisible();
    });

    test("long Epic/Story titles keep the breadcrumb on one line, with the full title on hover", async ({
      runMonitorPage,
      api,
      cloneableProject,
    }) => {
      test.setTimeout(300_000);
      // ~120 chars each — long enough that naive word-wrapping would push the
      // breadcrumb to multiple lines if truncation weren't working.
      const longEpicTitle = uniqueName(
        "E2E Breadcrumb Epic With A Very Long Title That Would Wrap Onto Several Lines Without Truncation Applied Here Today",
      );
      const longStoryTitle = uniqueName(
        "E2E Breadcrumb Story With An Equally Long Title That Would Also Wrap Onto Several Lines Without Truncation Logic",
      );
      const epic = await api.createEpic({
        title: longEpicTitle,
        description: "Testing breadcrumb truncation",
        softwareProjectId: cloneableProject.id,
        priority: "low",
      });
      const story = await api.createStory(epic.id, {
        title: longStoryTitle,
        description: "desc",
      });
      await api.createTask(story.id, {
        title: "Breadcrumb truncation task",
        description: "desc",
      });

      const started = await api.startStoryRun(story.id);

      await runMonitorPage.goto(started.id);

      const breadcrumb = runMonitorPage.roadmapBreadcrumb;
      await expect(breadcrumb).toBeVisible();
      // The Story's title is the run's title, so the breadcrumb's Story crumb names the level.
      await expect(runMonitorPage.runTitle).toContainText(longStoryTitle);
      await expect(breadcrumb).toContainText(longEpicTitle);
      await expect(runMonitorPage.page.getByTestId("roadmap-breadcrumb-story")).toHaveText("Story");
      const box = await breadcrumb.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeLessThanOrEqual(32);

      // A STOMP live-update re-render can move the hovered element out from under an
      // already-resting cursor before the tooltip assertion observes it (see
      // e2e/PARALLELISM.md's hover-under-concurrency section) — toPass() re-hovers on
      // each attempt rather than trusting a single hover-then-assert.
      // The Epic crumb must keep a usable width beside the long Story leaf, not collapse to its icon.
      const epicCrumb = runMonitorPage.page.getByTestId("roadmap-breadcrumb-epic");
      expect((await epicCrumb.boundingBox())!.width).toBeGreaterThan(40);
      await expect(async () => {
        await epicCrumb.hover();
        await expect(runMonitorPage.page.getByRole("tooltip")).toContainText(longEpicTitle);
      }).toPass({ timeout: 15_000 });
      await expect(async () => {
        await runMonitorPage.page.getByTestId("roadmap-breadcrumb-story").hover();
        await expect(runMonitorPage.page.getByRole("tooltip")).toContainText(longStoryTitle);
      }).toPass({ timeout: 15_000 });

      // No cleanup: the story run's Tasks have left "backlog", and DefaultEpicService#delete refuses an
      // Epic with any started descendant Task, to preserve run history. The uniqueName() titles
      // keep this fixture from colliding with other runs of this spec.
    });

    test("DAG visualization renders nodes", async ({ runMonitorPage, api }) => {
      const template = await api.getTemplateByName("e2e-linear-pipeline");

      const run = await api.startRun({
        graphTemplateId: template.id,
        name: "e2e-dag-test",
      });

      await runMonitorPage.goto(run.id);
      await expect(runMonitorPage.dagContainer).toBeVisible();

      // DAG should render nodes
      await expect(runMonitorPage.dagNodes.first()).toBeVisible({
        timeout: 15_000,
      });
    });

    test("clicking a DAG node opens detail panel", async ({ runMonitorPage, api }) => {
      const template = await api.getTemplateByName("e2e-linear-pipeline");

      const run = await api.startRun({
        graphTemplateId: template.id,
        name: "e2e-detail-panel-test",
      });

      await runMonitorPage.goto(run.id);
      await expect(runMonitorPage.dagNodes.first()).toBeVisible({
        timeout: 15_000,
      });

      // Click the first visible dag node
      await runMonitorPage.dagNodes.first().click();
      await expect(runMonitorPage.detailPanel).toBeVisible();
      await expect(runMonitorPage.detailNodeLabel).toBeVisible();
    });

    test("cancel button terminates a running workflow", async ({ runMonitorPage, api }) => {
      // A gated template rather than the linear pipeline: this run parks at the human
      // gate and stays non-terminal, so there is reliably something left to cancel.
      // Against the pipeline the mock agent finishes in seconds, and under a slower
      // stack the run reaches `completed` before the click lands — at which point
      // `RunService.cancelRun` correctly refuses a terminal run and the status assertion
      // below sees "completed" instead.
      const template = await api.getTemplateByName("e2e-human-gate");

      const run = await api.startRun({
        graphTemplateId: template.id,
        name: uniqueName("e2e-cancel-test"),
      });

      await runMonitorPage.goto(run.id);

      // `cancelRun` opens the ⋯ menu and confirms; its clicks wait for the menu item and the
      // confirm to appear, so a slow first paint cannot skip the cancel.
      await runMonitorPage.cancelRun();
      await runMonitorPage.waitForStatus(/cancel/i);
    });
  });
});
