import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RoadmapGraphPage from "@/pages/RoadmapGraphPage";
import { ApiError } from "@/lib/api";
import type { EpicResponse, StoryResponse, TaskResponse, RoadmapGraphSnapshot } from "@/lib/types";
import type { RoadmapDetailItem } from "@/components/roadmap/RoadmapGraphDetailPanel";

const mockUseRoadmapGraph = vi.fn();
vi.mock("@/hooks/useRoadmapGraph", () => ({
  useRoadmapGraph: (epicId: string | undefined) => mockUseRoadmapGraph(epicId),
}));

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

// One knob for all three tiers: `useMobileBreakpoint` reads the same module.
let mockTier: "phone" | "tablet" | "desktop" = "desktop";
vi.mock("@/hooks/useMediaQuery", () => ({
  MOBILE_QUERY: "(max-width: 767px)",
  DOCKED_PANEL_QUERY: "(min-width: 1024px)",
  useMediaQuery: (query: string) => {
    if (query === "(max-width: 767px)") return mockTier === "phone";
    if (query === "(min-width: 1024px)") return mockTier === "desktop";
    return false;
  },
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  api: {
    get: vi.fn(),
    getPage: vi.fn().mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0 }),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

let params: { epicId?: string } = { epicId: "epic-1" };
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: () => params,
  };
});

// A test that sets `realGraph` gets the real graph, with ELK and its own node rendering: React Flow's
// pan/zoom shell is replaced as in RoadmapGraph.test.tsx, and the viewport controller, which reads
// React Flow's store, records what it is handed and reports an apply once per key, like the real one.
const canvasProbe = vi.hoisted(() => ({ realGraph: false, controller: null as Record<string, unknown> | null }));
vi.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children?: ReactNode }) => children,
  useReactFlow: () => ({ setViewport: vi.fn(), getNodesBounds: vi.fn() }),
  useStoreApi: () => ({ getState: () => ({ width: 1216, height: 570, transform: [0, 0, 1] }) }),
  ReactFlow: (props: {
    nodes: { id: string; type: string; data: unknown; selected?: boolean }[];
    nodeTypes: Record<string, ComponentType<{ id: string; data: unknown; selected: boolean }>>;
    onNodeClick?: (event: unknown, node: { id: string }) => void;
    children?: ReactNode;
  }) => (
    <div data-testid="mock-react-flow-pane">
      {props.nodes.map((n) => {
        const Comp = props.nodeTypes[n.type];
        return (
          <div key={n.id} data-testid={`flow-node-${n.id}`} onClick={(e) => props.onNodeClick?.(e, n)}>
            <Comp id={n.id} data={n.data} selected={n.selected ?? false} />
          </div>
        );
      })}
      {props.children}
    </div>
  ),
  Controls: () => null,
  Handle: () => null,
  MarkerType: { ArrowClosed: "arrowclosed" },
  Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
}));
vi.mock("@/components/runs/DagViewportController", async () => {
  const { useEffect } = await import("react");
  function StubViewportController(props: { resetKey: string; onApplied: (key: string) => void }) {
    canvasProbe.controller = props;
    const { resetKey, onApplied } = props;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => onApplied(resetKey), [resetKey]);
    return null;
  }
  return { default: StubViewportController };
});

// Real ReactFlow/ELK rendering is irrelevant to most of this file: RoadmapGraphPage's own
// selection-state logic. Unless a test sets `realGraph`, replace the graph with a button per node
// that calls `onNodeSelect` the same way a real node click would, but keep `findDetailItem` real so
// the page's re-resolution of `selectedId` against the latest snapshot (the thing under test) is
// exercised unmocked.
vi.mock("@/components/roadmap/RoadmapGraph", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/roadmap/RoadmapGraph")>();
  return {
    ...actual,
    default: (props: {
      snapshot: RoadmapGraphSnapshot;
      onNodeSelect: (detail: RoadmapDetailItem | null) => void;
      selectedId?: string | null;
      focusNodeId?: string | null;
      compact?: boolean;
      insetRight?: number;
      animateRefit?: boolean;
    }) => {
      if (canvasProbe.realGraph) return <actual.default {...props} />;
      const { snapshot, onNodeSelect } = props;
      graphRenders.push({ inset: props.insetRight, animate: props.animateRefit });
      return (
        <div
          data-testid="mock-roadmap-graph"
          data-selected-id={props.selectedId ?? ""}
          data-inset={String(props.insetRight ?? "")}
          data-focus-node={props.focusNodeId ?? ""}
          data-compact={props.compact ? "true" : "false"}
        >
          {[snapshot.epic.id, ...snapshot.stories.map((s) => s.id), ...snapshot.tasks.map((t) => t.id)].map((id) => (
            <button
              key={id}
              data-testid={`mock-select-${id}`}
              onClick={() => onNodeSelect(actual.findDetailItem(id, snapshot))}
            >
              select {id}
            </button>
          ))}
          <button data-testid="mock-pane" onClick={() => onNodeSelect(null)}>
            pane
          </button>
        </div>
      );
    },
  };
});

const graphRenders: Array<{ inset: number | undefined; animate: boolean | undefined }> = [];

beforeEach(() => {
  mockUseRoadmapGraph.mockReset();
  mockTier = "desktop";
  params = { epicId: "epic-1" };
  graphRenders.length = 0;
  canvasProbe.realGraph = false;
  canvasProbe.controller = null;
  // Input modality is module state: start every test from a pointer.
  fireEvent.pointerDown(document);
});

function makeEpic(overrides: Partial<EpicResponse> = {}): EpicResponse {
  return {
    id: "epic-1",
    title: "Add dark mode",
    description: "Epic description",
    motivation: null,
    stage: "in_progress",
    priority: "medium",
    targetDate: null,
    progress: { totalTasks: 1, doneTasks: 0, startedTasks: 0 },
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readyItemCount: 0,
    milestone: null,
    ...overrides,
  };
}

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 1, doneTasks: 0, startedTasks: 0 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Wire up the toggle",
    description: "desc",
    status: "backlog",
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    latestRunId: null,
    latestRunStatus: null,
    readiness: null,
    recentRuns: [],
    totalRunCount: 0,
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    priority: "medium",
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<RoadmapGraphSnapshot> = {}): RoadmapGraphSnapshot {
  return {
    epic: makeEpic(),
    stories: [makeStory()],
    tasks: [makeTask()],
    dependencies: [],
    externalBlockers: [],
    ...overrides,
  };
}

/** A snapshot with one BLOCKED Story among three. */
function blockedSnapshot(): RoadmapGraphSnapshot {
  return makeSnapshot({
    stories: [
      makeStory(),
      makeStory({ id: "story-2", title: "Charts", readiness: "BLOCKED" }),
      makeStory({ id: "story-3", title: "Images" }),
    ],
  });
}

const loaded = (data: RoadmapGraphSnapshot) => ({ data, isLoading: false, isError: false, error: null, refetch: vi.fn() });

/** A Story with nine Tasks, one past the auto-collapse threshold, whose fifth Task alone is blocked. */
function bigStoryWithABlockedTask(): RoadmapGraphSnapshot {
  return makeSnapshot({
    stories: [makeStory({ readiness: "READY" })],
    tasks: Array.from({ length: 9 }, (_, i) =>
      makeTask({ id: `task-${i + 1}`, title: `Task ${i + 1}`, readiness: i === 4 ? "BLOCKED" : "READY" }),
    ),
  });
}

async function waitForRealGraph() {
  await waitFor(() =>
    expect(screen.getByTestId("roadmap-graph-container")).toHaveAttribute("data-elk-ready", "true"),
  );
}

/** The graph node a flow node renders, and whether it is ringed. */
const graphNode = (id: string) => screen.queryByTestId(`flow-node-${id}`)?.querySelector('[data-testid="roadmap-graph-node"]');

describe("RoadmapGraphPage", () => {
  it("shows a loading skeleton while the graph is loading", () => {
    mockUseRoadmapGraph.mockReturnValue({ data: undefined, isLoading: true });
    renderWithProviders(<RoadmapGraphPage />);
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });

  it("shows 'Epic not found' when there is no snapshot", () => {
    mockUseRoadmapGraph.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<RoadmapGraphPage />);
    const notFound = screen.getByTestId("roadmap-graph-not-found");
    expect(notFound.tagName).toBe("H1");
    expect(notFound).toHaveTextContent(/^Epic not found$/);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
    expect(screen.getByText("It may have been deleted.")).toBeInTheDocument();
  });

  it("a 404 reads as not found, never as a failed load", () => {
    mockUseRoadmapGraph.mockReturnValue({ data: undefined, isLoading: false, isError: true, error: new ApiError(404, null), refetch: vi.fn() });
    renderWithProviders(<RoadmapGraphPage />);
    expect(screen.getByTestId("roadmap-graph-not-found")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-graph-load-error")).not.toBeInTheDocument();
  });

  it("a failed load says so with Retry under a heading", async () => {
    const refetch = vi.fn();
    mockUseRoadmapGraph.mockReturnValue({ data: undefined, isLoading: false, isError: true, error: new Error("x"), refetch });
    renderWithProviders(<RoadmapGraphPage />);

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/^Epic$/);
    expect(screen.getByTestId("roadmap-graph-load-error")).toHaveTextContent("Failed to load this Epic's graph.");
    expect(screen.queryByTestId("roadmap-graph-not-found")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("the page is titled Roadmap, with its Epic as the trail's last crumb", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    const heading = screen.getByTestId("roadmap-graph-heading");
    expect(heading.tagName).toBe("H1");
    expect(heading.textContent).toBe("Roadmap");
    const trail = document.querySelector<HTMLElement>('[data-slot="page-header-breadcrumb"]')!;
    expect(within(trail).getByTestId("roadmap-breadcrumb-roadmap")).toHaveAttribute("href", "/roadmap");
    const epic = within(trail).getByTestId("roadmap-breadcrumb-epic");
    expect(epic).toHaveAttribute("href", "/roadmap/epics/epic-1");
    expect(epic).toHaveTextContent("Add dark mode");
    expect(screen.queryByRole("link", { name: "Back to Epic" })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="page-header-meta"]')).toBeNull();
  });

  it("the panel is open on load, listing what is blocked", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(blockedSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
    const items = within(screen.getByTestId("roadmap-graph-panel-empty")).getAllByTestId("roadmap-graph-panel-empty-item");
    expect(items.map((i) => i.textContent)).toEqual(["Charts"]);
    expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-inset", "358");
  });

  it("choosing a blocked item selects it in the panel and on the graph", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(blockedSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    await userEvent.setup().click(screen.getByTestId("roadmap-graph-panel-empty-item"));

    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Charts");
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-selected-id", "story-2");
    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
  });

  it("opens the detail panel with the clicked node's data and closes it", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Wire up the toggle");
    expect(screen.getByTestId("roadmap-detail-status")).toHaveTextContent("backlog");

    await user.click(screen.getByTestId("roadmap-graph-detail-close"));
    expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-graph-panel")).not.toHaveAttribute("data-open");
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-inset", "0");
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-selected-id", "");

    await user.click(screen.getByTestId("roadmap-graph-panel-open-button"));
    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
    expect(screen.getByTestId("roadmap-graph-panel-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-graph-panel-open-button")).not.toBeInTheDocument();
  });

  it("the panel's close control is named for the item details", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    expect(screen.getByRole("complementary", { name: "Item details" })).toBe(screen.getByTestId("roadmap-graph-panel"));
    expect(screen.getByTestId("roadmap-graph-detail-close")).toHaveAccessibleName("Close item details");
  });

  it("Escape deselects but keeps the panel open", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    await user.click(screen.getByTestId("mock-select-task-1"));

    screen.getByTestId("mock-select-task-1").focus();
    await user.keyboard("{Escape}");

    expect(screen.getByTestId("roadmap-graph-panel-empty")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-selected-id", "");
  });

  it("Escape on the page after choosing from the list deselects", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(blockedSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    await userEvent.setup().click(screen.getByTestId("roadmap-graph-panel-empty-item"));
    expect(screen.getByTestId("roadmap-detail-panel")).toBeInTheDocument();
    // The chosen row unmounted with the swap, so focus is on body, outside the work area.
    expect(document.activeElement).toBe(document.body);

    fireEvent.keyDown(document.body, { key: "Escape" });

    expect(screen.getByTestId("roadmap-graph-panel-empty")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
  });

  it("(guard: an Escape another handler claimed) an Escape on body that something already handled keeps the selection", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));
    const claim = (e: Event) => e.preventDefault();
    document.addEventListener("keydown", claim, true);
    try {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    } finally {
      document.removeEventListener("keydown", claim, true);
    }

    expect(screen.getByTestId("roadmap-detail-panel")).toBeInTheDocument();
  });

  it("a keyboard pick lands focus on the item's title", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(blockedSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    fireEvent.keyDown(document, { key: "Enter" });
    fireEvent.click(screen.getByTestId("roadmap-graph-panel-empty-item"));
    expect(screen.getByTestId("roadmap-detail-title")).toHaveFocus();
    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Charts");

    fireEvent.keyDown(document, { key: "Enter" });
    fireEvent.click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-title")).toHaveFocus();
    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Wire up the toggle");
  });

  it("(guard: a pointer pick never moves focus) a pointer pick leaves focus where it was", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-title")).not.toHaveFocus();
  });

  it("an Escape from inside the panel hands focus to its close control", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    await user.click(screen.getByTestId("mock-select-task-1"));

    screen.getByTestId("roadmap-detail-title").focus();
    await user.keyboard("{Escape}");

    expect(screen.getByTestId("roadmap-graph-panel-empty")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-graph-detail-close")).toHaveFocus();
  });

  it("(guard: a field's own Escape) Escape from a field inside the panel keeps the selection", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));

    // The add-blocker picker's own form field.
    const field = screen.getByTestId("roadmap-detail-panel").querySelector("input")!;
    expect(field).not.toBeNull();
    fireEvent.keyDown(field, { key: "Escape" });

    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Wire up the toggle");
  });

  it("a keyboard close hands focus to the pill", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.click(screen.getByTestId("roadmap-graph-detail-close"));

    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-instant");
    expect(screen.getByTestId("roadmap-graph-panel-open-button")).toHaveFocus();
  });

  it("on a phone the graph is compact, centred on the first blocked item, and a pick opens the sheet", async () => {
    mockTier = "phone";
    mockUseRoadmapGraph.mockReturnValue(loaded(blockedSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    const graph = screen.getByTestId("mock-roadmap-graph");
    expect(graph).toHaveAttribute("data-compact", "true");
    expect(graph).toHaveAttribute("data-focus-node", "story-2");
    expect(graph).toHaveAttribute("data-inset", "0");
    expect(screen.queryByTestId("roadmap-graph-panel-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-graph-mobile-detail-overlay")).not.toBeInTheDocument();

    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));

    const overlay = screen.getByTestId("roadmap-graph-mobile-detail-overlay");
    expect(overlay.querySelector('[data-testid="roadmap-detail-panel"]')).not.toBeNull();
  });

  it("a blocked Task in a Story past the collapse threshold has a node, and choosing it from the list rings it in place", async () => {
    canvasProbe.realGraph = true;
    mockUseRoadmapGraph.mockReturnValue(loaded(bigStoryWithABlockedTask()));
    renderWithProviders(<RoadmapGraphPage />);
    await waitForRealGraph();

    // Fails today: the Story auto-collapses, so the listed Task has no node to ring.
    const items = screen.getAllByTestId("roadmap-graph-panel-empty-item");
    expect(items.map((i) => i.textContent)).toEqual(["Task 5"]);
    expect(graphNode("task-5")).toHaveAttribute("data-selected", "false");
    const controllerBefore = { ...canvasProbe.controller };

    await userEvent.setup().click(items[0]);

    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Task 5");
    expect(graphNode("task-5")).toHaveAttribute("data-selected", "true");
    // The controller alone moves the view, and nothing it refits on changed.
    for (const key of ["resetKey", "focusNodeId", "insetRight", "compact"]) {
      expect(canvasProbe.controller?.[key]).toEqual(controllerBefore[key]);
    }
  });

  it("on a phone the graph opens on a blocked Task in a Story past the collapse threshold, its node present", async () => {
    mockTier = "phone";
    canvasProbe.realGraph = true;
    mockUseRoadmapGraph.mockReturnValue(loaded(bigStoryWithABlockedTask()));
    renderWithProviders(<RoadmapGraphPage />);
    await waitForRealGraph();

    // Fails today: the controller is handed the Task, but its Story is collapsed, so it opens on the top of the tree.
    expect(canvasProbe.controller).toMatchObject({ compact: true, focusNodeId: "task-5" });
    expect(graphNode("task-5")).toBeTruthy();
  });

  it("on a tablet the panel is the sheet", async () => {
    mockTier = "tablet";
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    expect(screen.queryByTestId("roadmap-graph-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-inset", "0");
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-compact", "false");

    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));
    const overlay = screen.getByTestId("roadmap-graph-mobile-detail-overlay");
    expect(overlay.querySelector('[data-testid="roadmap-detail-panel"]')).not.toBeNull();
  });

  it("closing the sheet leaves the docked panel open for a wider window", async () => {
    const user = userEvent.setup();
    mockTier = "tablet";
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    const { rerender } = renderWithProviders(<RoadmapGraphPage />);
    await user.click(screen.getByTestId("mock-select-task-1"));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument());

    mockTier = "desktop";
    rerender(<RoadmapGraphPage />);
    expect(screen.getByTestId("roadmap-graph-panel")).toHaveAttribute("data-open");
  });

  it("crossing the docked breakpoint re-fits without motion", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-inset", "358");

    // A selection change re-renders the page; the tier mock is read on that render.
    await user.click(screen.getByTestId("mock-select-task-1"));
    graphRenders.length = 0;
    mockTier = "tablet";
    await user.click(screen.getByTestId("mock-pane"));
    const toTablet = graphRenders.filter((r) => r.inset === 0);
    expect(toTablet.length).toBeGreaterThan(0);
    expect(toTablet[0].animate).toBe(false);

    graphRenders.length = 0;
    mockTier = "desktop";
    await user.click(screen.getByTestId("mock-select-task-1"));
    const toDesktop = graphRenders.filter((r) => r.inset === 358);
    expect(toDesktop.length).toBeGreaterThan(0);
    expect(toDesktop[0].animate).toBe(false);
  });

  it("a pointer close eases the re-fit, a keyboard close does not", async () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    fireEvent.click(screen.getByTestId("roadmap-graph-detail-close"));
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-inset", "0");
    expect(graphRenders[graphRenders.length - 1]?.animate).toBe(true);
    fireEvent.click(screen.getByTestId("roadmap-graph-panel-open-button"));

    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.click(screen.getByTestId("roadmap-graph-detail-close"));
    expect(graphRenders[graphRenders.length - 1]).toEqual({ inset: 0, animate: false });
  });

  it("loading then loaded keeps one mounted page", () => {
    mockUseRoadmapGraph.mockReturnValue({ data: undefined, isLoading: true });
    const { rerender } = renderWithProviders(<RoadmapGraphPage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");

    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    rerender(<RoadmapGraphPage />);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(screen.getByTestId("roadmap-graph-heading")).toBeInTheDocument();
  });

  it("the page rises: header, then the legend, then the canvas", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    const header = document.querySelector<HTMLElement>('[data-slot="page-header"]')!;
    const legend = screen.getByTestId("roadmap-graph-legend");
    const work = screen.getByTestId("mock-roadmap-graph").parentElement!;
    expect(header.style.getPropertyValue("--enter-i")).toBe("0");
    expect(legend).toHaveClass("motion-enter");
    expect(legend.style.getPropertyValue("--enter-i")).toBe("1");
    expect(work).toHaveClass("motion-enter");
    expect(work.style.getPropertyValue("--enter-i")).toBe("2");
    expect(work).toContainElement(screen.getByTestId("roadmap-graph-panel"));
  });

  it("opening another Epic's graph starts it fresh", async () => {
    mockUseRoadmapGraph.mockImplementation((epicId: string | undefined) =>
      loaded(epicId === "epic-2" ? makeSnapshot({ epic: makeEpic({ id: "epic-2", title: "Billing" }) }) : makeSnapshot()),
    );
    const { rerender } = renderWithProviders(<RoadmapGraphPage />);
    await userEvent.setup().click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-panel")).toBeInTheDocument();

    params = { epicId: "epic-2" };
    rerender(<RoadmapGraphPage />);

    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveTextContent("Billing");
    expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("mock-roadmap-graph")).toHaveAttribute("data-selected-id", "");
  });

  it("keeps the open detail panel in sync with a refreshed snapshot instead of showing stale data", async () => {
    // Regression test: `selected` used to be the RoadmapDetailItem object snapshotted at click
    // time, so it never picked up a fresher `snapshot` returned by a refetch (e.g. the one
    // useRoadmapSubscription triggers on every roadmap-items STOMP event). The graph's nodes
    // re-rendered from the fresh data; the open sidebar didn't. This drives that exact scenario
    // via a rerender with an updated snapshot for the same task id, and asserts the sidebar
    // reflects the new status rather than the one captured when the node was first clicked.
    const user = userEvent.setup();
    const initialSnapshot = makeSnapshot();
    mockUseRoadmapGraph.mockReturnValue(loaded(initialSnapshot));
    const { rerender } = renderWithProviders(<RoadmapGraphPage />);

    await user.click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-status")).toHaveTextContent("backlog");

    const refreshedSnapshot = makeSnapshot({
      tasks: [makeTask({ status: "done", title: "Wire up the toggle (renamed)" })],
    });
    mockUseRoadmapGraph.mockReturnValue(loaded(refreshedSnapshot));
    rerender(<RoadmapGraphPage />);

    expect(screen.getByTestId("roadmap-detail-status")).toHaveTextContent("done");
    expect(screen.getByTestId("roadmap-detail-title")).toHaveTextContent("Wire up the toggle (renamed)");
  });

  // --- RoadmapViewControls wiring ---

  it("selecting a Story node causes the header's Board/Timeline links to include &story=", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    await user.click(screen.getByTestId("mock-select-story-1"));

    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute(
      "href",
      "/roadmap/board?epic=epic-1&story=story-1",
    );
    expect(screen.getByTestId("roadmap-view-timeline")).toHaveAttribute(
      "href",
      "/roadmap/timeline?epic=epic-1&story=story-1",
    );
  });

  it("selecting a Task node causes the header to carry the Task's parent Story id, not the Task's own id", async () => {
    const user = userEvent.setup();
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    renderWithProviders(<RoadmapGraphPage />);

    await user.click(screen.getByTestId("mock-select-task-1"));

    // task-1's parent is story-1 (see makeTask's default storyId) — the header must carry
    // story-1, never task-1, since Board/Timeline have no Task-granularity focus.
    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute(
      "href",
      "/roadmap/board?epic=epic-1&story=story-1",
    );
  });

  it("with no selection, view links include only the route's own epic — no throw (clampFocusToStory(null))", () => {
    mockUseRoadmapGraph.mockReturnValue(loaded(makeSnapshot()));
    expect(() => renderWithProviders(<RoadmapGraphPage />)).not.toThrow();

    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute(
      "href",
      "/roadmap/board?epic=epic-1",
    );
    // Graph is the current page here, so it is the Graph *action* — not any view button — that
    // carries aria-current: the Graph view is not one of the three interchangeable view types.
    expect(screen.getByTestId("roadmap-graph-action")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("roadmap-view-board")).not.toHaveAttribute("aria-current");
  });

  it("closes the detail panel if the selected item disappears from a refreshed snapshot", async () => {
    const user = userEvent.setup();
    const initialSnapshot = makeSnapshot();
    mockUseRoadmapGraph.mockReturnValue(loaded(initialSnapshot));
    const { rerender } = renderWithProviders(<RoadmapGraphPage />);

    await user.click(screen.getByTestId("mock-select-task-1"));
    expect(screen.getByTestId("roadmap-detail-panel")).toBeInTheDocument();

    const refreshedSnapshot = makeSnapshot({ tasks: [] });
    mockUseRoadmapGraph.mockReturnValue(loaded(refreshedSnapshot));
    rerender(<RoadmapGraphPage />);

    expect(screen.queryByTestId("roadmap-detail-panel")).not.toBeInTheDocument();
  });
});
