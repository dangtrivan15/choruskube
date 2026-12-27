// Verifies that the Epic detail view does not cause horizontal scroll on a
// mobile viewport. Mirrors pull-request-links.spec.ts's page.route() pattern.
// Pinned to a hermetic mock so the test does not depend on seed data or login
// state.
//
// "Epic detail mobile layout" runs at 375 px only: tests 1 and 2 cover overflow
// there, and test 3 covers the reflow of the Repositories row. "Detail page long
// titles beside the page's actions" runs at 1440 px as well: a long unbreakable
// title must stay inside its header beside the actions, and the Task page's
// trail, fields and run rows must stay inside a phone. "Roadmap canvases on a
// phone" opens the roadmap graph and the timeline at 375 px: each must start at a
// readable zoom, the graph with its header and key inside the screen and the
// timeline with its first Epic's name.
import { test, expect } from "../fixtures";
import { uniqueName } from "../helpers/api-client";
import { timelineRoadmap } from "../helpers/timeline-fixture";
import { RoadmapTimelinePage } from "../pages/roadmap-timeline.page";

const FAKE_EPIC_ID = "00000000-0000-0000-0000-000000000001";

const LONG_TITLE =
  "feat(api-server): refactor-very-long-branch-name-with-no-spaces-and-an-unbreakable-token-to-verify-wrapping-at-narrow-viewport";
const LONG_PROJECT_NAME =
  "auto-epic-00000000-0000-0000-0000-000000000001-monorepo-backend-frontend";
const LONG_REPO_NAME =
  "an-extremely-long-repository-name-that-must-truncate-not-overflow-on-a-mobile-viewport";

const FAKE_EPIC = {
  id: FAKE_EPIC_ID,
  title: LONG_TITLE,
  description: "A short description.",
  motivation: null,
  progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
  stage: "backlog",
  priority: "medium",
  targetDate: null,
  milestone: null,
  readyItemCount: 0,
  softwareProject: {
    id: "sp-long",
    type: "repo_group",
    name: LONG_PROJECT_NAME,
  },
  repos: [
    { id: "r1", url: "https://example.invalid/repo1", name: LONG_REPO_NAME },
    { id: "r2", url: "https://example.invalid/repo2", name: "short-repo" },
  ],
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

test.describe("Epic detail mobile layout", () => {
  test.beforeEach(async ({ page }) => {
    await page.route(`**/api/v1/epics/${FAKE_EPIC_ID}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(FAKE_EPIC),
      });
    });
    await page.route(`**/api/v1/epics/${FAKE_EPIC_ID}/stories`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify([]),
      });
    });
    await page.setViewportSize({ width: 375, height: 800 });
  });

  test("no horizontal scroll on mobile viewport", async ({ page }) => {
    await page.goto(`/roadmap/epics/${FAKE_EPIC_ID}`);
    await expect(page.getByTestId("epic-detail-title")).toBeVisible();

    // Document-level overflow must be ≤ 1.
    const docOverflow = await page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(docOverflow).toBeLessThanOrEqual(1);
  });

  test("title wraps and chip stays within viewport at 375 px", async ({
    page,
  }) => {
    await page.goto(`/roadmap/epics/${FAKE_EPIC_ID}`);
    await expect(page.getByTestId("epic-detail-title")).toBeVisible();

    // Title must wrap to at least 2 lines for the long unbreakable token.
    const titleBox = await page
      .getByTestId("epic-detail-title")
      .evaluate((el) => {
        const r = el.getBoundingClientRect();
        const lh = parseFloat(getComputedStyle(el).lineHeight) || 24;
        return { width: r.width, height: r.height, lineHeight: lh };
      });
    expect(titleBox.width).toBeLessThanOrEqual(375);
    expect(titleBox.height).toBeGreaterThan(titleBox.lineHeight * 1.5);

    // Chip width is asserted on the chip itself (inner span, new test-id),
    // NOT on the wrapper div — the wrapper's width is bounded by the
    // header column anyway, so an assertion against it would pass
    // trivially regardless of internal overflow.
    const chipWidth = await page
      .getByTestId("epic-software-project-chip")
      .evaluate((el) => el.getBoundingClientRect().width);
    expect(chipWidth).toBeLessThanOrEqual(375);
  });

  test("chip and pills reflow onto multiple rows at 375 px", async ({
    page,
  }) => {
    await page.goto(`/roadmap/epics/${FAKE_EPIC_ID}`);
    await expect(page.getByTestId("epic-detail-title")).toBeVisible();

    const chip = page.getByTestId("epic-software-project-chip");
    const pills = page.getByTestId("epic-repo-pill");
    await expect(chip).toBeVisible();
    await expect(pills).toHaveCount(2);

    // The chip is the Project field and the pills the Repositories field, so
    // only the pills share a row, and their tops differ only once that row
    // wraps. The long first pill fills the row at 375 px, so the second must
    // move under it rather than overflow or overlap.
    const pillTops = await pills.evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect().top),
    );
    expect(new Set(pillTops).size).toBeGreaterThan(1);
  });
});

const DETAIL_EPIC_ID = "00000000-0000-0000-0000-0000000000e1";
const DETAIL_STORY_ID = "00000000-0000-0000-0000-0000000000e2";
const DETAIL_TASK_ID = "00000000-0000-0000-0000-0000000000e3";

/** `n` characters of `word` repeated with spaces, so a title can wrap but not fit. */
function longWords(word: string, n: number): string {
  return `${word} `.repeat(Math.ceil(n / (word.length + 1))).slice(0, n).trim();
}

test.describe("Detail page long titles beside the page's actions", () => {
  test("a long unbreakable title beside the page's actions stays inside its header at 1440", async ({
    page,
  }) => {
    await page.route(`**/api/v1/epics/${FAKE_EPIC_ID}`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(FAKE_EPIC) }),
    );
    await page.route(`**/api/v1/epics/${FAKE_EPIC_ID}/stories`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) }),
    );
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(`/roadmap/epics/${FAKE_EPIC_ID}`);
    await expect(page.getByTestId("epic-detail-title")).toBeVisible();
    await expect(page.getByTestId("epic-actions-menu-trigger")).toBeVisible();

    const { titleRight, rowRight, docOverflow } = await page.evaluate(() => {
      const title = document.querySelector('[data-testid="epic-detail-title"]')!;
      const row = document.querySelector("[data-slot=page-header-row]")!;
      return {
        titleRight: title.getBoundingClientRect().right,
        rowRight: row.getBoundingClientRect().right,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    expect(titleRight).toBeLessThanOrEqual(rowRight + 1);
    expect(docOverflow).toBeLessThanOrEqual(1);
  });

  test("the Task page keeps its trail, fields and run rows inside a phone", async ({ page }) => {
    const now = new Date().toISOString();
    const project = { id: "sp-long-detail", type: "git_repo", name: "p".repeat(80) };
    const epic = { ...FAKE_EPIC, id: DETAIL_EPIC_ID, title: longWords("Epic", 90), softwareProject: project, repos: [] };
    const story = {
      id: DETAIL_STORY_ID,
      epicId: DETAIL_EPIC_ID,
      title: longWords("Story", 90),
      description: "d",
      stage: "in_progress",
      priority: "medium",
      targetDate: null,
      readiness: null,
      readyTaskCount: 0,
      progress: { totalTasks: 1, doneTasks: 0, startedTasks: 1 },
      createdAt: now,
      updatedAt: now,
      specVersion: null,
      specUnderRevision: false,
      openDesignRunId: null,
      latestRun: null,
    };
    const task = {
      id: DETAIL_TASK_ID,
      storyId: DETAIL_STORY_ID,
      title: "t".repeat(120),
      description: "A description.",
      status: "in_progress",
      softwareProject: project,
      repos: [],
      latestRunId: "00000000-0000-0000-0000-000000000f00",
      latestRunStatus: "completed",
      readiness: null,
      recentRuns: [],
      totalRunCount: 25,
      createdAt: now,
      updatedAt: now,
      priority: "medium",
      storyRun: null,
    };
    const runs = Array.from({ length: 20 }, (_, i) => ({
      id: `00000000-0000-0000-0000-000000000f${String(i).padStart(2, "0")}`,
      graphTemplateId: "00000000-0000-0000-0000-0000000000a1",
      templateName: "Task Delivery",
      name: longWords(`Run${i}`, 90),
      status: i % 2 ? "completed" : "failed",
      startedAt: now,
      completedAt: now,
      createdAt: now,
      autopilotId: null,
      softwareProject: project,
      storySpecVersion: null,
    }));
    const json = (body: unknown) => ({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
    await page.route(`**/api/v1/epics/${DETAIL_EPIC_ID}`, (route) => route.fulfill(json(epic)));
    await page.route(`**/api/v1/stories/${DETAIL_STORY_ID}`, (route) => route.fulfill(json(story)));
    await page.route(`**/api/v1/tasks/${DETAIL_TASK_ID}`, (route) => route.fulfill(json(task)));
    await page.route(`**/api/v1/tasks/${DETAIL_TASK_ID}/runs**`, (route) =>
      route.fulfill(
        json({ content: runs, totalElements: 25, totalPages: 2, size: 20, number: 0, first: true, last: false, empty: false }),
      ),
    );
    await page.setViewportSize({ width: 375, height: 812 });

    await page.goto(`/tasks/${DETAIL_TASK_ID}`);
    await expect(page.getByTestId("task-detail-title")).toBeVisible();
    await expect(page.getByTestId("roadmap-breadcrumb-story")).toBeVisible();
    await expect(page.getByTestId("task-run-history-item")).toHaveCount(20);
    await expect(page.getByText("Page 1 of 2")).toBeVisible();

    const m = await page.evaluate(() => {
      const right = (el: Element) => el.getBoundingClientRect().right;
      const main = document.querySelector("main")!;
      const trail = document.querySelector('[data-testid="roadmap-breadcrumb"]')!;
      const titles = [...document.querySelectorAll('[data-testid="task-run-history-title"]')];
      return {
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        // The sheet scrolls on its own, so an overflow inside it never reaches the document.
        mainOverflow: main.scrollWidth - main.clientWidth,
        itemRights: [...document.querySelectorAll('[data-testid="task-run-history-item"]')].map(right),
        clippedTitles: titles.filter((t) => t.scrollWidth > t.clientWidth).length,
        trailRight: right(trail),
        crumbOverhang: Math.max(...[...trail.querySelectorAll("ol > li")].map((li) => right(li) - right(trail))),
      };
    });
    expect(m.docOverflow).toBeLessThanOrEqual(1);
    expect(m.mainOverflow).toBeLessThanOrEqual(1);
    for (const r of m.itemRights) expect(r).toBeLessThanOrEqual(375);
    expect(m.clippedTitles).toBeGreaterThan(0);
    expect(m.trailRight).toBeLessThanOrEqual(375);
    expect(m.crumbOverhang).toBeLessThanOrEqual(0.5);
  });
});

// The Roadmap Board header used to render seven undifferentiated controls in one non-wrapping
// row, so it overflowed a phone viewport by construction and took the whole document into
// horizontal scroll with it. This is the cheapest proof the redesign fixed something real:
// one ticket-type dropdown, one view button per view that exists, one Graph action, one filter —
// in a header that wraps. Pinned to a hermetic mock so it does not depend on seed data.
const BOARD_EPICS = [
  {
    id: "00000000-0000-0000-0000-0000000000b1",
    title: "an-epic-with-a-deliberately-long-unbreakable-title-token-for-the-narrow-viewport",
    description: "desc",
    motivation: null,
    stage: "backlog",
    priority: "high",
    targetDate: null,
    progress: { totalTasks: 3, doneTasks: 1, startedTasks: 1 },
    softwareProject: { id: "sp-b1", type: "git_repo", name: "backend-api" },
    repos: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    readyItemCount: 1,
    milestone: null,
  },
  {
    id: "00000000-0000-0000-0000-0000000000b2",
    title: "Second board epic",
    description: "desc",
    motivation: null,
    stage: "in_progress",
    priority: "low",
    targetDate: null,
    progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 },
    softwareProject: { id: "sp-b2", type: "git_repo", name: "web-ui" },
    repos: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    readyItemCount: 0,
    milestone: null,
  },
];

test.describe("Roadmap Board mobile layout", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/api/v1/epics?**", async (route) => {
      // The board asks for one lane per column, so each fixture Epic is served to its own column only.
      const lane = new URL(route.request().url()).searchParams.get("lane");
      const content = BOARD_EPICS.filter((epic) => epic.stage === lane);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          content,
          totalElements: content.length,
          totalPages: 1,
          size: 50,
          number: 0,
          first: true,
          last: true,
          empty: content.length === 0,
        }),
      });
    });
    await page.setViewportSize({ width: 375, height: 800 });
  });

  test("the header does not push the document into horizontal scroll at 375 px", async ({ page }) => {
    await page.goto("/roadmap/board");
    await expect(page.getByTestId("roadmap-board-heading")).toBeVisible();
    await expect(page.getByTestId("roadmap-view-controls")).toBeVisible();

    const docOverflow = await page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(docOverflow).toBeLessThanOrEqual(1);
  });

  test("every header control stays inside the viewport, wrapping onto more rows as needed", async ({
    page,
  }) => {
    await page.goto("/roadmap/board");
    await expect(page.getByTestId("roadmap-view-controls")).toBeVisible();

    // Right edges, not widths: a control can be narrow and still overhang if the row it sits on
    // never wrapped. Measured on the controls themselves rather than their wrapper, whose width
    // is bounded by the header column anyway and would pass trivially.
    const rights = await page
      .locator(
        '[data-testid="roadmap-level-select"], [data-testid="roadmap-view-list"], [data-testid="roadmap-view-board"], [data-testid="roadmap-view-timeline"], [data-testid="roadmap-graph-action"], [data-testid="ready-to-start-toggle"]',
      )
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));

    expect(rights.length).toBeGreaterThan(0);
    for (const right of rights) {
      expect(right).toBeLessThanOrEqual(375);
    }
  });

  test("a wrapped card meta line starts without a dot, and its padding covers a focus ring", async ({
    page,
  }) => {
    await page.goto("/roadmap/board");
    await expect(page.getByTestId("roadmap-board")).toBeVisible();
    await expect(page.getByTestId("epic-board-card").first()).toBeVisible();

    const result = await page.evaluate(() => {
      let lineStarts = 0;
      let dotsOutside = 0;
      let clipped = true;
      for (const list of document.querySelectorAll("[data-slot=meta-line]")) {
        const listBox = list.getBoundingClientRect();
        if (!getComputedStyle(list).clipPath.includes("inset(")) clipped = false;
        const items = [...list.children];
        items.forEach((li, i) => {
          if (i === 0) return;
          const prev = items[i - 1].getBoundingClientRect();
          if (li.getBoundingClientRect().top < prev.bottom - 1) return;
          lineStarts++;
          const dot = li.querySelector("[data-slot=meta-line-dot]");
          if (dot && dot.getBoundingClientRect().right > listBox.left + 0.5) dotsOutside++;
        });
      }
      return { lineStarts, dotsOutside, clipped };
    });
    expect(result.lineStarts, "a wrapped meta line").toBeGreaterThan(0);
    expect(result.dotsOutside).toBe(0);
    expect(result.clipped).toBe(true);

    let onCard = false;
    for (let presses = 0; presses < 30 && !onCard; presses++) {
      await page.keyboard.press("Tab");
      onCard = await page.evaluate(
        () => document.activeElement?.getAttribute("data-testid") === "epic-board-card",
      );
    }
    expect(onCard, "Tab reaches an Epic card within 30 presses").toBe(true);
    const reach = await page.evaluate(() => {
      const style = getComputedStyle(document.activeElement as Element);
      const list = document.querySelector("[data-slot=meta-line]") as Element;
      return {
        ring: parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset),
        padding: parseFloat(getComputedStyle(list).paddingLeft),
      };
    });
    expect(reach.ring).toBeLessThanOrEqual(reach.padding);
  });

  test("columns keep 15rem and the board scrolls sideways inside itself", async ({
    roadmapBoardPage,
    page,
  }) => {
    await roadmapBoardPage.goto();
    for (const lane of ["backlog", "in_progress", "done", "rolled_out"] as const) {
      const box = await roadmapBoardPage.column(lane).boundingBox();
      expect(box, `${lane} column`).not.toBeNull();
      expect(box!.width, `${lane} column width`).toBeGreaterThanOrEqual(240);
    }

    const scroll = await roadmapBoardPage.board.evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(scroll.scrollWidth).toBeGreaterThan(scroll.clientWidth + 1);

    const docOverflow = await page.evaluate(() => {
      const el = document.documentElement;
      return el.scrollWidth - el.clientWidth;
    });
    expect(docOverflow).toBeLessThanOrEqual(1);
  });
});

// Real data, not the mock above: the title is created through the API.
test.describe("Roadmap Board long titles at 375 px", () => {
  test("a card with a long Epic title stays inside its column", async ({
    roadmapBoardPage,
    api,
    workerRepo,
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    const title = uniqueName("E2E Board Long Title Epic that keeps going well past one line of a card");
    const epic = await api.createEpic({
      title,
      description: "Epic for the long-title check",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    try {
      await roadmapBoardPage.goto();
      const card = roadmapBoardPage.cardByTitle(title);
      await expect(card).toBeVisible();
      const cardBox = await card.boundingBox();
      const columnBox = await roadmapBoardPage.column("backlog").boundingBox();
      expect(cardBox).not.toBeNull();
      expect(columnBox).not.toBeNull();
      expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(columnBox!.x + columnBox!.width + 1);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });
});

const LONG_TASK_PROJECT = "t".repeat(80);

test.describe("Task list long names at 375 px", () => {
  test("a long project name stays inside its row", async ({ page }) => {
    const now = new Date().toISOString();
    const task = {
      id: "00000000-0000-0000-0000-0000000000d1",
      storyId: "00000000-0000-0000-0000-0000000000d2",
      title: "A task whose project name is one unbreakable token",
      description: "d",
      status: "backlog",
      softwareProject: { id: "sp-long-task", type: "repo_group", name: LONG_TASK_PROJECT },
      repos: [],
      latestRunId: null,
      latestRunStatus: null,
      readiness: null,
      recentRuns: [],
      totalRunCount: 0,
      createdAt: now,
      updatedAt: now,
      priority: "medium",
      storyRun: null,
    };
    await page.route("**/api/v1/tasks?**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          content: [task],
          totalElements: 1,
          totalPages: 1,
          size: 20,
          number: 0,
          first: true,
          last: true,
          empty: false,
        }),
      });
    });
    await page.setViewportSize({ width: 375, height: 800 });

    await page.goto("/roadmap/tasks");
    const row = page.getByTestId("task-item");
    await expect(row).toHaveCount(1);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    const factRight = await row.getByTestId("task-item-project").evaluate((el) => el.getBoundingClientRect().right);
    const rowRight = await row.evaluate((el) => el.getBoundingClientRect().right);
    expect(factRight).toBeLessThanOrEqual(rowRight);
  });
});

const CANVAS_EPIC_ID = "00000000-0000-0000-0000-0000000000c1";

function canvasId(kind: number, n: number): string {
  return `00000000-0000-0000-00${String(kind).padStart(2, "0")}-${String(n).padStart(12, "0")}`;
}

// Twenty Tasks over three Stories, one blocked. At most eight per Story, so none starts collapsed
// and the tree stays too wide to fit a phone at a readable zoom.
function canvasGraph() {
  const now = new Date().toISOString();
  const project = { id: "sp-canvas", type: "git_repo", name: "backend-api" };
  const storyIds = [canvasId(1, 1), canvasId(1, 2), canvasId(1, 3)];
  const stories = storyIds.map((id, i) => ({
    id,
    epicId: CANVAS_EPIC_ID,
    title: `Canvas Story ${i + 1}`,
    description: "d",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: i === 1 ? "BLOCKED" : "READY",
    readyTaskCount: 0,
    progress: { totalTasks: i === 2 ? 6 : 7, doneTasks: 0, startedTasks: 0 },
    createdAt: now,
    updatedAt: now,
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    latestRun: null,
  }));
  const tasks = Array.from({ length: 20 }, (_, n) => {
    const story = n < 7 ? 0 : n < 14 ? 1 : 2;
    return {
      id: canvasId(2, n + 1),
      storyId: storyIds[story],
      title: `Canvas Task ${n + 1}`,
      description: "d",
      status: "backlog",
      softwareProject: project,
      repos: [],
      latestRunId: null,
      latestRunStatus: null,
      readiness: story === 1 ? "BLOCKED" : "READY",
      recentRuns: [],
      totalRunCount: 0,
      createdAt: now,
      updatedAt: now,
      priority: "medium",
      storyRun: null,
    };
  });
  return {
    epic: {
      ...FAKE_EPIC,
      id: CANVAS_EPIC_ID,
      softwareProject: project,
      repos: [],
      progress: { totalTasks: 20, doneTasks: 0, startedTasks: 0 },
    },
    stories,
    tasks,
    dependencies: [
      {
        id: canvasId(3, 1),
        blockingItemType: "story",
        blockingItemId: storyIds[0],
        blockedItemType: "story",
        blockedItemId: storyIds[1],
        createdAt: now,
      },
    ],
    externalBlockers: [],
  };
}

test.describe("Roadmap canvases on a phone", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
  });

  test("the graph opens readable at a phone's width", async ({ roadmapGraphPage, page }) => {
    await page.route(`**/api/v1/epics/${CANVAS_EPIC_ID}/graph`, (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(canvasGraph()) }),
    );

    await roadmapGraphPage.goto(CANVAS_EPIC_ID);

    const m = await page.evaluate(() => {
      const right = (el: Element) => el.getBoundingClientRect().right;
      const viewport = document.querySelector(".react-flow__viewport")!;
      const main = document.querySelector("main")!;
      return {
        scale: new DOMMatrix(getComputedStyle(viewport).transform).a,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        mainOverflow: main.scrollWidth - main.clientWidth,
        headingRight: right(document.querySelector('[data-testid="roadmap-graph-heading"]')!),
        controlRights: [
          ...document.querySelectorAll(
            '[data-testid="roadmap-level-select"], [data-testid="roadmap-view-list"], [data-testid="roadmap-view-board"], [data-testid="roadmap-view-timeline"], [data-testid="roadmap-graph-action"]',
          ),
        ].map(right),
        crumbRight: right(document.querySelector('[data-testid="roadmap-breadcrumb-epic"]')!),
        // Each key row, not the key itself, whose width the page column bounds anyway.
        legendRights: [...document.querySelectorAll('[data-testid="roadmap-graph-legend"] > *')].map(right),
      };
    });
    expect(m.scale).toBeGreaterThanOrEqual(0.85);
    expect(m.scale).toBeLessThanOrEqual(0.95);
    expect(m.docOverflow).toBeLessThanOrEqual(1);
    expect(m.mainOverflow).toBeLessThanOrEqual(1);
    // (guard: the title row never widens the page) the h1 is a full-width block, so this fails only
    // when the page column itself passes the screen's edge.
    expect(m.headingRight).toBeLessThanOrEqual(375);
    expect(m.controlRights).toHaveLength(5);
    for (const r of m.controlRights) expect(r).toBeLessThanOrEqual(375);
    expect(m.crumbRight).toBeLessThanOrEqual(375);
    expect(m.legendRights).toHaveLength(4);
    for (const r of m.legendRights) expect(r).toBeLessThanOrEqual(375);
  });

  test("the timeline opens readable at a phone's width", async ({ page }) => {
    await page.route("**/api/v1/roadmap/timeline", (route) => route.fulfill({ json: timelineRoadmap(4, 10).roadmap }));

    await new RoadmapTimelinePage(page).goto();

    const m = await page.evaluate(() => {
      const viewport = document.querySelector(".react-flow__viewport")!;
      const lane = document.querySelector('[data-testid="roadmap-timeline-epic-lane"]')!.getBoundingClientRect();
      const main = document.querySelector("main")!;
      return {
        scale: new DOMMatrix(getComputedStyle(viewport).transform).a,
        laneLeft: lane.left,
        laneRight: lane.right,
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        mainOverflow: main.scrollWidth - main.clientWidth,
      };
    });
    expect(m.scale).toBeGreaterThanOrEqual(0.85);
    expect(m.scale).toBeLessThanOrEqual(0.95);
    expect(m.laneLeft).toBeGreaterThanOrEqual(0);
    expect(m.laneRight).toBeLessThanOrEqual(375);
    expect(m.docOverflow).toBeLessThanOrEqual(1);
    expect(m.mainOverflow).toBeLessThanOrEqual(1);
  });
});
