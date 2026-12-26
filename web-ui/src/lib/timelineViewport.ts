import { PAD, type Rect, type Viewport } from "@/lib/dagViewport";
import { TIMELINE_LANE_HEADER_WIDTH } from "@/lib/timelineLayout";
import type { RoadmapTimelineResponse } from "@/lib/types";

/** Below this, the whole-roadmap fit is unreadable; same floor as the run graph's phone tier (`COMPACT_MIN_READABLE_ZOOM`). */
export const TIMELINE_MIN_READABLE_ZOOM = 0.7;
/** The zoom the timeline opens at when the fit is unreadable, and the zoom a pick pans at, so a pick never changes the zoom. */
export const TIMELINE_READABLE_ZOOM = 1;

export interface TimelineOpeningInput {
  /** Pane size, in CSS px. */
  width: number;
  height: number;
  /** Every node's box, in flow coordinates. */
  bounds: Rect;
  /** Flow-y span of the lane holding the most recently created Story. */
  newestLane: { top: number; bottom: number } | null;
  /** Px the floating panel covers on the right. */
  insetRight: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The timeline's one opening view, which the fit control and the panel's refit return to. A readable
 * fit shows the whole roadmap; otherwise it opens at 100% on its newest Stories, PAD left of the panel,
 * with the axis at the top unless the newest Story's lane is below the fold.
 */
export function timelineOpeningViewport({ width, height, bounds, newestLane, insetRight }: TimelineOpeningInput): Viewport | null {
  if (width <= 0 || height <= 0 || bounds.w <= 0 || bounds.h <= 0) return null;
  const usable = width - insetRight;
  const fit = Math.min((usable - 2 * PAD) / bounds.w, (height - 2 * PAD) / bounds.h, 1);

  if (fit >= TIMELINE_MIN_READABLE_ZOOM) {
    // React Flow's own fit with the panel's padding: centred on the whole pane, then moved left only as far as the panel needs.
    const left = Math.min((width - bounds.w * fit) / 2, usable - PAD - bounds.w * fit);
    return { x: left - bounds.x * fit, y: (height - bounds.h * fit) / 2 - bounds.y * fit, zoom: fit };
  }

  const zoom = TIMELINE_READABLE_ZOOM;
  const x = Math.min(PAD - bounds.x * zoom, usable - PAD - (bounds.x + bounds.w) * zoom);
  const top = PAD - bounds.y * zoom;
  const y = newestLane && top + newestLane.bottom * zoom > height - PAD ? height - PAD - newestLane.bottom * zoom : top;
  return { x, y, zoom };
}

export interface TimelineRevealInput {
  viewport: Viewport;
  /** Pane size, in CSS px. */
  width: number;
  height: number;
  /** Px the floating panel covers on the right. */
  insetRight: number;
  /** The focused item's box, in flow coordinates. */
  item: Rect;
  /** A lane header, which pins to the pane's left edge whenever the pane starts right of flow x = 0. */
  laneHeader: boolean;
}

/**
 * The smallest pan, at the current zoom, that brings a focused item fully into the clear area:
 * inside the pane, PAD left of the panel and PAD right of the pinned lane headers. `null` when it is
 * already there.
 */
export function timelineRevealViewport({ viewport, width, height, insetRight, item, laneHeader }: TimelineRevealInput): Viewport | null {
  const { zoom } = viewport;
  const highX = width - insetRight - PAD - (item.x + item.w) * zoom;
  let x: number;
  if (laneHeader) {
    // Pinned, its left edge never leaves the pane; only its right edge can pass the panel.
    x = Math.min(viewport.x, highX);
  } else {
    // Left of 0 the headers pin over the pane's edge, so a tile has to clear them; at 0 or more they sit left of every tile.
    const pinnedLowX = (TIMELINE_LANE_HEADER_WIDTH - item.x) * zoom + PAD;
    const lowX = pinnedLowX < 0 ? pinnedLowX : Math.max(0, PAD - item.x * zoom);
    x = lowX > highX ? lowX : clamp(viewport.x, lowX, highX);
  }
  const lowY = PAD - item.y * zoom;
  const highY = height - PAD - (item.y + item.h) * zoom;
  const y = lowY > highY ? lowY : clamp(viewport.y, lowY, highY);
  if (x === viewport.x && y === viewport.y) return null;
  return { x, y, zoom };
}

/**
 * The node ids of the lane holding the most recently created Story, its header first; `null` when
 * the roadmap has no Story. A tie goes to the larger id, the Story its lane places last.
 */
export function newestStoryLaneIds(data: RoadmapTimelineResponse): string[] | null {
  let newest: { time: number; id: string; laneIds: string[] } | null = null;
  for (const epic of data.epics) {
    for (const story of epic.stories) {
      const time = new Date(story.createdAt).getTime();
      if (!newest || time > newest.time || (time === newest.time && story.id > newest.id)) {
        newest = { time, id: story.id, laneIds: [epic.id, ...epic.stories.map((s) => s.id)] };
      }
    }
  }
  return newest?.laneIds ?? null;
}
