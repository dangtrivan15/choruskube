import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";
import { TIMELINE_AXIS_ORIGIN_X, TIMELINE_LANE_HEIGHT } from "@/lib/timelineLayout";

// setCenter is asserted against directly, so it lives outside the mock factory (vi.mock's factory
// runs before module-scope `const`s in this file are initialized, but a `vi.fn()` captured by
// reference inside the factory and reset in beforeEach works the same way RoadmapGraph.test.tsx's
// mock captures onNodeClick/onPaneClick from the real component's props).
const setCenterMock = vi.fn();

// Mock @xyflow/react for the same reason RoadmapGraph.test.tsx does (real ReactFlow's d3-zoom/
// d3-drag pointer handlers crash happy-dom) — this mock renders our own node components directly
// (unmocked) inside plain clickable divs, so RoadmapTimeline's own onNodeClick/focus-centering
// logic all still executes for real, and fires `onInit` with a stub instance so the pan-to-focus
// effect has something to call `setCenter` on.
vi.mock("@xyflow/react", async () => {
  const react = await import("react");
  return {
    ReactFlow: ({
      nodes,
      nodeTypes,
      onNodeClick,
      onInit,
    }: {
      nodes: { id: string; type: string; data: unknown }[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown }>>;
      onNodeClick?: (event: unknown, node: { id: string; type: string; data: unknown }) => void;
      onInit?: (instance: { setCenter: typeof setCenterMock }) => void;
    }) => {
      react.useEffect(() => {
        onInit?.({ setCenter: setCenterMock });
      }, [onInit]);
      return (
        <div data-testid="mock-react-flow-pane">
          {nodes.map((n) => {
            const Comp = nodeTypes[n.type];
            return (
              <div key={n.id} data-testid={`mock-node-${n.id}`} onClick={(e) => onNodeClick?.(e, n)}>
                <Comp id={n.id} data={n.data} />
              </div>
            );
          })}
        </div>
      );
    },
    Controls: () => null,
    Background: () => null,
  };
});

import RoadmapTimeline from "@/components/roadmap/RoadmapTimeline";

function makeStory(overrides: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id: "story-1",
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

beforeEach(() => {
  setCenterMock.mockClear();
});

describe("RoadmapTimeline", () => {
  it("clicking an Epic lane node calls onFocusChange with just the epicId", async () => {
    const onFocusChange = vi.fn();
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("mock-node-epic-1"));

    expect(onFocusChange).toHaveBeenCalledWith("epic-1");
    expect(onFocusChange).toHaveBeenCalledTimes(1);
  });

  it("clicking a Story node calls onFocusChange with the epic id and story id", async () => {
    const onFocusChange = vi.fn();
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    };
    renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("mock-node-story-1"));

    expect(onFocusChange).toHaveBeenCalledWith("epic-1", "story-1");
  });

  it("does not throw when a node is clicked and no onFocusChange is provided", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} />);
    const user = userEvent.setup();

    await expect(user.click(screen.getByTestId("mock-node-epic-1"))).resolves.not.toThrow();
  });

  describe("keyboard activation", () => {
    it("pressing Enter on a focused Epic lane node invokes onFocusChange with just the epicId, same as a click", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Enter}");

      // waitFor (not a bare synchronous assertion) so the hover-preview Tooltip's own
      // focus-triggered open state — an unrelated async update — has a chance to flush first.
      await waitFor(() => expect(onFocusChange).toHaveBeenCalledWith("epic-1"));
      expect(onFocusChange).toHaveBeenCalledTimes(1);
    });

    it("pressing Space on a focused Story node invokes onFocusChange with the epic id and story id, same as a click", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = {
        epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
      };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-story-node").focus();
      await user.keyboard(" ");

      await waitFor(() => expect(onFocusChange).toHaveBeenCalledWith("epic-1", "story-1"));
    });

    it("does not throw when a node is keyboard-activated and no onFocusChange is provided", async () => {
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await expect(user.keyboard("{Enter}")).resolves.not.toThrow();
    });

    it("ignores keys other than Enter/Space", async () => {
      const onFocusChange = vi.fn();
      const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
      renderWithProviders(<RoadmapTimeline data={data} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Tab}");

      expect(onFocusChange).not.toHaveBeenCalled();
    });
  });

  it("centers on the focused Story node's position once the instance is ready", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-1" focusedStoryId="story-1" />);

    // Single Story in the whole response ⇒ buildTimeScale anchors it at the axis origin (no time
    // range to scale against); lane index 0 ⇒ y=0.
    expect(setCenterMock).toHaveBeenCalledWith(TIMELINE_AXIS_ORIGIN_X, 0, { zoom: 1, duration: 400 });
  });

  it("centers on the focused Epic's lane when only an epicId is focused (no Story)", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1" }), makeEpic({ id: "epic-2" })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-2" />);

    expect(setCenterMock).toHaveBeenCalledWith(0, TIMELINE_LANE_HEIGHT, { zoom: 1, duration: 400 });
  });

  it("does not call setCenter when the focused id isn't present in the current layout", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-does-not-exist" />);

    expect(setCenterMock).not.toHaveBeenCalled();
  });

  it("does not call setCenter when nothing is focused", async () => {
    const data: RoadmapTimelineResponse = { epics: [makeEpic({ id: "epic-1" })] };
    renderWithProviders(<RoadmapTimeline data={data} />);

    expect(setCenterMock).not.toHaveBeenCalled();
  });

  describe("blocked/stalled risk badges", () => {
    it("shows the blocked badge and data-risk=blocked for a blocked Story, no stalled badge", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: false })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-stalled-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "blocked");
    });

    it("shows the stalled badge and data-risk=stalled for a stalled Story, no blocked badge", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "READY", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge")).toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-blocked-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "stalled");
    });

    it("shows both badges and data-risk=blocked-stalled for a Story that is both", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "blocked-stalled");
    });

    it("shows neither badge and data-risk=none for an on-track Story", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stories: [makeStory({ id: "story-1", readiness: "READY", stalled: false })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.queryByTestId("roadmap-timeline-story-blocked-badge")).not.toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-timeline-story-stalled-badge")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-story-node")).toHaveAttribute("data-risk", "none");
    });

    it("aggregates risk onto the Epic lane node from its Stories", () => {
      const data: RoadmapTimelineResponse = {
        epics: [
          makeEpic({
            id: "epic-1",
            stalled: false,
            stories: [makeStory({ id: "story-1", readiness: "BLOCKED", stalled: true })],
          }),
        ],
      };
      renderWithProviders(<RoadmapTimeline data={data} />);

      expect(screen.getByTestId("roadmap-timeline-epic-blocked-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-epic-stalled-badge")).toBeInTheDocument();
      expect(screen.getByTestId("roadmap-timeline-epic-lane")).toHaveAttribute("data-risk", "blocked-stalled");
    });
  });

  describe("axis", () => {
    function monthApart(): RoadmapTimelineResponse {
      return {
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
    }

    it("the axis renders a caption and its ticks", () => {
      renderWithProviders(<RoadmapTimeline data={monthApart()} />);

      expect(screen.getByTestId("roadmap-timeline-axis-caption")).toHaveTextContent("Created");
      expect(screen.getAllByTestId("roadmap-timeline-axis-tick").length).toBeGreaterThanOrEqual(1);
    });

    it("(guard: a tick never reaches the lane or Story branch) clicking a tick focuses nothing", async () => {
      const onFocusChange = vi.fn();
      renderWithProviders(<RoadmapTimeline data={monthApart()} onFocusChange={onFocusChange} />);
      const user = userEvent.setup();

      const tick = screen.getAllByTestId("roadmap-timeline-axis-tick")[0];
      await user.click(tick.closest<HTMLElement>('[data-testid^="mock-node-"]')!);
      await user.click(screen.getByTestId("roadmap-timeline-axis-caption"));

      expect(onFocusChange).not.toHaveBeenCalled();
    });
  });

  describe("tiles", () => {
    function blockedBacklog(): RoadmapTimelineResponse {
      return {
        epics: [
          makeEpic({
            id: "epic-1",
            title: "Payments Overhaul",
            stage: "in_progress",
            stories: [
              makeStory({ id: "story-1", epicId: "epic-1", title: "Add refund flow", readiness: "BLOCKED", stalled: true }),
            ],
          }),
        ],
      };
    }

    it("a tile is a tint with a 1px edge in its own tone, and one tooltip", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} />);
      const lane = screen.getByTestId("roadmap-timeline-epic-lane");
      const marker = screen.getByTestId("roadmap-timeline-story-node");

      for (const [tile, fill, edge] of [
        [lane, "bg-tint-status-info", "border-status-info"],
        [marker, "bg-well", "border-status-neutral"],
      ] as const) {
        expect(tile).not.toHaveAttribute("title");
        expect(tile).toHaveClass(fill, "border", edge);
        expect(tile).not.toHaveClass("border-2", "shadow-sm");
        expect([...tile.classList].filter((c) => c.startsWith("border"))).toEqual(["border", edge]);
        expect([...tile.classList].filter((c) => c.includes("/"))).toEqual([]);
      }
    });

    it("a focused tile rings in iris offset in the canvas tone", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} focusedEpicId="epic-1" focusedStoryId="story-1" />);

      for (const tile of [screen.getByTestId("roadmap-timeline-epic-lane"), screen.getByTestId("roadmap-timeline-story-node")]) {
        expect(tile).toHaveClass("ring-2", "ring-ring", "ring-offset-2", "ring-offset-card");
        expect(tile).not.toHaveClass("ring-offset-1");
      }
    });

    it("a tile's badges share their own row under the title", () => {
      renderWithProviders(<RoadmapTimeline data={blockedBacklog()} />);

      const marker = screen.getByTestId("roadmap-timeline-story-node");
      const priority = screen.getByTestId("roadmap-timeline-story-priority-badge");
      const row = priority.parentElement;
      expect(screen.getByTestId("roadmap-timeline-story-blocked-badge").parentElement).toBe(row);
      expect(screen.getByTestId("roadmap-timeline-story-stalled-badge").parentElement).toBe(row);
      const title = marker.querySelector("span.truncate")!;
      expect(title).toHaveTextContent("Add refund flow");
      expect(title.parentElement).not.toBe(row);
      expect(row).not.toBe(marker);

      const laneRow = screen.getByTestId("roadmap-timeline-epic-priority-badge").parentElement;
      expect(screen.getByTestId("roadmap-timeline-epic-blocked-badge").parentElement).toBe(laneRow);
      expect(laneRow).not.toBe(screen.getByTestId("roadmap-timeline-epic-lane"));
    });
  });
});
