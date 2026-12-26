import { describe, it, expect } from "vitest";
import { getViewportForBounds } from "@xyflow/react";
import { flowFitPadding, PAD, type Rect, type Viewport } from "../dagViewport";
import { TIMELINE_LANE_HEADER_WIDTH } from "../timelineLayout";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "../types";
import {
  newestStoryLaneIds,
  timelineOpeningViewport,
  timelineRevealViewport,
  TIMELINE_MIN_READABLE_ZOOM,
  TIMELINE_READABLE_ZOOM,
  type TimelineOpeningInput,
  type TimelineRevealInput,
} from "../timelineViewport";

function opening(overrides: Partial<TimelineOpeningInput> = {}): Viewport | null {
  return timelineOpeningViewport({
    width: 1280,
    height: 720,
    bounds: { x: 0, y: -40, w: 2836, h: 400 },
    newestLane: null,
    insetRight: 358,
    ...overrides,
  });
}

/** React Flow's own `fitView({ padding: flowFitPadding(inset), maxZoom: 1 })`, with the canvas's `minZoom`. */
function xyflowFit(width: number, height: number, bounds: Rect, inset: number): Viewport {
  return getViewportForBounds(
    { x: bounds.x, y: bounds.y, width: bounds.w, height: bounds.h },
    width,
    height,
    0.1,
    1,
    flowFitPadding(inset),
  );
}

function expectWithinPx(actual: Viewport | null, expected: Viewport) {
  expect(actual).not.toBeNull();
  expect(Math.abs(actual!.x - expected.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(actual!.y - expected.y)).toBeLessThanOrEqual(1);
  expect(actual!.zoom).toBeCloseTo(expected.zoom, 6);
}

describe("timelineOpeningViewport", () => {
  it("the readable floor is the run graph's phone floor, and the readable zoom is 100%", () => {
    expect(TIMELINE_MIN_READABLE_ZOOM).toBe(0.7);
    expect(TIMELINE_READABLE_ZOOM).toBe(1);
  });

  it.each([
    ["a pane with no width", { width: 0 }],
    ["a pane with no height", { height: 0 }],
    ["a negative pane", { width: -10 }],
    ["bounds with no width", { bounds: { x: 0, y: 0, w: 0, h: 400 } }],
    ["bounds with no height", { bounds: { x: 0, y: 0, w: 400, h: 0 } }],
  ])("returns null for %s", (_name, overrides) => {
    expect(opening(overrides)).toBeNull();
  });

  describe("a readable fit", () => {
    it.each([
      ["inset 0, capped at 100%", 1440, 900, { x: 0, y: -40, w: 900, h: 500 }, 0],
      ["inset 0, width-bound", 1440, 900, { x: 0, y: -40, w: 1800, h: 500 }, 0],
      ["inset 358, width-bound", 1280, 720, { x: 0, y: -40, w: 1100, h: 400 }, 358],
      ["inset 358, capped at 100%", 1280, 720, { x: 0, y: -40, w: 600, h: 300 }, 358],
      ["inset 358, height-bound on a wide pane", 2560, 720, { x: 0, y: -40, w: 1500, h: 800 }, 358],
      ["inset 358, a lone lane", 1216, 570, { x: 0, y: 0, w: 240, h: 58 }, 358],
    ] as const)("lands where React Flow's fit beside the panel does (%s)", (_name, width, height, bounds, inset) => {
      const fit = Math.min((width - inset - 2 * PAD) / bounds.w, (height - 2 * PAD) / bounds.h, 1);
      expect(fit).toBeGreaterThanOrEqual(TIMELINE_MIN_READABLE_ZOOM);

      expectWithinPx(opening({ width, height, bounds, insetRight: inset }), xyflowFit(width, height, bounds, inset));
    });

    it("a width-bound fit centres the roadmap in the space left of the panel", () => {
      const zoom = (1280 - 358 - 2 * PAD) / 1100;
      const viewport = opening({ bounds: { x: 0, y: -40, w: 1100, h: 400 } });

      expect(viewport?.x).toBeCloseTo(PAD, 6);
      expect(viewport?.y).toBeCloseTo((720 - 400 * zoom) / 2 + 40 * zoom, 6);
      expect(viewport?.zoom).toBeCloseTo(zoom, 9);
    });
  });

  describe("an unreadable fit opens at 100%", () => {
    it("wide content is right-aligned on its newest Stories, PAD left of the panel, with the axis at the top", () => {
      expect(opening()).toEqual({ x: 1280 - 358 - PAD - 2836, y: PAD + 40, zoom: TIMELINE_READABLE_ZOOM });
    });

    it("content narrower than the space beside the panel stays left-aligned", () => {
      expect(opening({ bounds: { x: 0, y: -40, w: 500, h: 1200 } })).toEqual({ x: PAD, y: PAD + 40, zoom: 1 });
    });

    it("scrolls just far enough to show the newest Story's lane when it is below the fold", () => {
      const viewport = opening({ height: 570, bounds: { x: 0, y: -40, w: 2836, h: 1154 }, newestLane: { top: 1056, bottom: 1114 } });

      expect(viewport).toEqual({ x: 1280 - 358 - PAD - 2836, y: 570 - PAD - 1114, zoom: 1 });
    });

    it("keeps the axis at the top when the newest Story's lane is already in view", () => {
      const viewport = opening({ height: 570, bounds: { x: 0, y: -40, w: 2836, h: 1154 }, newestLane: { top: 96, bottom: 154 } });

      expect(viewport?.y).toBe(PAD + 40);
    });

    it("keeps the axis at the top when there is no Story", () => {
      const viewport = opening({ height: 570, bounds: { x: 0, y: -40, w: 2836, h: 1154 }, newestLane: null });

      expect(viewport?.y).toBe(PAD + 40);
    });

    it("(guard: the panel's width counts) closing the panel moves the right edge to the pane's edge", () => {
      expect(opening({ insetRight: 0 })?.x).toBe(1280 - PAD - 2836);
    });
  });
});

describe("timelineRevealViewport", () => {
  // A 1216×570 pane with the 358px panel open: the clear area is x ∈ [PAD, 834] unpinned, y ∈ [24, 546].
  const tile: Rect = { x: 2000, y: 480, w: 176, h: 50 };
  function reveal(overrides: Partial<TimelineRevealInput> = {}): Viewport | null {
    return timelineRevealViewport({
      viewport: { x: -1500, y: 0, zoom: 1 },
      width: 1216,
      height: 570,
      insetRight: 358,
      item: tile,
      laneHeader: false,
      ...overrides,
    });
  }

  it("leaves a tile already in the clear area alone", () => {
    expect(reveal()).toBeNull();
  });

  it("a tile past the pane's right edge moves left until its right edge is PAD left of the panel", () => {
    expect(reveal({ item: { ...tile, x: 3000 } })).toEqual({ x: 1216 - 358 - PAD - 3176, y: 0, zoom: 1 });
  });

  it("a tile under the panel moves left by just the part it hides", () => {
    // Screen [700, 876]; the clear area ends at 834.
    expect(reveal({ item: { ...tile, x: 2200 } })).toEqual({ x: -1500 - 42, y: 0, zoom: 1 });
  });

  it("a tile under a pinned lane header moves right until it clears the header by PAD", () => {
    // Screen [100, 276], under the header pinned over [0, 240].
    expect(reveal({ item: { ...tile, x: 1600 } })).toEqual({ x: TIMELINE_LANE_HEADER_WIDTH + PAD - 1600, y: 0, zoom: 1 });
  });

  it("the header's cover scales with the zoom", () => {
    const viewport = reveal({ viewport: { x: -500, y: 0, zoom: 0.5 }, item: { ...tile, x: 1100 } });

    expect(viewport).toEqual({ x: TIMELINE_LANE_HEADER_WIDTH * 0.5 + PAD - 1100 * 0.5, y: 0, zoom: 0.5 });
  });

  it("a tile near the axis origin unpins the headers rather than clear them, the smaller move", () => {
    // Screen 250 under the header pinned at [0, 240]; at x = 0 the header unpins and the tile sits at 260.
    expect(reveal({ viewport: { x: -10, y: 0, zoom: 1 }, item: { ...tile, x: 260 } })).toEqual({ x: 0, y: 0, zoom: 1 });
  });

  it("a tile above the pane moves down until its top is PAD from the top", () => {
    expect(reveal({ viewport: { x: -1500, y: -500, zoom: 1 } })).toEqual({ x: -1500, y: PAD - 480, zoom: 1 });
  });

  it("a tile below the pane moves up until its bottom is PAD from the bottom", () => {
    expect(reveal({ item: { ...tile, y: 960 } })).toEqual({ x: -1500, y: 570 - PAD - 1010, zoom: 1 });
  });

  it("a tile wider than the clear area keeps its start in view", () => {
    // A 1024px pane with the nav pinned leaves 400px beside the panel: less than a header, a tile and two PADs.
    const viewport = reveal({ width: 758, item: { ...tile, x: 1600 } });

    expect(viewport?.x).toBe(TIMELINE_LANE_HEADER_WIDTH + PAD - 1600);
  });

  it("never changes the zoom", () => {
    expect(reveal({ viewport: { x: -1500, y: 0, zoom: 0.8 }, item: { ...tile, x: 3000 } })?.zoom).toBe(0.8);
  });

  describe("a lane header", () => {
    const header: Rect = { x: 0, y: 480, w: TIMELINE_LANE_HEADER_WIDTH, h: 58 };

    it("pinned at the pane's left edge, it never moves sideways", () => {
      expect(reveal({ item: header, laneHeader: true })).toBeNull();
    });

    it("below the pane, it moves up and keeps its place sideways", () => {
      expect(reveal({ item: { ...header, y: 960 }, laneHeader: true })).toEqual({ x: -1500, y: 570 - PAD - 1018, zoom: 1 });
    });

    it("panned right past the clear area, it moves left until its right edge is PAD left of the panel", () => {
      expect(reveal({ viewport: { x: 700, y: 0, zoom: 1 }, item: header, laneHeader: true })).toEqual({
        x: 1216 - 358 - PAD - TIMELINE_LANE_HEADER_WIDTH,
        y: 0,
        zoom: 1,
      });
    });
  });
});

describe("newestStoryLaneIds", () => {
  function story(id: string, epicId: string, createdAt: string): TimelineStorySummary {
    return {
      id,
      epicId,
      title: id,
      stage: "backlog",
      priority: "medium",
      createdAt,
      updatedAt: createdAt,
      readiness: "READY",
      stalled: false,
    };
  }
  function epic(id: string, stories: TimelineStorySummary[]): TimelineEpicSummary {
    return {
      id,
      title: id,
      stage: "backlog",
      priority: "medium",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      stories,
      stalled: false,
      milestone: null,
    };
  }

  it("names the lane holding the most recently created Story: its header, then its Stories", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        epic("e1", [story("s1", "e1", "2026-05-01T00:00:00Z")]),
        epic("e2", [story("s2", "e2", "2026-06-01T00:00:00Z"), story("s3", "e2", "2026-02-01T00:00:00Z")]),
        epic("e3", [story("s4", "e3", "2026-03-01T00:00:00Z")]),
      ],
    };

    expect(newestStoryLaneIds(data)).toEqual(["e2", "s2", "s3"]);
  });

  it("is null when the roadmap has no Story", () => {
    expect(newestStoryLaneIds({ epics: [epic("e1", [])] })).toBeNull();
  });

  it("two Stories created in the same instant resolve to the larger id, as the lane orders them", () => {
    const at = "2026-05-01T00:00:00Z";
    const data: RoadmapTimelineResponse = {
      epics: [epic("e1", [story("b", "e1", at)]), epic("e2", [story("a", "e2", at)])],
    };

    expect(newestStoryLaneIds(data)).toEqual(["e1", "b"]);
  });
});
