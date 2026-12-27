import type { Node, Edge } from "@xyflow/react";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";
import { deriveEpicRisk, deriveStoryRisk } from "@/lib/timelineRisk";

/** Vertical space (px) a one-row lane occupies, including the gap to the next lane; each further row adds `TIMELINE_ROW_HEIGHT`. */
export const TIMELINE_LANE_HEIGHT = 96;

/** A tile (about 50px, two text lines) plus the 8px that clears the row below; also a lane header's own height. */
export const TIMELINE_ROW_HEIGHT = 58;

/** Least horizontal space (px) between a tile and the one before it in the same row. */
export const TIMELINE_TILE_GAP = 8;

/** The lane header's and the axis caption's `w-[240px]` must match, or the axis origin overlaps a header. */
export const TIMELINE_LANE_HEADER_WIDTH = 240;

const TIMELINE_AXIS_GAP = 20;

export const TIMELINE_AXIS_ORIGIN_X = TIMELINE_LANE_HEADER_WIDTH + TIMELINE_AXIS_GAP;

/** Total horizontal span (px) the time axis stretches across, from the earliest to the latest Story. */
export const TIMELINE_AXIS_WIDTH = 2400;

/** The axis row's Y, above the first lane. */
export const TIMELINE_AXIS_Y = -40;

/** The Story tile's `w-[176px]` must match, or the axis band stops short of the last tile. */
export const TIMELINE_STORY_NODE_WIDTH = 176;

/** The axis row's opaque band: from 8px above the ticks to 8px above the first lane. */
export const TIMELINE_AXIS_BAND_TOP = TIMELINE_AXIS_Y - 8;
export const TIMELINE_AXIS_BAND_HEIGHT = 40;

// Pinned lane headers sit over the tiles passing under them; the pinned axis band over both, its
// ticks on it, and the caption over the ticks where the pinned row meets the pinned column.
const Z_LANE = 1;
const Z_AXIS_BAND = 2;
const Z_AXIS_TICK = 3;
const Z_AXIS_CAPTION = 4;

export interface TimelineEpicLaneNodeData {
  epicId: string;
  title: string;
  stage: string;
  /** Prioritization level — display-only on the lane header (compact PriorityBadge). */
  priority: string;
  /** Whether this lane's Epic is the currently-focused item — drives highlight styling. */
  isFocused: boolean;
  /** OR-aggregated across this Epic's Stories (plus its own `stalled`, for `stalled`) — see `deriveEpicRisk`. */
  blocked: boolean;
  stalled: boolean;
  [key: string]: unknown;
}

export type TimelineEpicLaneNodeType = Node<TimelineEpicLaneNodeData, "timeline-epic-lane">;

export interface TimelineStoryNodeData {
  storyId: string;
  epicId: string;
  /** The owning Epic's title — carried on the Story node so the hover preview can name the parent
   * Epic without a separate lookup back into the full timeline data. */
  epicTitle: string;
  title: string;
  stage: string;
  /** Prioritization level — display-only on the Story marker (compact PriorityBadge). */
  priority: string;
  createdAt: string;
  /** Whether this Story is the currently-focused item — drives highlight styling. */
  isFocused: boolean;
  /** This Story's own risk signal — see `deriveStoryRisk`. */
  blocked: boolean;
  stalled: boolean;
  [key: string]: unknown;
}

export type TimelineStoryNodeType = Node<TimelineStoryNodeData, "timeline-story">;

export interface TimelineAxisTickNodeData {
  label: string;
  /** The axis's own caption, left of the ticks, rather than a dated tick. */
  caption?: boolean;
  [key: string]: unknown;
}

export type TimelineAxisTickNodeType = Node<TimelineAxisTickNodeData, "timeline-axis-tick">;

export type TimelineAxisBandNodeType = Node<Record<string, never>, "timeline-axis-band">;

export type TimelineFlowNode =
  | TimelineEpicLaneNodeType
  | TimelineStoryNodeType
  | TimelineAxisTickNodeType
  | TimelineAxisBandNodeType;

/** One Epic's lane in flow coordinates: `height` spans its rows, each a full `TIMELINE_ROW_HEIGHT`, so it includes the 8px clearance below the last tile. */
export interface TimelineLaneExtent {
  epicId: string;
  top: number;
  height: number;
}

export interface TimelineLayoutResult {
  nodes: TimelineFlowNode[];
  edges: Edge[];
  lanes: TimelineLaneExtent[];
}

/** Ascending-`createdAt` sort, tie-broken by ascending Story `id` (UUID string comparison). */
function compareStories(a: TimelineStorySummary, b: TimelineStorySummary): number {
  const ta = new Date(a.createdAt).getTime();
  const tb = new Date(b.createdAt).getTime();
  if (ta !== tb) return ta - tb;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

interface TimeScale {
  scale: (timeMs: number) => number;
  /** The earliest and latest Story `createdAt` (ms); `null` when the response has no Story. */
  range: { min: number; max: number } | null;
}

/** Builds a linear `createdAt` (ms since epoch) -> X scale spanning every Story in the response. */
function buildTimeScale(epics: TimelineEpicSummary[]): TimeScale {
  const allTimes = epics.flatMap((e) => e.stories.map((s) => new Date(s.createdAt).getTime()));
  if (allTimes.length === 0) {
    return { scale: () => TIMELINE_AXIS_ORIGIN_X, range: null };
  }
  const min = Math.min(...allTimes);
  const max = Math.max(...allTimes);
  if (min === max) {
    // A single distinct timestamp across the whole roadmap (one Story, or every Story created in
    // the same instant) — nothing to scale against, so anchor at the axis origin. Row packing
    // still gives each same-timestamp Story in a lane its own row.
    return { scale: () => TIMELINE_AXIS_ORIGIN_X, range: { min, max } };
  }
  return {
    scale: (timeMs: number) => TIMELINE_AXIS_ORIGIN_X + ((timeMs - min) / (max - min)) * TIMELINE_AXIS_WIDTH,
    range: { min, max },
  };
}

const DAY_MS = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MAX_TICKS = 12;

export interface TimelineAxisTick {
  x: number;
  label: string;
}

function dayLabel(ms: number): string {
  const d = new Date(ms);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

function mondays(minMs: number, maxMs: number): number[] {
  const min = new Date(minMs);
  let t = Date.UTC(min.getUTCFullYear(), min.getUTCMonth(), min.getUTCDate());
  if (t < minMs) t += DAY_MS;
  t += ((8 - new Date(t).getUTCDay()) % 7) * DAY_MS;
  const out: number[] = [];
  for (; t <= maxMs; t += 7 * DAY_MS) out.push(t);
  return out;
}

/** `step` 12 yields each 1 January, since it starts from January rather than the range's month. */
function monthStarts(minMs: number, maxMs: number, step: 1 | 12): number[] {
  const min = new Date(minMs);
  const year = min.getUTCFullYear();
  let month = step === 12 ? 0 : min.getUTCMonth();
  if (Date.UTC(year, month, 1) < minMs) month += step;
  const out: number[] = [];
  for (let t = Date.UTC(year, month, 1); t <= maxMs; month += step, t = Date.UTC(year, month, 1)) out.push(t);
  return out;
}

/**
 * UTC calendar ticks across [minMs, maxMs], placed on the same scale as the Stories. UTC, so a tick
 * never moves with the reader's time zone; the axis is when each Story was created, the only date the
 * timeline carries.
 */
export function timelineAxisTicks(minMs: number, maxMs: number, scale: (ms: number) => number): TimelineAxisTick[] {
  const span = maxMs - minMs;
  const monthly = span > 62 * DAY_MS && span <= 3 * 365 * DAY_MS;
  let ticks: { ms: number; label: string }[] = [];
  if (span > 0) {
    if (span <= 62 * DAY_MS) {
      ticks = mondays(minMs, maxMs).map((ms) => {
        const d = new Date(ms);
        return { ms, label: `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}` };
      });
    } else if (monthly) {
      ticks = monthStarts(minMs, maxMs, 1).map((ms) => ({ ms, label: MONTHS[new Date(ms).getUTCMonth()] }));
    } else {
      ticks = monthStarts(minMs, maxMs, 12).map((ms) => ({ ms, label: String(new Date(ms).getUTCFullYear()) }));
    }
  }
  if (ticks.length > MAX_TICKS) {
    const k = Math.ceil(ticks.length / MAX_TICKS);
    ticks = ticks.filter((_, i) => i % k === 0);
  }
  if (monthly) {
    let previousYear: number | null = null;
    ticks = ticks.map((t) => {
      const year = new Date(t.ms).getUTCFullYear();
      const label = year === previousYear ? t.label : `${t.label} ${year}`;
      previousYear = year;
      return { ms: t.ms, label };
    });
  }
  if (ticks.length === 0) return [{ x: scale(minMs), label: dayLabel(minMs) }];
  return ticks.map((t) => ({ x: scale(t.ms), label: t.label }));
}

// Not focusable: the axis is a label, not a stop in the canvas's tab order.
const inert = { selectable: false, focusable: false, draggable: false } as const;

function axisNodes(range: { min: number; max: number }, scale: (ms: number) => number): TimelineAxisTickNodeType[] {
  return [
    {
      id: "axis:caption",
      type: "timeline-axis-tick",
      position: { x: 0, y: TIMELINE_AXIS_Y },
      zIndex: Z_AXIS_CAPTION,
      data: { label: "Created", caption: true },
      ...inert,
    },
    ...timelineAxisTicks(range.min, range.max, scale).map(
      (tick, i): TimelineAxisTickNodeType => ({
        id: `axis:${i}`,
        type: "timeline-axis-tick",
        position: { x: tick.x, y: TIMELINE_AXIS_Y },
        zIndex: Z_AXIS_TICK,
        data: { label: tick.label },
        ...inert,
      }),
    ),
  ];
}

/** Spans the content, x 0 to the last tile's right edge, so the bounds and the fit stay the content's own. */
function axisBandNode(right: number): TimelineAxisBandNodeType {
  return {
    id: "axis:band",
    type: "timeline-axis-band",
    position: { x: 0, y: TIMELINE_AXIS_BAND_TOP },
    width: right,
    height: TIMELINE_AXIS_BAND_HEIGHT,
    zIndex: Z_AXIS_BAND,
    data: {},
    ...inert,
  };
}

/**
 * Computes the Roadmap Timeline View's layout: one horizontal lane per Epic (Y axis, in the
 * order the backend already returns — ascending `createdAt`), with each Epic's Stories plotted
 * along a shared linear time scale (X axis) built from every Story's `createdAt` across the
 * entire response, not just the Stories in that one lane — so two Epics' lanes stay visually
 * comparable against the same axis.
 *
 * A lane packs its Stories, oldest first, into the first row whose last tile ends at least
 * `TIMELINE_TILE_GAP` before theirs, else a new row; the lane is as tall as its rows, and the
 * next lane starts below it.
 *
 * `focus` sets `isFocused: true` on the lane/Story node(s) matching `focus.epicId`/
 * `focus.storyId`, and `false` on every other lane/Story node — defaults to `{}` (nothing focused) so
 * existing callers that don't care about focus don't need to pass anything.
 *
 * Returns ready-to-render `@xyflow/react` nodes — unlike `computeElkLayout`/
 * `computeRoadmapTreeLayout`, which return bare positions for a caller to assemble Nodes from,
 * this is a synchronous, purely arithmetic layout (no async graph solver), so it builds the full
 * `Node`/`Edge` objects directly.
 */
export function computeRoadmapTimelineLayout(
  data: RoadmapTimelineResponse,
  focus: { epicId?: string; storyId?: string } = {},
): TimelineLayoutResult {
  const { scale, range } = buildTimeScale(data.epics);
  const nodes: TimelineFlowNode[] = range ? axisNodes(range, scale) : [];

  const lanes: TimelineLaneExtent[] = [];
  let laneY = 0;
  for (const epic of data.epics) {

    const epicRisk = deriveEpicRisk(epic);
    nodes.push({
      id: epic.id,
      type: "timeline-epic-lane",
      position: { x: 0, y: laneY },
      zIndex: Z_LANE,
      data: {
        epicId: epic.id,
        title: epic.title,
        stage: epic.stage,
        priority: epic.priority,
        isFocused: epic.id === focus.epicId,
        blocked: epicRisk.blocked,
        stalled: epicRisk.stalled,
      },
    });

    const sortedStories = [...epic.stories].sort(compareStories);
    const rowEnds: number[] = [];
    for (const story of sortedStories) {
      const x = scale(new Date(story.createdAt).getTime());
      let row = rowEnds.findIndex((end) => end + TIMELINE_TILE_GAP <= x);
      if (row === -1) row = rowEnds.push(0) - 1;
      rowEnds[row] = x + TIMELINE_STORY_NODE_WIDTH;
      const storyRisk = deriveStoryRisk(story);

      nodes.push({
        id: story.id,
        type: "timeline-story",
        position: { x, y: laneY + row * TIMELINE_ROW_HEIGHT },
        data: {
          storyId: story.id,
          epicId: epic.id,
          epicTitle: epic.title,
          title: story.title,
          stage: story.stage,
          priority: story.priority,
          createdAt: story.createdAt,
          isFocused: story.id === focus.storyId,
          blocked: storyRisk.blocked,
          stalled: storyRisk.stalled,
        },
      });
    }

    const rows = Math.max(1, rowEnds.length);
    lanes.push({ epicId: epic.id, top: laneY, height: rows * TIMELINE_ROW_HEIGHT });
    laneY += TIMELINE_LANE_HEIGHT + (rows - 1) * TIMELINE_ROW_HEIGHT;
  }

  if (range) {
    const lastTileX = Math.max(...nodes.filter((n) => n.type === "timeline-story").map((n) => n.position.x));
    nodes.unshift(axisBandNode(Math.max(TIMELINE_LANE_HEADER_WIDTH, lastTileX + TIMELINE_STORY_NODE_WIDTH)));
  }

  // No dependency/hierarchy edges in this view (a time-scale lane layout, not a
  // graph); every Epic/Story's position on its own lane already conveys the relationship.
  return { nodes, edges: [], lanes };
}
