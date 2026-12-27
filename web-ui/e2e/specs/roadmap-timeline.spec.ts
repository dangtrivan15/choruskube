import { test, expect } from "../fixtures";
import { RoadmapTimelinePage } from "../pages/roadmap-timeline.page";
import { uniqueName } from "../helpers/api-client";
import { timelineRoadmap } from "../helpers/timeline-fixture";

test.describe("Roadmap Timeline View", () => {
  test("reachable from the Roadmap list's nav link and shows a lane per Epic and a marker per Story", async ({
    roadmapPage,
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Epic"),
      description: "Epic for timeline view e2e",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("Timeline Story"),
      description: "desc",
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      // Reachable from the Epic list's Timeline view button, not just by direct URL — mirrors
      // roadmap-graph.spec.ts's "reachable from the Epic list" assertion for the Graph view.
      await roadmapPage.goto();
      await roadmapPage.timelineViewLink.click();
      await expect(page).toHaveURL("/roadmap/timeline");
      await expect(timelinePage.heading).toBeVisible();

      await expect(timelinePage.laneByLabel(epic.title)).toBeVisible();
      await expect(timelinePage.markerByLabel(story.title)).toBeVisible();
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("reflects a Story created out-of-band without a manual refresh", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Live Update Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      await timelinePage.goto();
      await expect(timelinePage.laneByLabel(epic.title)).toBeVisible();

      // Simulate a second session creating a Story directly via the API — mirrors
      // roadmap-graph.spec.ts's "reflects a dependency created out-of-band without a manual
      // refresh" pattern (drive state via API, assert the already-open page updates via STOMP).
      const story = await api.createStory(epic.id, {
        title: uniqueName("Live Timeline Story"),
        description: "desc",
      });

      await expect(timelinePage.markerByLabel(story.title)).toBeVisible({ timeout: 15_000 });
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("a Story blocked by an unfinished dependency shows the blocked badge", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Blocked Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const blocking = await api.createStory(epic.id, {
      title: uniqueName("Timeline Blocking Story"),
      description: "desc",
    });
    const blocked = await api.createStory(epic.id, {
      title: uniqueName("Timeline Blocked Story"),
      description: "desc",
    });
    await api.createDependency({
      blockingItemType: "story",
      blockingItemId: blocking.id,
      blockedItemType: "story",
      blockedItemId: blocked.id,
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      await timelinePage.goto();

      const blockedMarker = timelinePage.markerByLabel(blocked.title);
      await expect(blockedMarker).toBeVisible();
      await expect(blockedMarker.getByTestId("roadmap-timeline-story-blocked-badge")).toBeVisible();
      expect(await timelinePage.riskFor(blocked.title)).toBe("blocked");

      const blockingMarker = timelinePage.markerByLabel(blocking.title);
      await expect(blockingMarker.getByTestId("roadmap-timeline-story-blocked-badge")).toHaveCount(0);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("an on-track Epic with no blocked or stalled work shows no risk badge", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Clean Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, {
      title: uniqueName("Timeline Clean Story"),
      description: "desc",
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      await timelinePage.goto();

      await expect(timelinePage.laneByLabel(epic.title)).toBeVisible();
      expect(await timelinePage.riskFor(epic.title)).toBe("none");
      expect(await timelinePage.riskFor(story.title)).toBe("none");
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("adding a dependency out-of-band flips a Story to blocked live, no reload", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Live Blocked Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const blocking = await api.createStory(epic.id, {
      title: uniqueName("Live Blocking Story"),
      description: "desc",
    });
    const blocked = await api.createStory(epic.id, {
      title: uniqueName("Live Blocked Story"),
      description: "desc",
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      await timelinePage.goto();
      await expect(timelinePage.markerByLabel(blocked.title)).toBeVisible();
      expect(await timelinePage.riskFor(blocked.title)).toBe("none");

      // Simulate a second session creating the dependency directly via the API — mirrors this
      // file's own "reflects a Story created out-of-band without a manual refresh" pattern (drive
      // state via API, assert the already-open page updates via STOMP without a reload).
      await api.createDependency({
        blockingItemType: "story",
        blockingItemId: blocking.id,
        blockedItemType: "story",
        blockedItemId: blocked.id,
      });

      await expect(
        timelinePage.markerByLabel(blocked.title).getByTestId("roadmap-timeline-story-blocked-badge"),
      ).toBeVisible({ timeout: 15_000 });
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test.describe("item detail on hover/click", () => {
    test("hovering a Story marker shows a preview with its status and parent Epic, no click needed", async ({
      api,
      workerRepo,
      page,
    }) => {
      const epic = await api.createEpic({
        title: uniqueName("E2E Timeline Detail Epic"),
        description: "desc",
        softwareProjectId: workerRepo.gitRepo.id,
      });
      const story = await api.createStory(epic.id, {
        title: uniqueName("Timeline Detail Story"),
        description: "desc",
      });

      const timelinePage = new RoadmapTimelinePage(page);

      try {
        await timelinePage.gotoPinned();
        const marker = timelinePage.markerByLabel(story.title);
        await expect(marker).toBeVisible();

        await timelinePage.hoverToRevealPreview(marker, [story.title, epic.title]);

        // The hover preview never opens the pinned panel — it's a client-only glance.
        await expect(timelinePage.detailPanel).toHaveCount(0);
      } finally {
        await api.deleteEpic(epic.id);
      }
    });

    test("clicking a blocked Story opens the pinned detail panel and lists its blocker", async ({
      api,
      workerRepo,
      page,
    }) => {
      const epic = await api.createEpic({
        title: uniqueName("E2E Timeline Detail Blocked Epic"),
        description: "desc",
        softwareProjectId: workerRepo.gitRepo.id,
      });
      const blocking = await api.createStory(epic.id, {
        title: uniqueName("Timeline Detail Blocking Story"),
        description: "desc",
      });
      const blocked = await api.createStory(epic.id, {
        title: uniqueName("Timeline Detail Blocked Story"),
        description: "desc",
      });
      await api.createDependency({
        blockingItemType: "story",
        blockingItemId: blocking.id,
        blockedItemType: "story",
        blockedItemId: blocked.id,
      });

      const timelinePage = new RoadmapTimelinePage(page);

      try {
        await timelinePage.gotoPinned();
        await timelinePage.reveal(timelinePage.markerByLabel(blocked.title));
        await timelinePage.markerByLabel(blocked.title).click();

        await expect(timelinePage.detailPanel).toBeVisible();
        await expect(timelinePage.detailTitle).toHaveText(blocked.title);
        await expect(timelinePage.detailParent).toContainText(epic.title);
        await expect(timelinePage.blockingChain).toBeVisible();
        await expect(timelinePage.blockingChain).toContainText(blocking.title);

        await timelinePage.detailClose.click();
        await expect(timelinePage.detailPanel).toHaveCount(0);
      } finally {
        await api.deleteEpic(epic.id);
      }
    });

    test("clicking a ready Story opens the panel with no blocker section", async ({ api, workerRepo, page }) => {
      const epic = await api.createEpic({
        title: uniqueName("E2E Timeline Detail Ready Epic"),
        description: "desc",
        softwareProjectId: workerRepo.gitRepo.id,
      });
      const story = await api.createStory(epic.id, {
        title: uniqueName("Timeline Detail Ready Story"),
        description: "desc",
      });

      const timelinePage = new RoadmapTimelinePage(page);

      try {
        await timelinePage.gotoPinned();
        await timelinePage.reveal(timelinePage.markerByLabel(story.title));
        await timelinePage.markerByLabel(story.title).click();

        await expect(timelinePage.detailPanel).toBeVisible();
        await expect(timelinePage.detailTitle).toHaveText(story.title);
        await expect(timelinePage.blockingChain).toHaveCount(0);
      } finally {
        await api.deleteEpic(epic.id);
      }
    });

    test("a deep link carrying a focused Story id opens the panel on load", async ({ api, workerRepo, page }) => {
      const epic = await api.createEpic({
        title: uniqueName("E2E Timeline Detail Deep Link Epic"),
        description: "desc",
        softwareProjectId: workerRepo.gitRepo.id,
      });
      const story = await api.createStory(epic.id, {
        title: uniqueName("Timeline Detail Deep Link Story"),
        description: "desc",
      });

      const timelinePage = new RoadmapTimelinePage(page);

      try {
        await page.goto(`/roadmap/timeline?epic=${epic.id}&story=${story.id}`);
        await expect(timelinePage.heading).toBeVisible({ timeout: 15_000 });

        await expect(timelinePage.detailPanel).toBeVisible();
        await expect(timelinePage.detailTitle).toHaveText(story.title);
      } finally {
        await api.deleteEpic(epic.id);
      }
    });
  });

  test("the timeline opens readable on its newest Stories", async ({ page }) => {
    const { roadmap, newestStoryTitle } = timelineRoadmap(12, 36);
    await page.route("**/api/v1/roadmap/timeline", (route) => route.fulfill({ json: roadmap }));
    const timelinePage = new RoadmapTimelinePage(page);

    await timelinePage.goto();
    await expect(timelinePage.axisCaption).toHaveText("Created");

    // The fixture's last Epic holds Stories 34 to 36, which sit about 68px apart, so they stack in three rows.
    const newestLaneTitles = [34, 35, 36].map((n) => `Timeline Story ${n}`);
    expect(newestLaneTitles).toContain(newestStoryTitle);

    const m = await page.evaluate(({ title, laneTitles }) => {
      const box = (el: Element | null) => el!.getBoundingClientRect();
      const pane = box(document.querySelector('[data-testid="roadmap-timeline-container"]'));
      const viewport = document.querySelector(".react-flow__viewport")!;
      const newest = box(document.querySelector(`[data-testid="roadmap-timeline-story-node"][data-label="${title}"]`));
      return {
        pane: { left: pane.left, right: pane.right, top: pane.top, bottom: pane.bottom },
        scale: new DOMMatrix(getComputedStyle(viewport).transform).a,
        newest: { left: newest.left, right: newest.right, top: newest.top, bottom: newest.bottom },
        panelLeft: box(document.querySelector('[data-testid="roadmap-timeline-panel"]')).left,
        laneLefts: [...document.querySelectorAll('[data-testid="roadmap-timeline-epic-lane"]')]
          .map((el) => el.getBoundingClientRect())
          .filter((r) => r.bottom > pane.top && r.top < pane.bottom)
          .map((r) => r.left),
        caption: box(document.querySelector('[data-testid="roadmap-timeline-axis-caption"]')),
        axisBandBottom: box(document.querySelector('[data-testid="roadmap-timeline-axis-band"]')).bottom,
        controlsTop: box(document.querySelector(".react-flow__controls")).top,
        newestLaneRows: laneTitles.map((label) => {
          const r = box(document.querySelector(`[data-testid="roadmap-timeline-story-node"][data-label="${label}"]`));
          return { top: r.top, bottom: r.bottom };
        }),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    }, { title: newestStoryTitle, laneTitles: newestLaneTitles });
    expect(m.scale).toBeCloseTo(1, 3);
    expect(m.newest.left).toBeGreaterThanOrEqual(m.pane.left);
    expect(m.newest.top).toBeGreaterThanOrEqual(m.pane.top);
    expect(m.newest.bottom).toBeLessThanOrEqual(m.pane.bottom);
    expect(m.newest.right).toBeLessThanOrEqual(m.panelLeft);
    expect(m.panelLeft).toBeLessThan(m.pane.right);
    // Three Stories a lane stack into rows, so a lane is about 174px tall and fewer lanes fit the pane.
    expect(m.laneLefts.length).toBeGreaterThanOrEqual(2);
    for (const row of m.newestLaneRows) {
      expect(row.top).toBeGreaterThanOrEqual(m.axisBandBottom);
      expect(row.bottom).toBeLessThanOrEqual(m.controlsTop);
    }
    for (const left of m.laneLefts) expect(Math.abs(left - m.pane.left)).toBeLessThanOrEqual(1);
    expect(m.caption.top).toBeGreaterThanOrEqual(m.pane.top);
    expect(m.caption.bottom).toBeLessThanOrEqual(m.pane.top + 48);
    expect(m.docOverflow).toBeLessThanOrEqual(1);
  });

  test("the timeline dates its Stories and an Epic's panel names its Milestone", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Milestone Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    let milestoneId: string | undefined;

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      const milestone = await api.createMilestone({
        name: uniqueName("E2E Timeline Milestone"),
        softwareProjectId: workerRepo.gitRepo.id,
      });
      milestoneId = milestone.id;
      await api.assignEpicToMilestone(epic.id, milestone.id);
      const story = await api.createStory(epic.id, { title: uniqueName("Timeline Dated Story"), description: "desc" });

      await timelinePage.gotoPinned();
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(timelinePage.heading).toHaveText("Roadmap");
      await expect(timelinePage.axisCaption).toHaveText("Created");
      await expect(timelinePage.axisTicks.first()).toBeVisible();
      await expect(timelinePage.axisTicks.first()).toHaveText(
        /^(?:\d{4}|[A-Z][a-z]{2}(?: \d{1,2}(?:, \d{4})?| \d{4})?)$/,
      );

      const lane = timelinePage.laneByLabel(epic.title);
      await timelinePage.reveal(lane);
      await lane.click();
      await expect(timelinePage.detailTitle).toHaveText(epic.title);
      await expect(timelinePage.detailMilestone).toHaveText(milestone.name);
      await expect(timelinePage.detailPriority).toHaveText(/Medium/);
      await expect(timelinePage.detailOpenLink).toHaveAttribute("href", `/roadmap/epics/${epic.id}`);

      const marker = timelinePage.markerByLabel(story.title);
      await timelinePage.reveal(marker);
      await marker.click();
      await expect(timelinePage.detailTitle).toHaveText(story.title);
      await expect(timelinePage.detailPanel.locator("time")).toHaveCount(1);
      await expect(timelinePage.detailParent.getByTestId("roadmap-breadcrumb-epic")).toHaveAttribute(
        "href",
        `/roadmap/epics/${epic.id}`,
      );
      await expect(timelinePage.detailOpenLink).toHaveAttribute(
        "href",
        `/roadmap/epics/${epic.id}/stories/${story.id}`,
      );
    } finally {
      await api.deleteEpic(epic.id);
      if (milestoneId) await api.deleteMilestone(milestoneId).catch(() => {});
    }
  });

  test("the panel opens on what is blocked across the roadmap, and hides behind its pill", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Attention Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const blocker = await api.createStory(epic.id, {
      title: uniqueName("Timeline Attention Blocker"),
      description: "desc",
    });
    const blocked = await api.createStory(epic.id, {
      title: uniqueName("Timeline Attention Blocked"),
      description: "desc",
    });
    await api.createDependency({
      blockingItemType: "story",
      blockingItemId: blocker.id,
      blockedItemType: "story",
      blockedItemId: blocked.id,
    });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      // The roadmap-wide list shows the newest ten blocked Stories. Pinned, only Stories another worker
      // blocks before the first fetch can push this one out; the Epic's own list below can't be crowded.
      await timelinePage.gotoPinned();
      await expect(timelinePage.panel).toBeVisible();
      await expect(timelinePage.panelEmpty).toBeVisible();
      const entry = timelinePage.panelEmptyItems.filter({ hasText: blocked.title });
      await expect(entry).toBeVisible();
      await entry.click();
      await expect(page).toHaveURL(new RegExp(`story=${blocked.id}`));
      await expect(timelinePage.detailTitle).toHaveText(blocked.title);

      await timelinePage.detailClose.click();
      await expect(timelinePage.detailPanel).toHaveCount(0);
      await expect(timelinePage.panel).not.toBeVisible();
      await expect(timelinePage.panelOpenButton).toBeVisible();
      await timelinePage.panelOpenButton.click();
      await expect(timelinePage.panelEmpty).toBeVisible();

      const lane = timelinePage.laneByLabel(epic.title);
      await timelinePage.reveal(lane);
      await lane.click();
      await expect(timelinePage.detailTitle).toHaveText(epic.title);
      await expect(timelinePage.detailStoryItems).toHaveCount(1);
      await expect(timelinePage.detailStoryItems).toHaveText(blocked.title);
      await timelinePage.detailStoryItems.click();
      await expect(page).toHaveURL(new RegExp(`story=${blocked.id}`));
      await expect(timelinePage.detailTitle).toHaveText(blocked.title);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });

  test("a reload keeps a focused Story's panel, and a focus that resolves to nothing shows only the list", async ({
    api,
    workerRepo,
    page,
  }) => {
    const epic = await api.createEpic({
      title: uniqueName("E2E Timeline Reload Epic"),
      description: "desc",
      softwareProjectId: workerRepo.gitRepo.id,
    });
    const story = await api.createStory(epic.id, { title: uniqueName("Timeline Reload Story"), description: "desc" });

    const timelinePage = new RoadmapTimelinePage(page);

    try {
      await timelinePage.gotoPinned();
      const marker = timelinePage.markerByLabel(story.title);
      await timelinePage.reveal(marker);
      await marker.click();
      await expect(page).toHaveURL(new RegExp(`story=${story.id}`));

      await page.reload();
      await expect(timelinePage.detailTitle).toHaveText(story.title, { timeout: 15_000 });
      await expect(timelinePage.detailPanel).toContainText(story.title);
      await expect(timelinePage.detailParent.getByTestId("roadmap-breadcrumb-epic")).toHaveText(epic.title);

      const missing = "00000000-0000-4000-8000-000000000000";
      await page.goto(`/roadmap/timeline?epic=${missing}&story=${missing}`);
      await expect(timelinePage.panelEmpty).toBeVisible({ timeout: 15_000 });
      await expect(timelinePage.detailPanel).toHaveCount(0);
    } finally {
      await api.deleteEpic(epic.id);
    }
  });
});
