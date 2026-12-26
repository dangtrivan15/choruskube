import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { renderWithProviders } from "@/__tests__/test-utils";
import type { ExternalBlockerRef, RoadmapGraphSnapshot, TaskResponse } from "@/lib/types";
import { flowFitPadding, PAD } from "@/lib/dagViewport";
import { installInputModality } from "@/lib/inputModality";
import { VIEWPORT_DURATION_MS, VIEWPORT_EASE } from "@/lib/motion";

// Input modality is module state, recorded only once installed; the reveal reads it.
installInputModality();

// The latest props each canvas piece received, so a test can check what RoadmapGraph hands them,
// and the store the canvas reads: a 1216×570 pane at 100%.
const flowProbe = vi.hoisted(() => ({
  flow: null as Record<string, unknown> | null,
  controls: null as Record<string, unknown> | null,
  controller: null as Record<string, unknown> | null,
  background: vi.fn(),
  store: { width: 1216, height: 570, transform: [0, 0, 1] as [number, number, number] },
}));
// The canvas's flow helpers, asserted against directly. Referenced only at render time, so they are
// initialised by then although vi.mock's factory is hoisted above them.
const setViewportMock = vi.fn();
const getNodesBoundsMock = vi.fn();

// Mock @xyflow/react — real ReactFlow attaches d3-zoom/d3-drag pointer
// handlers to the pane that crash happy-dom on pointerdown (no window on
// some internal node during nodrag's mousedowned handler). There is no
// existing RTL test for the (structurally identical) RunDag component either,
// for the same reason — DagNode.test.tsx mocks @xyflow/react's Handle for the
// same reason at the node level. This mock renders our own node/edge
// components directly (unmocked) inside plain divs, so RoadmapGraph's own
// filtering/click/collapse logic and RoadmapGraphNode/Edge/DependencyEdge's
// own rendering all still execute for real — only ReactFlow's pan/zoom shell
// is replaced.
vi.mock("@xyflow/react", () => {
  return {
    ReactFlowProvider: ({ children }: { children?: ReactNode }) => children,
    useReactFlow: () => ({ setViewport: setViewportMock, getNodesBounds: getNodesBoundsMock }),
    useStoreApi: () => ({ getState: () => flowProbe.store }),
    ReactFlow: (props: {
      nodes: { id: string; type: string; data: unknown; selected?: boolean }[];
      edges: {
        id: string;
        type: string;
        data: unknown;
        markerEnd?: unknown;
        source: string;
        target: string;
        sourceHandle?: string;
        targetHandle?: string;
      }[];
      nodeTypes: Record<string, ComponentType<{ id: string; data: unknown; selected: boolean }>>;
      edgeTypes: Record<
        string,
        ComponentType<{
          id: string;
          data: unknown;
          markerEnd?: unknown;
          sourceX: number;
          sourceY: number;
          targetX: number;
          targetY: number;
        }>
      >;
      onNodeClick?: (event: unknown, node: { id: string }) => void;
      onPaneClick?: () => void;
      children?: ReactNode;
    }) => {
      flowProbe.flow = props;
      const { nodes, edges, nodeTypes, edgeTypes, onNodeClick, onPaneClick, children } = props;
      return (
        <div data-testid="mock-react-flow-pane" onClick={() => onPaneClick?.()}>
          {nodes.map((n) => {
            const Comp = nodeTypes[n.type];
            return (
              <div
                key={n.id}
                className="react-flow__node"
                data-id={n.id}
                tabIndex={0}
                data-testid={`mock-node-${n.id}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onNodeClick?.(e, n);
                }}
              >
                <Comp id={n.id} data={n.data} selected={n.selected ?? false} />
              </div>
            );
          })}
          {edges.map((e) => {
            const Comp = edgeTypes[e.type];
            return (
              <div
                key={e.id}
                data-testid={`mock-edge-${e.id}`}
                data-source={e.source}
                data-target={e.target}
                data-source-handle={e.sourceHandle}
                data-target-handle={e.targetHandle}
              >
                <Comp
                  id={e.id}
                  data={e.data}
                  markerEnd={e.markerEnd}
                  sourceX={0}
                  sourceY={0}
                  targetX={100}
                  targetY={100}
                />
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
    MarkerType: { ArrowClosed: "arrowclosed" },
    BaseEdge: ({
      id,
      path,
      style,
      markerEnd,
    }: {
      id?: string;
      path: string;
      style?: CSSProperties;
      markerEnd?: unknown;
    }) => (
      <path
        data-testid="mock-base-edge"
        id={id}
        d={path}
        stroke={style?.stroke as string | undefined}
        strokeDasharray={style?.strokeDasharray as string | undefined}
        markerEnd={markerEnd ? "url(#marker)" : undefined}
      />
    ),
    Handle: ({ type, id }: { type: string; id?: string }) => (
      <div data-testid={id ? `handle-${id}` : `handle-${type}`} />
    ),
    Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
  };
});

// The controller reads React Flow's store, which the mock above doesn't provide, and has its own
// unit test. This stub records its props and reports an apply once per key, like the real one.
vi.mock("@/components/runs/DagViewportController", async () => {
  const { useEffect } = await import("react");
  function StubViewportController(props: { resetKey: string; onApplied: (key: string) => void }) {
    flowProbe.controller = props;
    const { resetKey, onApplied } = props;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => onApplied(resetKey), [resetKey]);
    return null;
  }
  return { default: StubViewportController };
});

import RoadmapGraph from "@/components/roadmap/RoadmapGraph";

function makeSnapshot(overrides: Partial<RoadmapGraphSnapshot> = {}): RoadmapGraphSnapshot {
  return {
    epic: {
      id: "epic-1",
      title: "Add dark mode",
      description: "desc",
      motivation: null,
      stage: "in_progress",
      priority: "medium",
      targetDate: null,
      progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 },
      softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
      repos: [],
      createdAt: "2026-04-01T00:00:00Z",
      updatedAt: "2026-04-01T00:00:00Z",
      readyItemCount: 0,
      milestone: null,
    },
    stories: [
      {
        id: "story-1",
        epicId: "epic-1",
        title: "Dark theme toggle",
        description: "desc",
        stage: "backlog",
        priority: "medium",
        targetDate: null,
        readiness: "READY",
        readyTaskCount: 1,
        progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 },
        createdAt: "2026-04-01T00:00:00Z",
        updatedAt: "2026-04-01T00:00:00Z",
        specVersion: null,
        specUnderRevision: false,
        openDesignRunId: null,
      },
      {
        id: "story-2",
        epicId: "epic-1",
        title: "Persist preference",
        description: "desc",
        stage: "backlog",
        priority: "medium",
        targetDate: null,
        readiness: "READY",
        readyTaskCount: 1,
        progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
        createdAt: "2026-04-01T00:00:00Z",
        updatedAt: "2026-04-01T00:00:00Z",
        specVersion: null,
        specUnderRevision: false,
        openDesignRunId: null,
      },
    ],
    tasks: [
      {
        id: "task-1",
        storyId: "story-1",
        title: "Build toggle component",
        description: "desc",
        status: "in_progress",
        softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
        repos: [],
        latestRunId: null,
        latestRunStatus: null,
        readiness: "READY",
        recentRuns: [],
        totalRunCount: 0,
        createdAt: "2026-04-01T00:00:00Z",
        updatedAt: "2026-04-01T00:00:00Z",
        priority: "high",
      },
      {
        id: "task-2",
        storyId: "story-1",
        title: "Wire theme context",
        description: "desc",
        status: "backlog",
        softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
        repos: [],
        latestRunId: null,
        latestRunStatus: null,
        readiness: "READY",
        recentRuns: [],
        totalRunCount: 0,
        createdAt: "2026-04-01T00:00:00Z",
        updatedAt: "2026-04-01T00:00:00Z",
        priority: "medium",
      },
    ],
    dependencies: [],
    externalBlockers: [],
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  flowProbe.flow = null;
  flowProbe.controls = null;
  flowProbe.controller = null;
  flowProbe.store.transform = [0, 0, 1];
  setViewportMock.mockReset();
  setViewportMock.mockResolvedValue(true);
  getNodesBoundsMock.mockReset();
  getNodesBoundsMock.mockReturnValue({ x: 300, y: 200, width: 176, height: 80 });
  fireEvent.pointerDown(document);
});

async function waitForGraphReady() {
  await waitFor(() =>
    expect(screen.getByTestId("roadmap-graph-container")).toHaveAttribute("data-elk-ready", "true"),
  );
}

describe("RoadmapGraph", () => {
  it("renders the Epic root plus its Story and Task descendants from a fixture snapshot", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.getByText("Add dark mode")).toBeInTheDocument();
    expect(screen.getByText("Dark theme toggle")).toBeInTheDocument();
    expect(screen.getByText("Persist preference")).toBeInTheDocument();
    expect(screen.getByText("Build toggle component")).toBeInTheDocument();
    expect(screen.getByText("Wire theme context")).toBeInTheDocument();

    const nodes = screen.getAllByTestId("roadmap-graph-node");
    expect(nodes).toHaveLength(5); // 1 epic + 2 stories + 2 tasks
  });

  it("renders a blocked badge on a Task node whose readiness is BLOCKED", async () => {
    const snapshot = makeSnapshot({
      tasks: [
        {
          id: "task-1",
          storyId: "story-1",
          title: "Build toggle component",
          description: "desc",
          status: "backlog",
          softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
          repos: [],
          latestRunId: null,
          latestRunStatus: null,
          readiness: "BLOCKED",
          recentRuns: [],
          totalRunCount: 0,
          createdAt: "2026-04-01T00:00:00Z",
          updatedAt: "2026-04-01T00:00:00Z",
          priority: "medium",
        },
      ],
    });
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.getByTestId("roadmap-graph-node-blocked-badge")).toBeInTheDocument();
  });

  it("does not render a blocked badge on a Task node whose readiness is READY", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.queryByTestId("roadmap-graph-node-blocked-badge")).not.toBeInTheDocument();
  });

  it("renders a dependency edge visually distinct from a hierarchy edge", async () => {
    const snapshot = makeSnapshot({
      dependencies: [
        {
          id: "dep-1",
          blockingItemType: "task",
          blockingItemId: "task-1",
          blockedItemType: "task",
          blockedItemId: "task-2",
          createdAt: "2026-04-01T00:00:00Z",
        },
      ],
    });
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    const hierarchyEdge = screen.getByTestId("mock-edge-epic-1=>story-1").querySelector("path");
    const dependencyEdge = screen.getByTestId("mock-edge-dep:dep-1").querySelector("path");

    expect(hierarchyEdge).toBeTruthy();
    expect(dependencyEdge).toBeTruthy();
    // Dependency edges are dashed + carry an arrowhead marker; hierarchy edges are neither.
    expect(dependencyEdge?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(hierarchyEdge?.getAttribute("stroke-dasharray")).toBeFalsy();
    expect(dependencyEdge?.getAttribute("marker-end")).toBeTruthy();
    expect(hierarchyEdge?.getAttribute("marker-end")).toBeFalsy();
    // Distinct colors too.
    expect(dependencyEdge?.getAttribute("stroke")).not.toBe(hierarchyEdge?.getAttribute("stroke"));
  });

  it("renders an Epic-tier dependency edge (touching the Epic itself) visually distinct from a within-Epic dependency edge", async () => {
    const snapshot = makeSnapshot({
      dependencies: [
        {
          id: "dep-1",
          blockingItemType: "task",
          blockingItemId: "task-1",
          blockedItemType: "task",
          blockedItemId: "task-2",
          createdAt: "2026-04-01T00:00:00Z",
        },
        {
          // The Epic itself is the blocked side — a Story/Task can't proceed
          // to affect the Epic until "task-1" is done (Epic-tier dependency,
          // see EpicReadinessAssembler.loadEpicCandidates adding the Epic's
          // own id to its candidate set).
          id: "dep-epic-1",
          blockingItemType: "task",
          blockingItemId: "task-1",
          blockedItemType: "epic",
          blockedItemId: "epic-1",
          createdAt: "2026-04-01T00:00:00Z",
        },
      ],
    });
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    const dependencyEdge = screen.getByTestId("mock-edge-dep:dep-1").querySelector("path");
    const epicDependencyEdge = screen.getByTestId("mock-edge-dep:dep-epic-1").querySelector("path");

    expect(epicDependencyEdge).toBeTruthy();
    // Epic-tier edges are dashed + carry an arrowhead, same as an ordinary
    // dependency edge, but with a distinct dash pattern and color.
    expect(epicDependencyEdge?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(epicDependencyEdge?.getAttribute("marker-end")).toBeTruthy();
    expect(epicDependencyEdge?.getAttribute("stroke-dasharray")).not.toBe(
      dependencyEdge?.getAttribute("stroke-dasharray"),
    );
    expect(epicDependencyEdge?.getAttribute("stroke")).not.toBe(dependencyEdge?.getAttribute("stroke"));
  });

  it("renders a cross-Epic dependency edge visually distinct from a within-Epic dependency edge", async () => {
    const externalBlocker: ExternalBlockerRef = {
      itemType: "task",
      itemId: "ext-task-1",
      title: "External Blocking Task",
      epicId: "epic-2",
      epicTitle: "Other Epic",
      direction: "BLOCKING",
      internalItemId: "task-1",
    };
    const snapshot = makeSnapshot({
      dependencies: [
        {
          id: "dep-1",
          blockingItemType: "task",
          blockingItemId: "task-1",
          blockedItemType: "task",
          blockedItemId: "task-2",
          createdAt: "2026-04-01T00:00:00Z",
        },
      ],
      externalBlockers: [externalBlocker],
    });
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    const hierarchyEdge = screen.getByTestId("mock-edge-epic-1=>story-1").querySelector("path");
    const dependencyEdge = screen.getByTestId("mock-edge-dep:dep-1").querySelector("path");
    const crossEpicEdge = screen
      .getByTestId("mock-edge-cross-epic:ext-task-1:task-1")
      .querySelector("path");

    expect(hierarchyEdge).toBeTruthy();
    expect(dependencyEdge).toBeTruthy();
    expect(crossEpicEdge).toBeTruthy();

    // Cross-Epic edges are dashed/dotted + carry an arrowhead, same as
    // within-Epic dependency edges, but with a distinct dash pattern and color.
    expect(crossEpicEdge?.getAttribute("stroke-dasharray")).toBeTruthy();
    expect(crossEpicEdge?.getAttribute("marker-end")).toBeTruthy();
    expect(crossEpicEdge?.getAttribute("stroke-dasharray")).not.toBe(
      dependencyEdge?.getAttribute("stroke-dasharray"),
    );
    expect(crossEpicEdge?.getAttribute("stroke")).not.toBe(dependencyEdge?.getAttribute("stroke"));
    expect(crossEpicEdge?.getAttribute("stroke")).not.toBe(hierarchyEdge?.getAttribute("stroke"));
    expect(crossEpicEdge?.getAttribute("stroke-dasharray")).not.toBe(
      hierarchyEdge?.getAttribute("stroke-dasharray"),
    );
  });

  it("dedupes external blockers referencing the same item into one external node", async () => {
    const sharedExternalBlocker = {
      itemType: "task" as const,
      itemId: "ext-task-1",
      title: "External Blocking Task",
      epicId: "epic-2",
      epicTitle: "Other Epic",
      direction: "BLOCKING" as const,
    };
    const snapshot = makeSnapshot({
      externalBlockers: [
        { ...sharedExternalBlocker, internalItemId: "task-1" },
        { ...sharedExternalBlocker, internalItemId: "task-2" },
      ],
    });
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.getAllByTestId("mock-node-external:ext-task-1")).toHaveLength(1);
    expect(screen.getByTestId("mock-edge-cross-epic:ext-task-1:task-1")).toBeInTheDocument();
    expect(screen.getByTestId("mock-edge-cross-epic:ext-task-1:task-2")).toBeInTheDocument();
  });

  it.each([
    {
      direction: "BLOCKING" as const,
      description: "external item blocks the in-Epic item — edge runs external -> internal",
      expectedSource: "external:ext-task-1",
      expectedTarget: "task-1",
      expectedSourceHandle: "source-top",
      expectedTargetHandle: "target-bottom",
    },
    {
      direction: "BLOCKED" as const,
      description: "in-Epic item blocks the external item — edge runs internal -> external",
      expectedSource: "task-1",
      expectedTarget: "external:ext-task-1",
      expectedSourceHandle: "source-bottom",
      expectedTargetHandle: "target-top",
    },
  ])(
    "wires the cross-Epic edge's source/target/handles for direction=$direction ($description)",
    async ({ direction, expectedSource, expectedTarget, expectedSourceHandle, expectedTargetHandle }) => {
      const externalBlocker: ExternalBlockerRef = {
        itemType: "task",
        itemId: "ext-task-1",
        title: "External Task",
        epicId: "epic-2",
        epicTitle: "Other Epic",
        direction,
        internalItemId: "task-1",
      };
      const snapshot = makeSnapshot({ externalBlockers: [externalBlocker] });
      renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
      await waitForGraphReady();

      const edge = screen.getByTestId("mock-edge-cross-epic:ext-task-1:task-1");
      expect(edge).toHaveAttribute("data-source", expectedSource);
      expect(edge).toHaveAttribute("data-target", expectedTarget);
      expect(edge).toHaveAttribute("data-source-handle", expectedSourceHandle);
      expect(edge).toHaveAttribute("data-target-handle", expectedTargetHandle);
    },
  );

  it("clicking an external node navigates to the owning Epic's graph route", async () => {
    const externalBlocker: ExternalBlockerRef = {
      itemType: "task",
      itemId: "ext-task-1",
      title: "External Blocking Task",
      epicId: "epic-2",
      epicTitle: "Other Epic",
      direction: "BLOCKING",
      internalItemId: "task-1",
    };
    const snapshot = makeSnapshot({ externalBlockers: [externalBlocker] });
    const onNodeSelect = vi.fn();
    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={onNodeSelect} />);
    await waitForGraphReady();

    const link = screen.getByTestId("roadmap-external-node");
    expect(link.tagName).toBe("A");
    expect(link).toHaveAttribute("href", "/roadmap/epics/epic-2/graph");

    // MemoryRouter has no <Routes> configured in this test's provider tree
    // (mirrors RoadmapGraphDetailPanel.test.tsx's equivalent sidebar-link
    // test), so the href itself is the navigation target the click resolves
    // to — clicking must not throw and must not trigger the internal
    // onNodeSelect flow (RoadmapExternalNode stops click propagation).
    const user = userEvent.setup();
    await user.click(link);
    expect(onNodeSelect).not.toHaveBeenCalled();
  });

  it("collapsing a Story hides its Task nodes, and expanding restores them", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.getByText("Build toggle component")).toBeInTheDocument();
    expect(screen.getByText("Wire theme context")).toBeInTheDocument();

    const user = userEvent.setup();
    const collapseButton = screen
      .getByTestId("mock-node-story-1")
      .querySelector('[data-testid="roadmap-graph-node-toggle-collapse"]');
    expect(collapseButton).toBeTruthy();

    await user.click(collapseButton!);
    await waitForGraphReady();

    expect(screen.queryByText("Build toggle component")).not.toBeInTheDocument();
    expect(screen.queryByText("Wire theme context")).not.toBeInTheDocument();
    // Unrelated Story is untouched.
    expect(screen.getByText("Persist preference")).toBeInTheDocument();

    await user.click(
      screen
        .getByTestId("mock-node-story-1")
        .querySelector('[data-testid="roadmap-graph-node-toggle-collapse"]')!,
    );
    await waitForGraphReady();

    expect(screen.getByText("Build toggle component")).toBeInTheDocument();
    expect(screen.getByText("Wire theme context")).toBeInTheDocument();
  });

  it("calls onNodeSelect with the clicked item's detail on node click, and null on pane click", async () => {
    const onNodeSelect = vi.fn();
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={onNodeSelect} />);
    await waitForGraphReady();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("mock-node-task-1"));

    expect(onNodeSelect).toHaveBeenCalledWith(
      expect.objectContaining({ itemType: "task", item: expect.objectContaining({ id: "task-1" }) }),
    );

    await user.click(screen.getByTestId("mock-react-flow-pane"));
    expect(onNodeSelect).toHaveBeenLastCalledWith(null);
  });

  it("maps a Task's priority through to its graph node (buildInternalNodes), not the legacy hardcoded null", async () => {
    // Regression coverage for H4: buildInternalNodes() used to hardcode
    // `priority: null` for every Task-type internal node regardless of the
    // fixture's `TaskResponse.priority`. A render-only assertion would still
    // pass with that bug (PriorityBadge just renders nothing for `null`), so
    // this asserts the actual mapped value on the node's data via the badge's
    // rendered label, which only appears when a real priority reaches it.
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    const taskNode = screen.getByTestId("mock-node-task-1");
    expect(taskNode.querySelector('[data-testid="roadmap-graph-node-priority"]')).toHaveTextContent(
      "High",
    );
  });

  it("auto-collapses a Story branch above the Task-count threshold on first render", async () => {
    const manyTasks: TaskResponse[] = Array.from({ length: 10 }, (_, i) => ({
      id: `task-big-${i}`,
      storyId: "story-1",
      title: `Big task ${i}`,
      description: "desc",
      status: "backlog",
      softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
      repos: [],
      latestRunId: null,
      latestRunStatus: null,
      readiness: "READY",
      recentRuns: [],
      totalRunCount: 0,
      createdAt: "2026-04-01T00:00:00Z",
      updatedAt: "2026-04-01T00:00:00Z",
      priority: "medium",
    }));
    const snapshot = makeSnapshot({ tasks: manyTasks });

    renderWithProviders(<RoadmapGraph snapshot={snapshot} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    // Story-1 has more Tasks than the auto-collapse threshold, so its Tasks
    // start hidden — only the Story node itself (marked collapsed) is visible.
    expect(screen.queryByText("Big task 0")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-node-story-1").querySelector('[data-collapsed="true"]')).toBeTruthy();
  });

  describe("a Story past the collapse threshold", () => {
    // Ten Tasks under Story 1; `blocked` marks which are blocked.
    function bigStory(blocked: (i: number) => boolean, storyReadiness: "READY" | "BLOCKED" = "READY") {
      const base = makeSnapshot();
      return makeSnapshot({
        stories: base.stories.map((s) => (s.id === "story-1" ? { ...s, readiness: storyReadiness } : s)),
        tasks: Array.from({ length: 10 }, (_, i) => ({
          ...base.tasks[0],
          id: `task-big-${i}`,
          title: `Big task ${i}`,
          readiness: blocked(i) ? ("BLOCKED" as const) : ("READY" as const),
        })),
      });
    }

    it("stays open when it holds a Task the panel lists as blocked", async () => {
      renderWithProviders(<RoadmapGraph snapshot={bigStory((i) => i === 6)} onNodeSelect={vi.fn()} />);
      await waitForGraphReady();

      expect(screen.getByTestId("mock-node-story-1").querySelector('[data-collapsed="false"]')).toBeTruthy();
      expect(screen.getByTestId("mock-node-task-big-6")).toBeInTheDocument();
    });

    it("(guard: a blocked Story's own Tasks are not listed) still collapses when the Story itself is blocked", async () => {
      renderWithProviders(<RoadmapGraph snapshot={bigStory((i) => i === 6, "BLOCKED")} onNodeSelect={vi.fn()} />);
      await waitForGraphReady();

      expect(screen.getByTestId("mock-node-story-1").querySelector('[data-collapsed="true"]')).toBeTruthy();
      expect(screen.queryByTestId("mock-node-task-big-6")).not.toBeInTheDocument();
    });
  });

  it("a selected node inside a collapsed branch rings its nearest shown ancestor", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} selectedId="task-1" />);
    await waitForGraphReady();
    const ringed = () =>
      screen.getAllByTestId("roadmap-graph-node").filter((n) => n.getAttribute("data-selected") === "true");

    await user.click(screen.getByTestId("mock-node-story-1").querySelector('[data-testid="roadmap-graph-node-toggle-collapse"]')!);
    await waitFor(() => expect(screen.queryByTestId("mock-node-task-1")).not.toBeInTheDocument());
    expect(ringed().map((n) => n.getAttribute("data-label"))).toEqual(["Dark theme toggle"]);

    await user.click(screen.getByTestId("mock-node-epic-1").querySelector('[data-testid="roadmap-graph-node-toggle-collapse"]')!);
    await waitFor(() => expect(screen.queryByTestId("mock-node-story-1")).not.toBeInTheDocument());
    expect(ringed().map((n) => n.getAttribute("data-label"))).toEqual(["Add dark mode"]);
  });

  it("the selected node is ringed", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} selectedId="task-1" />);
    await waitForGraphReady();

    const nodes = screen.getAllByTestId("roadmap-graph-node");
    const ringed = nodes.filter((n) => n.getAttribute("data-selected") === "true");
    expect(ringed).toHaveLength(1);
    expect(screen.getByTestId("mock-node-task-1").querySelector('[data-testid="roadmap-graph-node"]')).toBe(ringed[0]);
    expect(nodes.filter((n) => n.getAttribute("data-selected") === "false")).toHaveLength(nodes.length - 1);
  });

  it("the viewport comes from the shared controller, clear of the panel", async () => {
    renderWithProviders(
      <RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} insetRight={358} compact focusNodeId="story-2" animateRefit />,
    );
    await waitForGraphReady();

    expect(flowProbe.controller).toMatchObject({
      resetKey: "epic-1",
      insetRight: 358,
      compact: true,
      focusNodeId: "story-2",
      animateRefit: true,
    });
    expect(flowProbe.flow).not.toHaveProperty("fitView");
    expect(flowProbe.flow).not.toHaveProperty("fitViewOptions");
    expect(flowProbe.flow).toMatchObject({ minZoom: 0.25, maxZoom: 2 });
  });

  it("the container reports when its viewport is applied", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(screen.getByTestId("roadmap-graph-container")).toHaveAttribute("data-viewport-ready", "true");
  });

  it("the zoom controls' fit is capped and clear of the panel", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} insetRight={358} />);
    await waitForGraphReady();

    expect(flowProbe.controls?.fitViewOptions).toEqual({ padding: flowFitPadding(358), maxZoom: 1 });
  });

  it("a pan or a zoom control stops the viewport following the panel", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();
    const moved = flowProbe.controller?.userMovedRef as { current: boolean };

    (flowProbe.flow?.onMove as (e: unknown) => void)(null);
    expect(moved.current).toBe(false);
    (flowProbe.flow?.onMove as (e: unknown) => void)(new Event("wheel"));
    expect(moved.current).toBe(true);

    for (const handler of ["onZoomIn", "onZoomOut", "onFitView"]) {
      moved.current = false;
      (flowProbe.controls?.[handler] as () => void)();
      expect(moved.current).toBe(true);
    }
  });

  describe("focus reveal beside the floating panel", () => {
    const INSTANT = { duration: 0, ease: VIEWPORT_EASE };
    const userMoved = () => (flowProbe.controller?.userMovedRef as { current: boolean }).current;
    function keyboardFocus(el: HTMLElement) {
      fireEvent.keyDown(document.body, { key: "Tab" });
      act(() => el.focus());
    }
    // Task 2's box ends at screen 1176, under the panel that covers the pane's right 358px.
    async function renderBesidePanel(props: { compact?: boolean } = {}) {
      getNodesBoundsMock.mockImplementation((ids: string[]) =>
        ids[0] === "task-2" ? { x: 1000, y: 200, width: 176, height: 80 } : { x: 300, y: 200, width: 176, height: 80 },
      );
      renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} insetRight={358} {...props} />);
      await waitForGraphReady();
      await waitFor(() => expect(screen.getByTestId("roadmap-graph-container")).toHaveAttribute("data-viewport-ready", "true"));
    }

    it("a node the keyboard reaches under the panel moves clear of it at once, and the panel refit stops", async () => {
      await renderBesidePanel();
      // React Flow's own pan counts any overlap with the pane as shown and ignores the panel, so it stays off.
      expect(flowProbe.flow).toMatchObject({ autoPanOnNodeFocus: false });

      keyboardFocus(screen.getByTestId("mock-node-task-2"));

      expect(setViewportMock).toHaveBeenCalledTimes(1);
      expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 - 358 - PAD - 1176, y: 0, zoom: 1 }, INSTANT);
      // The controller's refit beside the panel would otherwise put the node back under it.
      expect(userMoved()).toBe(true);
    });

    it("a control inside a node brings its node clear", async () => {
      getNodesBoundsMock.mockReturnValue({ x: 1000, y: 200, width: 176, height: 80 });
      renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} insetRight={358} />);
      await waitForGraphReady();

      keyboardFocus(screen.getByTestId("mock-node-story-1").querySelector<HTMLElement>('[data-testid="roadmap-graph-node-toggle-collapse"]')!);

      expect(getNodesBoundsMock).toHaveBeenLastCalledWith(["story-1"]);
      expect(setViewportMock).toHaveBeenCalledWith({ x: 1216 - 358 - PAD - 1176, y: 0, zoom: 1 }, INSTANT);
    });

    describe("without a key", () => {
      let nowSpy: MockInstance<() => number> | undefined;
      afterEach(() => nowSpy?.mockRestore());

      it("a focus with no recent press, as from a script or assistive technology, reveals too, eased", async () => {
        await renderBesidePanel();
        // The last input, the pointerdown before each test, is now 2s old.
        const later = Date.now() + 2000;
        nowSpy = vi.spyOn(Date, "now").mockReturnValue(later);

        act(() => screen.getByTestId("mock-node-task-2").focus());

        expect(setViewportMock).toHaveBeenCalledWith(
          { x: 1216 - 358 - PAD - 1176, y: 0, zoom: 1 },
          { duration: VIEWPORT_DURATION_MS, ease: VIEWPORT_EASE },
        );
      });
    });

    it("(guard: a click places its own node) a focus right after a pointerdown does not move the view", async () => {
      await renderBesidePanel();

      fireEvent.pointerDown(screen.getByTestId("mock-node-task-2"));
      act(() => screen.getByTestId("mock-node-task-2").focus());

      expect(setViewportMock).not.toHaveBeenCalled();
      expect(userMoved()).toBe(false);
    });

    it("(guard: a node already clear stays put) focusing a node in the clear area moves nothing and keeps the refit", async () => {
      await renderBesidePanel();

      keyboardFocus(screen.getByTestId("mock-node-task-1"));

      expect(setViewportMock).not.toHaveBeenCalled();
      expect(userMoved()).toBe(false);
    });

    it("(guard: phones keep React Flow's own pan) on a phone focus never moves the view here", async () => {
      await renderBesidePanel({ compact: true });

      keyboardFocus(screen.getByTestId("mock-node-task-2"));

      expect(flowProbe.flow?.autoPanOnNodeFocus).not.toBe(false);
      expect(setViewportMock).not.toHaveBeenCalled();
    });
  });

  it("edges stay out of the tab order off phones, and phones keep React Flow's default", async () => {
    const { unmount } = renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();
    expect(flowProbe.flow).toMatchObject({ edgesFocusable: false });
    unmount();

    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} compact />);
    await waitForGraphReady();
    expect(flowProbe.flow).toMatchObject({ edgesFocusable: true });
  });

  it("the canvas draws no dot grid and no legend of its own", async () => {
    renderWithProviders(<RoadmapGraph snapshot={makeSnapshot()} onNodeSelect={vi.fn()} />);
    await waitForGraphReady();

    expect(flowProbe.background).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("roadmap-graph-container").querySelector('[data-testid="roadmap-graph-legend"]'),
    ).toBeNull();
  });
});
