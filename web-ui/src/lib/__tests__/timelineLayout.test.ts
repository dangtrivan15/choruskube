import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  computeRoadmapTimelineLayout,
  timelineAxisTicks,
  TIMELINE_AXIS_BAND_HEIGHT,
  TIMELINE_AXIS_BAND_TOP,
  TIMELINE_AXIS_Y,
  TIMELINE_LANE_HEIGHT,
  TIMELINE_STORY_NODE_WIDTH,
  type TimelineAxisBandNodeType,
  type TimelineAxisTickNodeType,
  type TimelineEpicLaneNodeType,
  type TimelineFlowNode,
  type TimelineStoryNodeType,
} from "../timelineLayout";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "../types";

function makeStory(overrides: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    epicId: "epic-1",
    title: "Story",
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readiness: "READY",
    stalled: false,
    ...overrides,
  };
}

function makeEpic(overrides: Partial<TimelineEpicSummary> = {}): TimelineEpicSummary {
  return {
    id: "epic-1",
    title: "Epic",
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    stories: [],
    stalled: false,
    milestone: null,
    ...overrides,
  };
}

function isStoryNode(node: { type?: string }): node is TimelineStoryNodeType {
  return node.type === "timeline-story";
}

function isEpicLaneNode(node: { type?: string }): node is TimelineEpicLaneNodeType {
  return node.type === "timeline-epic-lane";
}

function isAxisNode(node: { type?: string }): node is TimelineAxisTickNodeType {
  return node.type === "timeline-axis-tick";
}

function isAxisBandNode(node: { type?: string }): node is TimelineAxisBandNodeType {
  return node.type === "timeline-axis-band";
}

describe("computeRoadmapTimelineLayout", () => {
  it("single Epic with a single Story produces one lane node and one positioned Story node", () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    };

    const { nodes, edges } = computeRoadmapTimelineLayout(data);

    const laneNodes = nodes.filter(isEpicLaneNode);
    const storyNodes = nodes.filter(isStoryNode);
    expect(laneNodes).toHaveLength(1);
    expect(laneNodes[0].id).toBe("epic-1");
    expect(storyNodes).toHaveLength(1);
    expect(storyNodes[0].id).toBe("story-1");
    expect(storyNodes[0].position).toEqual(expect.objectContaining({ x: expect.any(Number), y: expect.any(Number) }));
    expect(edges).toEqual([]);
  });

  it("an Epic with zero Stories produces a lane with no Story nodes", () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1", stories: [] })] };

    const { nodes } = computeRoadmapTimelineLayout(data);

    expect(nodes.filter(isEpicLaneNode)).toHaveLength(1);
    expect(nodes.filter(isStoryNode)).toHaveLength(0);
  });

  it("two Stories sharing an identical createdAt in the same lane get distinct, non-overlapping X positions", () => {
    const sameTimestamp = "2026-04-01T00:00:00Z";
    const data: RoadmapTimelineResponse = {
      epics: [
        makeEpic({
          id: "epic-1",
          stories: [
            makeStory({ id: "aaaaaaaa-0000-0000-0000-000000000001", createdAt: sameTimestamp }),
            makeStory({ id: "bbbbbbbb-0000-0000-0000-000000000002", createdAt: sameTimestamp }),
          ],
        }),
      ],
    };

    const { nodes } = computeRoadmapTimelineLayout(data);
    const storyNodes = nodes.filter(isStoryNode);

    expect(storyNodes).toHaveLength(2);
    const xs = storyNodes.map((n) => n.position.x);
    expect(new Set(xs).size).toBe(2);
    // Ascending-id tie-break: the lexicographically smaller UUID resolves first (leftmost).
    const sortedById = [...storyNodes].sort((a, b) => (a.id < b.id ? -1 : 1));
    expect(sortedById[0].position.x).toBeLessThan(sortedById[1].position.x);
  });

  it("Stories within a lane are ordered left-to-right by ascending createdAt", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        makeEpic({
          id: "epic-1",
          stories: [
            makeStory({ id: "story-newest", title: "Newest", createdAt: "2026-04-03T00:00:00Z" }),
            makeStory({ id: "story-oldest", title: "Oldest", createdAt: "2026-04-01T00:00:00Z" }),
            makeStory({ id: "story-middle", title: "Middle", createdAt: "2026-04-02T00:00:00Z" }),
          ],
        }),
      ],
    };

    const { nodes } = computeRoadmapTimelineLayout(data);
    const storyNodes = nodes.filter(isStoryNode);

    const byId = new Map(storyNodes.map((n) => [n.id, n.position.x]));
    expect(byId.get("story-oldest")!).toBeLessThan(byId.get("story-middle")!);
    expect(byId.get("story-middle")!).toBeLessThan(byId.get("story-newest")!);
  });

  it("places each Epic's lane on its own row, TIMELINE_LANE_HEIGHT apart, in response order", () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [] }), makeEpic({ id: "epic-2", stories: [] })],
    };

    const { nodes } = computeRoadmapTimelineLayout(data);
    const laneNodes = nodes.filter(isEpicLaneNode);

    const epic1 = laneNodes.find((n) => n.id === "epic-1")!;
    const epic2 = laneNodes.find((n) => n.id === "epic-2")!;
    expect(epic2.position.y - epic1.position.y).toBe(TIMELINE_LANE_HEIGHT);
  });

  it("every lane header is drawn above every Story tile, so a pinned header covers the tiles passing under it", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] }),
        makeEpic({ id: "epic-2", stories: [makeStory({ id: "story-2", epicId: "epic-2" })] }),
      ],
    };

    const { nodes } = computeRoadmapTimelineLayout(data);
    const lowestHeader = Math.min(...nodes.filter(isEpicLaneNode).map((n) => n.zIndex ?? 0));
    const highestTile = Math.max(...nodes.filter(isStoryNode).map((n) => n.zIndex ?? 0));

    expect(lowestHeader).toBeGreaterThan(highestTile);
  });

  it("the axis band covers the axis row and the stacking runs tiles, headers, band, ticks, then the caption", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        makeEpic({
          id: "epic-1",
          stories: [
            makeStory({ id: "story-1", epicId: "epic-1", createdAt: "2026-04-01T00:00:00Z" }),
            makeStory({ id: "story-2", epicId: "epic-1", createdAt: "2026-05-01T00:00:00Z" }),
          ],
        }),
      ],
    };

    const { nodes } = computeRoadmapTimelineLayout(data);
    const z = (pick: (n: TimelineFlowNode) => boolean) => nodes.filter(pick).map((n) => n.zIndex ?? 0);
    const tiles = z(isStoryNode);
    const headers = z(isEpicLaneNode);
    const bands = nodes.filter(isAxisBandNode);
    const ticks = z((n) => isAxisNode(n) && !n.data.caption);
    const caption = z((n) => isAxisNode(n) && !!n.data.caption);

    expect(bands).toHaveLength(1);
    const lastTile = Math.max(...nodes.filter(isStoryNode).map((n) => n.position.x)) + TIMELINE_STORY_NODE_WIDTH;
    expect(bands[0]).toMatchObject({
      position: { x: 0, y: TIMELINE_AXIS_BAND_TOP },
      width: lastTile,
      height: TIMELINE_AXIS_BAND_HEIGHT,
      focusable: false,
      selectable: false,
      draggable: false,
    });
    // It holds the ticks and the caption and ends above the first lane.
    expect(TIMELINE_AXIS_BAND_TOP).toBeLessThan(TIMELINE_AXIS_Y);
    expect(TIMELINE_AXIS_BAND_TOP + TIMELINE_AXIS_BAND_HEIGHT).toBeLessThan(0);
    expect(Math.max(...headers)).toBeLessThan(bands[0].zIndex!);
    expect(Math.max(...tiles)).toBeLessThan(Math.min(...headers));
    expect(bands[0].zIndex!).toBeLessThan(Math.min(...ticks));
    expect(Math.max(...ticks)).toBeLessThan(Math.min(...caption));
  });

  it("an empty roadmap produces no nodes and no edges", () => {
    const { nodes, edges } = computeRoadmapTimelineLayout({ epics: [] });

    expect(nodes).toEqual([]);
    expect(edges).toEqual([]);
  });

  describe("blocked/stalled risk data", () => {
    it("carries a Story's own readiness/stalled straight through to its node data", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [
              makeStory({ id: "story-blocked", readiness: "BLOCKED", stalled: false }),
              makeStory({ id: "story-stalled", readiness: "READY", stalled: true }),
              makeStory({ id: "story-fine", readiness: "READY", stalled: false }),
            ],
          }),
        ],
      };

      const { nodes } = computeRoadmapTimelineLayout(data);
      const storyNodes = nodes.filter(isStoryNode);
      const byId = new Map(storyNodes.map((n) => [n.id, n.data]));

      expect(byId.get("story-blocked")).toEqual(expect.objectContaining({ blocked: true, stalled: false }));
      expect(byId.get("story-stalled")).toEqual(expect.objectContaining({ blocked: false, stalled: true }));
      expect(byId.get("story-fine")).toEqual(expect.objectContaining({ blocked: false, stalled: false }));
    });

    it("aggregates an Epic lane's blocked/stalled via OR across its Stories, plus its own stalled", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-with-blocked-story",
            stalled: false,
            stories: [makeStory({ id: "s1", readiness: "BLOCKED", stalled: false })],
          }),
          makeEpic({
            id: "epic-with-stalled-story",
            stalled: false,
            stories: [makeStory({ id: "s2", readiness: "READY", stalled: true })],
          }),
          makeEpic({
            id: "epic-itself-stalled",
            stalled: true,
            stories: [makeStory({ id: "s3", readiness: "READY", stalled: false })],
          }),
          makeEpic({ id: "epic-clean", stalled: false, stories: [makeStory({ id: "s4" })] }),
        ],
      };

      const { nodes } = computeRoadmapTimelineLayout(data);
      const laneNodes = nodes.filter(isEpicLaneNode);
      const byId = new Map(laneNodes.map((n) => [n.id, n.data]));

      expect(byId.get("epic-with-blocked-story")).toEqual(expect.objectContaining({ blocked: true, stalled: false }));
      expect(byId.get("epic-with-stalled-story")).toEqual(expect.objectContaining({ blocked: false, stalled: true }));
      expect(byId.get("epic-itself-stalled")).toEqual(expect.objectContaining({ blocked: false, stalled: true }));
      expect(byId.get("epic-clean")).toEqual(expect.objectContaining({ blocked: false, stalled: false }));
    });
  });

  describe("epicTitle", () => {
    it("populates each Story node's data.epicTitle with its parent Epic's title", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            title: "Payments Overhaul",
            stories: [makeStory({ id: "story-1", epicId: "epic-1" })],
          }),
          makeEpic({
            id: "epic-2",
            title: "Search Revamp",
            stories: [makeStory({ id: "story-2", epicId: "epic-2" })],
          }),
        ],
      };

      const { nodes } = computeRoadmapTimelineLayout(data);
      const storyNodes = nodes.filter(isStoryNode);
      const byId = new Map(storyNodes.map((n) => [n.id, n.data.epicTitle]));

      expect(byId.get("story-1")).toBe("Payments Overhaul");
      expect(byId.get("story-2")).toBe("Search Revamp");
    });

    it("an empty Epic (no Stories) still lays out with just its lane node", () => {
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1", title: "Empty Epic", stories: [] })] };

      const { nodes } = computeRoadmapTimelineLayout(data);

      expect(nodes.filter(isEpicLaneNode)).toHaveLength(1);
      expect(nodes.filter(isStoryNode)).toHaveLength(0);
    });
  });

  describe("focus", () => {
    function twoEpicData(): RoadmapTimelineResponse {
      return {
        epics: [
          makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] }),
          makeEpic({ id: "epic-2", stories: [makeStory({ id: "story-2", epicId: "epic-2" })] }),
        ],
      };
    }

    it("sets isFocused: true on exactly the matching lane node and false on all others", () => {
      const { nodes } = computeRoadmapTimelineLayout(twoEpicData(), { epicId: "epic-1" });
      const laneNodes = nodes.filter(isEpicLaneNode);

      expect(laneNodes.find((n) => n.id === "epic-1")!.data.isFocused).toBe(true);
      expect(laneNodes.find((n) => n.id === "epic-2")!.data.isFocused).toBe(false);
    });

    it("sets isFocused: true on exactly the matching story node", () => {
      const { nodes } = computeRoadmapTimelineLayout(twoEpicData(), {
        epicId: "epic-1",
        storyId: "story-1",
      });
      const storyNodes = nodes.filter(isStoryNode);

      expect(storyNodes.find((n) => n.id === "story-1")!.data.isFocused).toBe(true);
      expect(storyNodes.find((n) => n.id === "story-2")!.data.isFocused).toBe(false);
    });

    it("leaves every node isFocused: false when focus is non-matching or absent", () => {
      const tiles = (nodes: TimelineFlowNode[]) =>
        nodes.filter((n): n is TimelineEpicLaneNodeType | TimelineStoryNodeType => isEpicLaneNode(n) || isStoryNode(n));
      const noFocus = computeRoadmapTimelineLayout(twoEpicData());
      expect(tiles(noFocus.nodes)).toHaveLength(4);
      expect(tiles(noFocus.nodes).every((n) => n.data.isFocused === false)).toBe(true);

      const nonMatching = computeRoadmapTimelineLayout(twoEpicData(), {
        epicId: "epic-does-not-exist",
        storyId: "story-does-not-exist",
      });
      expect(tiles(nonMatching.nodes).every((n) => n.data.isFocused === false)).toBe(true);
    });
  });

  describe("axis", () => {
    it("a roadmap with Stories gets a Created caption and dated ticks above its lanes", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [
              makeStory({ id: "story-first", createdAt: "2026-03-02T00:00:00Z" }),
              makeStory({ id: "story-last", createdAt: "2026-04-13T00:00:00Z" }),
            ],
          }),
        ],
      };

      const { nodes } = computeRoadmapTimelineLayout(data);
      const axis = nodes.filter(isAxisNode);
      const caption = axis.find((n) => n.id === "axis:caption");
      expect(caption).toMatchObject({
        data: { label: "Created", caption: true },
        focusable: false,
        selectable: false,
        draggable: false,
      });
      const ticks = axis.filter((n) => n.id !== "axis:caption");
      expect(ticks.length).toBeGreaterThanOrEqual(1);
      for (const n of axis) expect(n.position.y).toBe(TIMELINE_AXIS_Y);
      expect(ticks.every((n) => n.focusable === false && n.selectable === false)).toBe(true);

      // Both Stories fall on a Monday, so the first and last ticks sit exactly where they are plotted.
      const stories = new Map(nodes.filter(isStoryNode).map((n) => [n.id, n.position.x]));
      expect(ticks[0].position.x).toBe(stories.get("story-first"));
      expect(ticks[ticks.length - 1].position.x).toBe(stories.get("story-last"));
      expect(ticks[0].data.label).toBe("Mar 2");
    });

    it("an Epic with no Stories in a roadmap that has some still gets the axis", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] }),
          makeEpic({ id: "epic-2", stories: [] }),
        ],
      };

      const { nodes } = computeRoadmapTimelineLayout(data);

      expect(nodes.filter((n) => n.id === "axis:caption")).toHaveLength(1);
      expect(nodes.filter(isEpicLaneNode)).toHaveLength(2);
    });
  });
});

describe("timelineAxisTicks", () => {
  const identity = (ms: number) => ms;

  // West of UTC, a UTC midnight is the previous local day, so a local-time read moves every tick.
  let savedTz: string | undefined;
  beforeAll(() => {
    savedTz = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
  });
  afterAll(() => {
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  });

  it("(guard: the zone pin takes effect) runs west of UTC, where a UTC Monday is a local Sunday", () => {
    expect(new Date(Date.UTC(2026, 2, 9)).getDay()).toBe(0);
    expect(new Date(Date.UTC(2026, 2, 9)).getUTCDay()).toBe(1);
  });

  it.each([
    [
      "ticks each UTC Monday across two months or less",
      Date.UTC(2026, 2, 4),
      Date.UTC(2026, 2, 25),
      ["Mar 9", "Mar 16", "Mar 23"],
      [Date.UTC(2026, 2, 9), Date.UTC(2026, 2, 16), Date.UTC(2026, 2, 23)],
    ],
    [
      "ticks each UTC 1st, naming the year where it changes",
      Date.UTC(2025, 10, 15),
      Date.UTC(2026, 1, 20),
      ["Dec 2025", "Jan 2026", "Feb"],
      [Date.UTC(2025, 11, 1), Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1)],
    ],
    [
      "ticks each 1 January across more than three years",
      Date.UTC(2020, 5, 1),
      Date.UTC(2026, 5, 1),
      ["2021", "2022", "2023", "2024", "2025", "2026"],
      [2021, 2022, 2023, 2024, 2025, 2026].map((y) => Date.UTC(y, 0, 1)),
    ],
    [
      "names the day of a single instant",
      Date.UTC(2026, 2, 4),
      Date.UTC(2026, 2, 4),
      ["Mar 4, 2026"],
      [Date.UTC(2026, 2, 4)],
    ],
    [
      "names the first day when no tick falls in the range",
      Date.UTC(2026, 2, 3),
      Date.UTC(2026, 2, 5),
      ["Mar 3, 2026"],
      [Date.UTC(2026, 2, 3)],
    ],
    [
      "ticks a range that opens at a UTC Monday's midnight from that Monday",
      Date.UTC(2026, 2, 2),
      Date.UTC(2026, 2, 16),
      ["Mar 2", "Mar 9", "Mar 16"],
      [Date.UTC(2026, 2, 2), Date.UTC(2026, 2, 9), Date.UTC(2026, 2, 16)],
    ],
    [
      "ticks a range that opens at a UTC 1st's midnight from that month",
      Date.UTC(2025, 11, 1),
      Date.UTC(2026, 2, 1),
      ["Dec 2025", "Jan 2026", "Feb", "Mar"],
      [Date.UTC(2025, 11, 1), Date.UTC(2026, 0, 1), Date.UTC(2026, 1, 1), Date.UTC(2026, 2, 1)],
    ],
  ])("%s", (_title, min, max, labels, xs) => {
    const ticks = timelineAxisTicks(min, max, identity);
    expect(ticks.map((t) => t.label)).toEqual(labels);
    expect(ticks.map((t) => t.x)).toEqual(xs);
  });

  it("thins more than twelve ticks to every k-th, keeping the year on the first of each year", () => {
    const ticks = timelineAxisTicks(Date.UTC(2024, 0, 15), Date.UTC(2026, 11, 20), identity);
    expect(ticks).toHaveLength(12);
    expect(ticks[0].label).toBe("Feb 2024");
    expect(ticks[1].label).toBe("May");
    expect(ticks[4].label).toBe("Feb 2025");
    expect(ticks[4].x).toBe(Date.UTC(2025, 1, 1));
  });

  it("places each tick on the scale it is given", () => {
    const scale = (ms: number) => ms / 1000 + 7;
    const ticks = timelineAxisTicks(Date.UTC(2026, 2, 4), Date.UTC(2026, 2, 25), scale);
    expect(ticks.map((t) => t.x)).toEqual([9, 16, 23].map((d) => scale(Date.UTC(2026, 2, d))));
  });
});
