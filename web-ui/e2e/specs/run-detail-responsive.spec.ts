// Responsive behaviour of the Run Monitor page across the three layout tiers
// (phone < 768px, tablet 768-1023px, desktop/docked >= 1024px). Each
// describe block pins its own viewport via test.use() before navigating, so
// a tier's assertions always see the tier they were written for.
import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";

test.describe("Run detail — desktop (docked)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("opens on the waiting gate with no click, keeps it across a reload, and run info stays visible", async ({
    runMonitorPage,
    api,
    workerRepo,
  }) => {
    const template = await api.getTemplateByName("e2e-human-gate");
    // On the docked tier the strip renders only when the run has run info, so give it a project.
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-desktop"),
      inputs: { software_project_id: workerRepo.gitRepo.id },
    });

    await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

    await runMonitorPage.goto(run.id);

    // Desktop auto-focuses the attention node once, with no click — the awaiting gate.
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.detailNodeLabel).toHaveAttribute("data-label", "review_gate");
    await expect(runMonitorPage.page).toHaveURL(/[?&]node=[^&]+/);
    await expect(runMonitorPage.runSummary).toBeVisible();

    await runMonitorPage.page.reload();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.detailNodeLabel).toHaveAttribute("data-label", "review_gate");
    await expect(runMonitorPage.page).toHaveURL(/[?&]node=[^&]+/);
    await expect(runMonitorPage.runSummary).toBeVisible();
  });
});

test.describe("Run detail — desktop header", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the header is the run's one title, its meta and no strip", async ({ runMonitorPage, completedRun }) => {
    await runMonitorPage.goto(completedRun.id);

    const headings = runMonitorPage.page.locator("h1");
    await expect(headings).toHaveCount(1);
    await expect(headings).toHaveAttribute("data-testid", "run-header-title");
    await expect(runMonitorPage.runTitle).toBeVisible();
    await expect(runMonitorPage.runSummary).toHaveAttribute("data-variant", "header");
    await expect(runMonitorPage.page.locator('[data-variant="strip"]')).toHaveCount(0);
  });

  test("the page rises in, and reduced motion keeps it still", async ({ runMonitorPage, completedRun }) => {
    const shiftEnter = () =>
      runMonitorPage.page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue("--shift-enter").trim(),
      );

    await runMonitorPage.page.emulateMedia({ reducedMotion: "no-preference" });
    await runMonitorPage.goto(completedRun.id);
    const animationName = await runMonitorPage.runSummary.evaluate((el) => getComputedStyle(el).animationName);
    expect(animationName).toBe("page-enter");
    expect(await shiftEnter()).toBe("10px");

    await runMonitorPage.page.emulateMedia({ reducedMotion: "reduce" });
    expect(await shiftEnter()).toBe("0px");
  });

  test("a waiting gate offers Review in the header and no banner", async ({
    runMonitorPage,
    parkedGateRun,
  }) => {
    // A valid ?node suppresses the auto-focus, so the panel opens on a node other than the gate.
    const draft = parkedGateRun.nodeExecutions.find((ne) => ne.label === "draft");
    expect(draft).toBeTruthy();
    await runMonitorPage.page.goto(`/runs/${parkedGateRun.id}?node=${draft!.templateNodeId}`);
    await expect(runMonitorPage.runTitle).toBeVisible({ timeout: 15_000 });
    await expect(runMonitorPage.detailNodeLabel).toHaveAttribute("data-label", "draft");

    // The one waiting node is the one Review opens, so the banner would say it twice.
    await expect(runMonitorPage.reviewButton).toBeVisible();
    await expect(runMonitorPage.attentionBanner).toHaveCount(0);
    await expect(runMonitorPage.reviewButton).toHaveText("Review Review Gate");

    await runMonitorPage.reviewButton.click();
    await expect(runMonitorPage.detailPanel).toBeVisible();
    await expect(runMonitorPage.detailNodeLabel).toHaveAttribute("data-label", "review_gate");
  });
});

test.describe("Run detail — tablet", () => {
  test.use({ viewport: { width: 834, height: 1112 } });

  test("summary strip visible, no docked panel, node opens a sheet with a close control", async ({
    runMonitorPage,
    api,
    workerRepo,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");
    // Nothing in this run needs attention, so the strip has content only if the run has a project.
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-tablet"),
      inputs: { software_project_id: workerRepo.gitRepo.id },
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({ timeout: 15_000 });

    await expect(runMonitorPage.runSummary).toBeVisible();
    await expect(runMonitorPage.nodePanel).not.toBeAttached();

    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.nodeSheet).toBeVisible();
    await expect(runMonitorPage.detailPanel).toBeVisible();

    await runMonitorPage.page.getByTestId("bottom-sheet-close").click();
    await expect(runMonitorPage.nodeSheet).not.toBeVisible();
  });
});

test.describe("Run detail — phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("graph fills most of the viewport at a readable size, with no horizontal scroll", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-phone"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({ timeout: 15_000 });
    await runMonitorPage.waitForViewportReady();

    const containerBox = await runMonitorPage.dagContainer.boundingBox();
    expect(containerBox).not.toBeNull();
    expect(containerBox!.height).toBeGreaterThanOrEqual(0.5 * 844);

    const widths = await runMonitorPage.dagNodes.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().width),
    );
    expect(widths.some((w) => w >= 120)).toBe(true);

    const overflow = await runMonitorPage.page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);

    await expect(runMonitorPage.runTitle).toBeVisible();
  });

  test("tapping a node opens a sheet; Escape dismisses it", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-linear-pipeline");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-phone-sheet"),
    });

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.dagNodes.first()).toBeVisible({ timeout: 15_000 });

    await runMonitorPage.dagNodes.first().click();
    await expect(runMonitorPage.nodeSheet).toBeVisible();
    await expect(runMonitorPage.detailPanel).toBeVisible();

    await runMonitorPage.page.keyboard.press("Escape");
    await expect(runMonitorPage.nodeSheet).not.toBeVisible();
  });

  test("Run info sheet shows a story run's stacked, untruncated breadcrumb", async ({
    runMonitorPage,
    api,
    cloneableProject,
  }) => {
    test.setTimeout(300_000);
    // ~120-char titles: long enough that the stacked view would visibly wrap/truncate
    // if it weren't the full-title rendering it's supposed to be.
    const epicTitle = uniqueName(
      "E2E Responsive Phone Epic With A Long Title That Exercises The Stacked Breadcrumb Rendering In The Run Info Sheet",
    );
    const storyTitle = uniqueName(
      "E2E Responsive Phone Story With An Equally Long Title For The Same Stacked Breadcrumb Check Here",
    );

    const epic = await api.createEpic({
      title: epicTitle,
      description: "Testing phone run-info sheet",
      softwareProjectId: cloneableProject.id,
      priority: "low",
    });
    const story = await api.createStory(epic.id, {
      title: storyTitle,
      description: "desc",
    });
    await api.createTask(story.id, {
      title: "E2E responsive phone task",
      description: "desc",
    });

    const started = await api.startStoryRun(story.id);

    await runMonitorPage.goto(started.id);

    await runMonitorPage.runInfoOpenButton.click();
    await expect(runMonitorPage.runInfoSheet).toBeVisible();

    const breadcrumb = runMonitorPage.runInfoSheet.getByTestId("roadmap-breadcrumb");
    await expect(breadcrumb).toHaveAttribute("data-variant", "stacked");
    await expect(breadcrumb).toContainText(epicTitle);
    await expect(breadcrumb).toContainText(storyTitle);

    // No cleanup: same reasoning as run-lifecycle.spec.ts's breadcrumb fixtures —
    // the story run's Tasks have left "backlog", so the Epic can no longer be deleted.
  });

  test("approving a gate from the attention sheet keeps it open on the same node", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-human-gate");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-phone-gate"),
    });

    await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

    await runMonitorPage.goto(run.id);
    await expect(runMonitorPage.attentionButton).toBeVisible();
    await runMonitorPage.attentionButton.click();

    await expect(runMonitorPage.nodeSheet).toBeVisible();
    await expect(runMonitorPage.detailNodeLabel).toHaveAttribute("data-label", "review_gate");

    const urlBefore = runMonitorPage.page.url();
    const nodeParamBefore = new URL(urlBefore).searchParams.get("node");
    expect(nodeParamBefore).toBeTruthy();

    await runMonitorPage.approveGate("Approving from the phone attention sheet.");

    // The sheet stays open on the same node; its live update shows the gate completed.
    await expect(runMonitorPage.nodeSheet).toBeVisible();
    await expect(runMonitorPage.detailStatus).toContainText("completed", { timeout: 30_000 });
    const urlAfter = runMonitorPage.page.url();
    expect(new URL(urlAfter).searchParams.get("node")).toBe(nodeParamBefore);
  });

  test("cancelling from the actions menu cancels the run", async ({
    runMonitorPage,
    api,
  }) => {
    const template = await api.getTemplateByName("e2e-human-gate");
    const run = await api.startRun({
      graphTemplateId: template.id,
      name: uniqueName("e2e-responsive-phone-cancel"),
    });

    await api.waitForNodeStatus(run.id, "review_gate", ["awaiting_human"], 60_000);

    await runMonitorPage.goto(run.id);
    await runMonitorPage.cancelRun();
    await runMonitorPage.waitForStatus(/cancel/i);
  });

  test("a failed run keeps Retry in reach with no sideways scroll and no banner", async ({
    runMonitorPage,
    failedRun,
  }) => {
    await runMonitorPage.goto(failedRun.id);

    await expect(runMonitorPage.retryButton).toBeVisible();
    await expect(runMonitorPage.retryButton).toHaveText("Retry");
    await expect(runMonitorPage.attentionBanner).toHaveCount(0);
    await expect(runMonitorPage.attentionButton).toBeVisible();

    const overflow = await runMonitorPage.page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

function pageOf<T>(content: T[]) {
  return {
    content,
    totalElements: content.length,
    totalPages: 1,
    size: 20,
    number: 0,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

function mockedRun(overrides: Record<string, unknown>) {
  const now = new Date().toISOString();
  return {
    id: "00000000-0000-0000-0000-000000000000",
    graphTemplateId: "00000000-0000-0000-0000-0000000000aa",
    templateName: "e2e-linear-pipeline",
    name: null,
    status: "completed",
    startedAt: now,
    completedAt: now,
    createdAt: now,
    autopilotId: null,
    softwareProject: null,
    storySpecVersion: null,
    story: null,
    ...overrides,
  };
}

const LONG_STORY_TITLE =
  "Make the story run list read as the story it belongs to even when the title runs well past a phone";
const LONG_PROJECT = "p".repeat(80);

test.describe("Run list — phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("the run list keeps every row inside the viewport and truncates long titles", async ({ page, runListPage }) => {
    const runs = [
      mockedRun({
        id: "00000000-0000-0000-0000-000000000001",
        name: `Story run: ${LONG_STORY_TITLE}`,
        status: "awaiting_human",
        story: { id: "s1", title: LONG_STORY_TITLE, epicId: "e1", epicTitle: "Epic" },
      }),
      mockedRun({
        id: "00000000-0000-0000-0000-000000000002",
        name: "Run with an unbreakable project",
        status: "running",
        autopilotId: "00000000-0000-0000-0000-0000000000bb",
        softwareProject: { id: "sp1", type: "repo_group", name: LONG_PROJECT },
      }),
      mockedRun({ id: "00000000-0000-0000-0000-000000000003", name: "plain" }),
    ];
    await page.route("**/api/v1/runs?**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pageOf(runs)) }),
    );

    await runListPage.goto();
    await expect(page.getByTestId("run-row")).toHaveCount(3);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    const rights = await page.getByTestId("run-row").evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
    for (const right of rights) expect(right).toBeLessThanOrEqual(375);

    const storyTitle = page.locator('[data-run-id="00000000-0000-0000-0000-000000000001"] [data-testid="run-row-title"]');
    await expect(storyTitle).toHaveText(LONG_STORY_TITLE);
    const truncated = await storyTitle.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(truncated).toBe(true);
  });
});

test.describe("Run list — desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the run list scrolls inside itself and settles after its rise", async ({ page, runListPage }) => {
    const runs = Array.from({ length: 30 }, (_, i) =>
      mockedRun({
        id: `00000000-0000-0000-0000-${String(i + 1).padStart(12, "0")}`,
        name: `scroll run ${i + 1}`,
      }),
    );
    await page.route("**/api/v1/runs?**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pageOf(runs)) }),
    );

    await runListPage.goto();
    await expect(page.getByTestId("run-row")).toHaveCount(30);

    const region = await page.getByTestId("run-list-table").evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(region.scrollHeight).toBeGreaterThan(region.clientHeight);
    const doc = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(doc.scrollHeight).toBeLessThanOrEqual(doc.innerHeight + 1);

    const shell = page.locator("[data-slot=page-shell]");
    await expect.poll(() => shell.getAttribute("data-page-enter")).toBe("done");
    const names = await page.getByTestId("run-row").evaluateAll((els) => els.map((el) => getComputedStyle(el).animationName));
    expect(names).toHaveLength(30);
    expect(names.every((n) => n === "none")).toBe(true);
  });
});

test.describe("Approvals — phone", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("a gate card stays inside the viewport with its label in words and its buttons stacked", async ({
    page,
    approvalsPage,
  }) => {
    const gate = {
      nodeExecutionId: "00000000-0000-0000-0000-0000000000c1",
      runId: "00000000-0000-0000-0000-0000000000c2",
      runStatus: "awaiting_human",
      runName: "r".repeat(90),
      nodeLabel: "approve_plan",
      iteration: 2,
      timeoutSeconds: null,
      waitingSince: new Date().toISOString(),
      status: "awaiting_human",
      predecessorOutputs: [],
      requiredArtifacts: null,
      candidateBreakdown: null,
    };
    await page.route("**/api/v1/pending-gates?**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(pageOf([gate])) }),
    );

    await approvalsPage.goto();
    const card = approvalsPage.cardFor("approve_plan");
    await expect(card).toBeVisible();
    await expect(card.getByTestId("gate-card-title")).toHaveText("Approve Plan");

    const right = await card.evaluate((el) => el.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(375);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    const approve = await card.getByTestId("gate-card-approve-button").boundingBox();
    const reject = await card.getByTestId("gate-card-reject-button").boundingBox();
    expect(approve).not.toBeNull();
    expect(reject).not.toBeNull();
    expect(Math.abs(approve!.x - reject!.x)).toBeLessThanOrEqual(1);
  });
});
