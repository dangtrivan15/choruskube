import { PAD, type Rect, type Viewport } from "@/lib/dagViewport";
import { TIMELINE_AXIS_BAND_HEIGHT, TIMELINE_AXIS_BAND_TOP, TIMELINE_LANE_HEADER_WIDTH } from "@/lib/timelineLayout";
import type { RoadmapTimelineResponse } from "@/lib/types";

/** Below this, the whole-roadmap fit is unreadable; same floor as the run graph's phone tier (`COMPACT_MIN_READABLE_ZOOM`). */
export const TIMELINE_MIN_READABLE_ZOOM = 0.7;
/** The zoom the timeline opens at when the fit is unreadable, and the zoom a pick pans at, so a pick never changes the zoom. */
export const TIMELINE_READABLE_ZOOM = 1;

// React Flow's stylesheet: `.react-flow__panel`'s margin and `.react-flow__controls-button`'s height.
const FLOW_PANEL_MARGIN = 15;
const FLOW_CONTROL_BUTTON_HEIGHT = 26;

/** The zoom controls lie flat at the pane's bottom-left, so they rise one button above its bottom, plus the panel's margin. */
export const TIMELINE_CONTROLS_HEIGHT = FLOW_PANEL_MARGIN + FLOW_CONTROL_BUTTON_HEIGHT;

/** The clear area's bottom inset: PAD above the zoom controls. */
const BOTTOM_INSET = TIMELINE_CONTROLS_HEIGHT + PAD;

export interface TimelineOpeningInput {
  /** Pane size, in CSS px. */
  width: number;
  height: number;
  /** Every node's box, in flow coordinates. */
  bounds: Rect;
  /** Flow-y span of the lane holding the most recently created Story. */
  newestLane: { top: number; bottom: number } | null;
  /** That Story's own box, in flow coordinates. */
  newestTile: Rect | null;
  /** Px the floating panel covers on the right. */
  insetRight: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * The lowest pan along one axis that keeps an item starting at flow `start` clear of a strip pinned
 * to the pane's edge, `cover` flow px deep, whenever the pan is below `pinAt`. At `pinAt` or more the
 * strip sits at its own place, before every item, so only PAD applies.
 */
function lowestClearPan(start: number, zoom: number, cover: number, pinAt: number): number {
  const pinnedLow = (cover - start) * zoom + PAD;
  return pinnedLow < pinAt ? pinnedLow : Math.max(pinAt, PAD - start * zoom);
}

/** The pinned lane headers: from x = 0, 240 deep, pinned while the pane starts right of x = 0. */
function lowestClearX(start: number, zoom: number): number {
  return lowestClearPan(start, zoom, TIMELINE_LANE_HEADER_WIDTH, 0);
}

/** `x`, moved right only as far as a tile starting at flow `tileX` needs to clear the pinned lane headers. */
function clearOfPinnedHeaders(x: number, tileX: number, zoom: number): number {
  return Math.max(x, lowestClearX(tileX, zoom));
}

/** The pinned axis band: pinned while the pane's top is below the band's own top. */
function lowestClearY(start: number, zoom: number): number {
  return lowestClearPan(start, zoom, TIMELINE_AXIS_BAND_HEIGHT, -TIMELINE_AXIS_BAND_TOP * zoom);
}

/**
 * The timeline's one opening view, which the fit control and the panel's refit return to. A readable
 * fit shows the whole roadmap; otherwise it opens at 100% on its newest Stories, PAD left of the panel
 * but never with the newest tile's start under the pinned headers, with the axis at the top unless the
 * newest Story's lane is below the fold. The bottom edge keeps PAD above the zoom controls.
 */
export function timelineOpeningViewport({
  width,
  height,
  bounds,
  newestLane,
  newestTile,
  insetRight,
}: TimelineOpeningInput): Viewport | null {
  if (width <= 0 || height <= 0 || bounds.w <= 0 || bounds.h <= 0) return null;
  const usable = width - insetRight;
  const bottom = height - BOTTOM_INSET;
  const fit = Math.min((usable - 2 * PAD) / bounds.w, (bottom - PAD) / bounds.h, 1);

  if (fit >= TIMELINE_MIN_READABLE_ZOOM) {
    // React Flow's own fit with the panel's and the controls' padding: centred on the whole pane, then
    // moved only as far as each padding needs.
    const left = Math.min((width - bounds.w * fit) / 2, usable - PAD - bounds.w * fit);
    const top = Math.min((height - bounds.h * fit) / 2, bottom - bounds.h * fit);
    return { x: left - bounds.x * fit, y: top - bounds.y * fit, zoom: fit };
  }

  const zoom = TIMELINE_READABLE_ZOOM;
  const rightAligned = Math.min(PAD - bounds.x * zoom, usable - PAD - (bounds.x + bounds.w) * zoom);
  const x = newestTile ? clearOfPinnedHeaders(rightAligned, newestTile.x, zoom) : rightAligned;
  const top = PAD - bounds.y * zoom;
  const y = newestLane && top + newestLane.bottom * zoom > bottom ? bottom - newestLane.bottom * zoom : top;
  return { x, y, zoom };
}

export interface TimelineCentreInput {
  /** Pane size, in CSS px. */
  width: number;
  height: number;
  /** Px the floating panel covers on the right. */
  insetRight: number;
  /** The Story's position, in flow coordinates. */
  item: { x: number; y: number };
  zoom: number;
}

/**
 * A Story pick: its start centred in the space left of the panel and its row at the pane's middle,
 * but where that centre is under the pinned lane headers, its start PAD right of them instead.
 */
export function timelineCentreViewport({ width, height, insetRight, item, zoom }: TimelineCentreInput): Viewport {
  const centred = (width - insetRight) / 2 - item.x * zoom;
  return { x: clearOfPinnedHeaders(centred, item.x, zoom), y: height / 2 - item.y * zoom, zoom };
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
  /** The roadmap has an axis row, whose band pins to the pane's top. */
  axisBand: boolean;
}

/**
 * The smallest pan, at the current zoom, that brings a focused item fully into the clear area:
 * inside the pane, PAD left of the panel, PAD right of the pinned lane headers, PAD below the pinned
 * axis band and PAD above the zoom controls. `null` when it is already there.
 */
export function timelineRevealViewport({
  viewport,
  width,
  height,
  insetRight,
  item,
  laneHeader,
  axisBand,
}: TimelineRevealInput): Viewport | null {
  const { zoom } = viewport;
  const highX = width - insetRight - PAD - (item.x + item.w) * zoom;
  let x: number;
  if (laneHeader) {
    // Pinned, its left edge never leaves the pane; only its right edge can pass the panel.
    x = Math.min(viewport.x, highX);
  } else {
    const lowX = lowestClearX(item.x, zoom);
    x = lowX > highX ? lowX : clamp(viewport.x, lowX, highX);
  }
  const lowY = axisBand ? lowestClearY(item.y, zoom) : PAD - item.y * zoom;
  const highY = height - BOTTOM_INSET - (item.y + item.h) * zoom;
  const y = lowY > highY ? lowY : clamp(viewport.y, lowY, highY);
  if (x === viewport.x && y === viewport.y) return null;
  return { x, y, zoom };
}

/**
 * The most recently created Story and the node ids of its lane, the header first; `null` when the
 * roadmap has no Story. A tie goes to the larger id, the Story its lane places last.
 */
export function newestStory(data: RoadmapTimelineResponse): { storyId: string; laneIds: string[] } | null {
  let newest: { time: number; storyId: string; laneIds: string[] } | null = null;
  for (const epic of data.epics) {
    for (const story of epic.stories) {
      const time = new Date(story.createdAt).getTime();
      if (!newest || time > newest.time || (time === newest.time && story.id > newest.storyId)) {
        newest = { time, storyId: story.id, laneIds: [epic.id, ...epic.stories.map((s) => s.id)] };
      }
    }
  }
  return newest && { storyId: newest.storyId, laneIds: newest.laneIds };
}
