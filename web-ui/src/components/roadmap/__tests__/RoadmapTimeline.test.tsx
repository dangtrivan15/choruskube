import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentType } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";
import { TIMELINE_AXIS_ORIGIN_X, TIMELINE_LANE_HEIGHT } from "@/lib/timelineLayout";
import { flowFitPadding } from "@/lib/dagViewport";
import { installInputModality } from "@/lib/inputModality";
import { VIEWPORT_DURATION_MS, VIEWPORT_EASE } from "@/lib/motion";

// Input modality is module state, recorded only once installed; the pan reads it.
installInputModality();

// setCenter is asserted against directly, so it lives outside the mock factory (vi.mock's factory
// runs before module-scope `const`s in this file are initialized, but a `vi.fn()` captured by
// reference inside the factory and reset in beforeEach works the same way RoadmapGraph.test.tsx's
// mock captures onNodeClick/onPaneClick from the real component's props).
const setCenterMock = vi.fn();
const fitViewMock = vi.fn();
// The latest props the flow and its pieces received.
const flowProbe = vi.hoisted(() => ({
  flow: null as Record<string, unknown> | null,
  controls: null as Record<string, unknown> | null,
  background: vi.fn(),
}));

// Mock @xyflow/react for the same reason RoadmapGraph.test.tsx does (real ReactFlow's d3-zoom/
// d3-drag pointer handlers crash happy-dom) — this mock renders our own node components directly
// (unmocked) inside plain clickable divs, so RoadmapTimeline's own onNodeClick/focus-centering
// logic all still executes for real, and fires `onInit` with a stub instance so the pan-to-focus
// effect has something to call `setCenter` on.
vi.mock("@xyflow/react", async () => {
  const react = await import("react");
  return {
    ReactFlow: (props: {
      nodes: { id: string; type: string; data: unknown }[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown }>>;
      onNodeClick?: (event: unknown, node: { id: string; type: string; data: unknown }) => void;
      onInit?: (instance: { setCenter: typeof setCenterMock; fitView: typeof fitViewMock }) => void;
      children?: React.ReactNode;
    }) => {
      flowProbe.flow = props;
      const { nodes, nodeTypes, onNodeClick, onInit, children } = props;
      react.useEffect(() => {
        onInit?.({ setCenter: setCenterMock, fitView: fitViewMock });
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
          {children}
        </div>
      );
    },
    Controls: (props: Record<string, unknown>) => {
      flowProbe.controls = props;
      return null;
    },
    Background: (props: Record<string, unknown>) => {
      flowProbe.background(props);
      return null;
    },
  };
});

import RoadmapTimeline, { TIMELINE_COMPACT_VIEWPORT } from "@/components/roadmap/RoadmapTimeline";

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
  setCenterMock.mockReset();
  fitViewMock.mockReset();
  flowProbe.background.mockReset();
  flowProbe.flow = null;
  flowProbe.controls = null;
  fireEvent.pointerDown(document);
});

const EASED = { duration: VIEWPORT_DURATION_MS, ease: VIEWPORT_EASE };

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
    expect(setCenterMock).toHaveBeenCalledWith(TIMELINE_AXIS_ORIGIN_X, 0, { zoom: 1, ...EASED });
  });

  it("centers on the focused Epic's lane when only an epicId is focused (no Story)", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [makeEpic({ id: "epic-1" }), makeEpic({ id: "epic-2" })],
    };
    renderWithProviders(<RoadmapTimeline data={data} focusedEpicId="epic-2" />);

    expect(setCenterMock).toHaveBeenCalledWith(0, TIMELINE_LANE_HEIGHT, { zoom: 1, ...EASED });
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

  describe("viewport", () => {
    const oneStory = (): RoadmapTimelineResponse => ({
      epics: [makeEpic({ id: "epic-1", stories: [makeStory({ id: "story-1", epicId: "epic-1" })] })],
    });

    it("the pan brings the item's start into the space left of the panel", () => {
      renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" insetRight={358} />,
      );

      expect(setCenterMock).toHaveBeenCalledWith(TIMELINE_AXIS_ORIGIN_X + 179, 0, { zoom: 1, ...EASED });
    });

    it("a keyboard activation moves the view at once", async () => {
      function Harness() {
        const [focus, setFocus] = useState<{ epicId: string; storyId?: string } | null>(null);
        return (
          <RoadmapTimeline
            data={oneStory()}
            focusedEpicId={focus?.epicId}
            focusedStoryId={focus?.storyId}
            onFocusChange={(epicId, storyId) => setFocus({ epicId, storyId })}
          />
        );
      }
      renderWithProviders(<Harness />);
      const user = userEvent.setup();

      screen.getByTestId("roadmap-timeline-epic-lane").focus();
      await user.keyboard("{Enter}");

      await waitFor(() => expect(setCenterMock).toHaveBeenCalledTimes(1));
      expect(setCenterMock).toHaveBeenLastCalledWith(0, 0, { zoom: 1, duration: 0, ease: VIEWPORT_EASE });
    });

    it("a live update does not move the view", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      expect(setCenterMock).toHaveBeenCalledTimes(1);

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);
      expect(setCenterMock).toHaveBeenCalledTimes(1);
    });

    it("(guard: a cleared focus forgets the item it centred) clearing the focus and choosing the same item again centres it again", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />,
      );
      rerender(<RoadmapTimeline data={oneStory()} />);
      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" focusedStoryId="story-1" />);

      expect(setCenterMock).toHaveBeenCalledTimes(2);
    });

    it("the fit never zooms past 100% and leaves the panel's side clear", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      const options = { padding: flowFitPadding(358), maxZoom: 1 };
      expect(flowProbe.flow).toMatchObject({ fitView: true, fitViewOptions: options, minZoom: 0.1, maxZoom: 2 });
      expect(flowProbe.flow).not.toHaveProperty("defaultViewport", TIMELINE_COMPACT_VIEWPORT);
      expect(flowProbe.controls?.fitViewOptions).toEqual(options);
    });

    it("hiding the panel refits the roadmap when nothing is focused", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);
      expect(fitViewMock).not.toHaveBeenCalled();

      rerender(<RoadmapTimeline data={oneStory()} insetRight={0} />);

      expect(fitViewMock).toHaveBeenCalledTimes(1);
      expect(fitViewMock).toHaveBeenCalledWith({ padding: flowFitPadding(0), maxZoom: 1, ...EASED });
    });

    it("a refit the caller asks not to animate is instant", () => {
      const { rerender } = renderWithProviders(<RoadmapTimeline data={oneStory()} insetRight={358} />);

      rerender(<RoadmapTimeline data={oneStory()} insetRight={0} animateRefit={false} />);

      expect(fitViewMock).toHaveBeenCalledWith({ padding: flowFitPadding(0), maxZoom: 1, duration: 0, ease: VIEWPORT_EASE });
    });

    it("(guard: a focused item keeps its place) a panel change with something focused does not refit", () => {
      const { rerender } = renderWithProviders(
        <RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" insetRight={0} />,
      );

      rerender(<RoadmapTimeline data={oneStory()} focusedEpicId="epic-1" insetRight={358} />);

      expect(fitViewMock).not.toHaveBeenCalled();
    });

    it("on a phone the timeline starts readable at its top-left", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} compact />);

      expect(flowProbe.flow).toMatchObject({ fitView: false, defaultViewport: TIMELINE_COMPACT_VIEWPORT });
      expect(TIMELINE_COMPACT_VIEWPORT).toEqual({ x: 16, y: 56, zoom: 0.9 });
    });

    it("the canvas draws no dot grid", () => {
      renderWithProviders(<RoadmapTimeline data={oneStory()} />);

      expect(flowProbe.background).not.toHaveBeenCalled();
    });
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
