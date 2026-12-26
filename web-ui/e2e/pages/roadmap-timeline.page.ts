import { type Page, type Locator, expect } from "@playwright/test";
import { RoadmapViewControls } from "./roadmap-view-controls.page";

/**
 * Page object for the Roadmap Timeline View (/roadmap/timeline) — Epics as horizontal swimlanes
 * with their Stories plotted along a shared time axis, rendered with @xyflow/react (no ELK — a
 * hand-rolled time-scale layout, see src/lib/timelineLayout.ts).
 */
export class RoadmapTimelinePage {
  readonly page: Page;

  readonly heading: Locator;
  /** The List segment: the way back to the Roadmap list. */
  readonly backToRoadmapLink: Locator;
  readonly container: Locator;
  readonly lanes: Locator;
  readonly markers: Locator;
  readonly emptyState: Locator;
  readonly axisCaption: Locator;
  readonly axisTicks: Locator;

  /** Shared Roadmap header control — ticket type, view types, and the Graph action. */
  readonly viewControls: RoadmapViewControls;
  /** The Graph action — a disabled `<button>` until an Epic is focused. */
  readonly graphAction: Locator;
  readonly boardViewLink: Locator;

  /** The floating panel, open on load on what is blocked or stalled across the roadmap. */
  readonly panel: Locator;
  readonly panelEmpty: Locator;
  readonly panelEmptyItems: Locator;
  readonly panelOpenButton: Locator;

  /** Item-detail hover/click feature. */
  readonly itemPreview: Locator;
  readonly detailPanel: Locator;
  readonly detailClose: Locator;
  readonly detailTitle: Locator;
  readonly detailParent: Locator;
  readonly detailMilestone: Locator;
  readonly detailPriority: Locator;
  readonly detailOpenLink: Locator;
  /** An Epic's own blocked and stalled Stories, each a way in. */
  readonly detailStoryItems: Locator;
  readonly blockingChain: Locator;

  constructor(page: Page) {
    this.page = page;

    this.heading = page.getByTestId("roadmap-timeline-heading");
    this.container = page.getByTestId("roadmap-timeline-container");
    this.lanes = page.getByTestId("roadmap-timeline-epic-lane");
    this.markers = page.getByTestId("roadmap-timeline-story-node");
    this.emptyState = page.getByTestId("roadmap-timeline-empty");
    this.axisCaption = page.getByTestId("roadmap-timeline-axis-caption");
    this.axisTicks = page.getByTestId("roadmap-timeline-axis-tick");

    this.viewControls = new RoadmapViewControls(page);
    this.graphAction = this.viewControls.graphAction;
    this.boardViewLink = this.viewControls.view("board");
    this.backToRoadmapLink = this.viewControls.view("list");

    this.panel = page.getByTestId("roadmap-timeline-panel");
    this.panelEmpty = page.getByTestId("roadmap-timeline-panel-empty");
    this.panelEmptyItems = page.getByTestId("roadmap-timeline-panel-empty-item");
    this.panelOpenButton = page.getByTestId("roadmap-timeline-panel-open-button");

    this.itemPreview = page.getByTestId("roadmap-timeline-item-preview");
    this.detailPanel = page.getByTestId("roadmap-timeline-detail-panel");
    this.detailClose = page.getByTestId("roadmap-timeline-detail-close");
    this.detailTitle = page.getByTestId("roadmap-timeline-detail-title");
    this.detailParent = page.getByTestId("roadmap-timeline-detail-parent");
    this.detailMilestone = page.getByTestId("roadmap-timeline-detail-milestone");
    this.detailPriority = page.getByTestId("roadmap-timeline-detail-priority-badge");
    this.detailOpenLink = page.getByTestId("roadmap-timeline-detail-open-link");
    this.detailStoryItems = page.getByTestId("roadmap-timeline-detail-story-item");
    this.blockingChain = page.getByTestId("roadmap-blocking-chain");
  }

  /**
   * Reads the `data-risk` attribute ("none" | "blocked" | "stalled" | "blocked-stalled") off the
   * Story marker or Epic lane node whose `data-label` matches `label` — the node's own
   * blocked/stalled tint and badge state, set by RoadmapTimelineNode (see `@/lib/timelineRisk`).
   */
  async riskFor(label: string): Promise<string | null> {
    const node = this.page.locator(
      `[data-testid="roadmap-timeline-story-node"][data-label="${label}"], [data-testid="roadmap-timeline-epic-lane"][data-label="${label}"]`,
    );
    return node.getAttribute("data-risk");
  }

  async goto() {
    await this.page.goto("/roadmap/timeline");
    await expect(this.heading).toBeVisible({ timeout: 15_000 });
    // The opening view is in place, unless the org has no Epic and so no canvas.
    await expect(
      this.container.and(this.page.locator('[data-viewport-ready="true"]')).or(this.emptyState),
    ).toBeVisible({ timeout: 15_000 });
  }

  /**
   * `goto()` that replays the first `/roadmap/timeline` response for the page's lifetime, so no
   * other worker's event can re-lay out a marker mid-hover. Breaks any assertion on the timeline's
   * live updates.
   */
  async gotoPinned() {
    let pinned: Promise<unknown> | undefined;
    await this.page.route("**/api/v1/roadmap/timeline", async (route) => {
      if (!pinned) pinned = route.fetch().then((response) => response.json());
      await route.fulfill({ json: await pinned });
    });
    await this.goto();
  }

  /** Locates an Epic lane header by its raw title (matches the lane node's `data-label`). */
  laneByLabel(label: string): Locator {
    return this.page.locator(`[data-testid="roadmap-timeline-epic-lane"][data-label="${label}"]`);
  }

  /** Locates a Story marker by its raw title (matches the marker node's `data-label`). */
  markerByLabel(label: string): Locator {
    return this.page.locator(`[data-testid="roadmap-timeline-story-node"][data-label="${label}"]`);
  }

  /**
   * Focuses a lane header or Story marker, as a keyboard user reaches it, and waits for the pan that
   * brings it clear. The canvas opens on the newest Stories only, and no scroll reaches a node.
   */
  async reveal(item: Locator): Promise<void> {
    await expect(async () => {
      // The canvas takes a focus within a second of a press for that click's own, and doesn't pan.
      await item.blur();
      await item.focus();
      await expect.poll(() => this.placement(item), { timeout: 2_000 }).toBe("clear");
    }).toPass({ timeout: 10_000 });
  }

  /**
   * "clear" once the view has stopped moving with `item` inside the pane, left of the open panel,
   * below the axis band, above the zoom controls and on top at its centre; otherwise what is wrong.
   */
  private placement(item: Locator): Promise<string> {
    return item.evaluate(async (el) => {
      const viewport = el.closest(".react-flow__viewport");
      const flow = el.closest<HTMLElement>(".react-flow");
      if (!viewport || !flow) return "not on the canvas";
      // A pan in flight changes the transform every frame.
      for (let still = 0, last = ""; still < 5; ) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const transform = getComputedStyle(viewport).transform;
        still = transform === last ? still + 1 : 0;
        last = transform;
      }
      const box = el.getBoundingClientRect();
      const pane = flow.getBoundingClientRect();
      const panel = document.querySelector('[data-testid="roadmap-timeline-panel"][data-open]');
      const band = flow.querySelector('[data-testid="roadmap-timeline-axis-band"]');
      const controls = flow.querySelector(".react-flow__controls");
      const right = panel ? Math.min(pane.right, panel.getBoundingClientRect().left) : pane.right;
      const top = band ? Math.max(pane.top, band.getBoundingClientRect().bottom) : pane.top;
      const bottom = controls ? Math.min(pane.bottom, controls.getBoundingClientRect().top) : pane.bottom;
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      const misses = [
        box.left < pane.left - 1 && `left ${box.left} < ${pane.left}`,
        box.right > right + 1 && `right ${box.right} > ${right}`,
        box.top < top - 1 && `top ${box.top} < ${top}`,
        box.bottom > bottom + 1 && `bottom ${box.bottom} > ${bottom}`,
        (flow.scrollLeft !== 0 || flow.scrollTop !== 0) && "the canvas is scrolled",
        !(hit && el.contains(hit)) && `covered at its centre by ${hit?.outerHTML.slice(0, 120) ?? "nothing"}`,
      ].filter((m): m is string => typeof m === "string");
      return misses.length ? misses.join("; ") : "clear";
    });
  }

  /**
   * Reveals and hovers `marker`, then waits for the item-detail hover preview (Tooltip) to open and
   * read as expected, re-hovering from scratch on failure rather than asserting once.
   *
   * The Timeline's X-axis is a single linear scale built from every Story's `createdAt` across
   * the *whole org* (`buildTimeScale`, src/lib/timelineLayout.ts), not just the focused Epic's —
   * so any other spec/worker/user creating or deleting a Story anywhere shifts every marker's `x`
   * on the next `["epics"]`-prefixed refetch (`useRoadmapSubscription` invalidates on every
   * `/topic/roadmap-items` event, org-wide, by design — see the existing "reflects a Story
   * created out-of-band" test). A `hover()` that fires once and then waits can lose the race: the
   * marker slides out from under an already-resting cursor during the Tooltip's 600 ms hover-rest
   * delay, the preview still opens, and mounting it re-hit-tests the pointer, which is no longer on
   * the marker, so it closes at once. Re-issuing `hover()` inside `toPass` re-measures the marker
   * each attempt, but under sustained traffic every attempt loses the same race, which
   * `gotoPinned()` removes. Toasts stacking over the marker would do the same, and don't only
   * because the shared fixture makes them click-through (`e2e/fixtures/index.ts`). The analogous
   * drag flake is closed by `dragBoardCard`, which retries the gesture after checking what was
   * grabbed (see web-ui/e2e/PARALLELISM.md).
   *
   * `afterOpen`, when given, runs inside the same retried attempt as the hover — per
   * PARALLELISM.md's "re-entrant hover" rule, any assertion that reads the opened preview has to
   * re-issue the hover on failure too, not just the initial visible/contains-text check: the same
   * org-wide refetch that can reposition the marker can just as easily unmount and remount the
   * preview mid-read, so a caller that asserts against it *after* this method already returned
   * would be reading an element that can vanish out from under it with no retry left to catch it.
   *
   * Each retry moves the pointer off the marker first. The browser only fires a fresh
   * `mouseenter` (what the Tooltip opens on) when the hovered element actually changes — hovering
   * the same still-hovered marker again is a no-op at the DOM level, so a retry that skipped this
   * would keep reading whatever content mounted on the *first* attempt instead of ever
   * re-triggering the open.
   */
  async hoverToRevealPreview(
    marker: Locator,
    expectedTexts: string[],
    afterOpen?: () => Promise<void>,
  ): Promise<void> {
    await this.reveal(marker);
    // Focus opens the preview too; closing it first leaves the hover below as what opens it.
    await marker.blur();
    await expect(this.itemPreview).toBeHidden();
    await expect(async () => {
      await this.page.mouse.move(0, 0);
      await marker.hover();
      await expect(this.itemPreview).toBeVisible({ timeout: 2_000 });
      for (const text of expectedTexts) {
        await expect(this.itemPreview).toContainText(text, { timeout: 2_000 });
      }
      if (afterOpen) await afterOpen();
      // A contrast poll inside `afterOpen` can itself take up to the suite's 10s expect
      // timeout, so one failing attempt alone can approach the plain 20s budget below.
    }).toPass({ timeout: afterOpen ? 60_000 : 20_000 });
  }
}
