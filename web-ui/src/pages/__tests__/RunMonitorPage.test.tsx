import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { render } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router";
import type { NavigateFunction } from "react-router";
import { ActivityFeedProvider } from "@/hooks/useActivityFeed";
import { createTestQueryClient } from "@/__tests__/test-utils";
import { ApiError } from "@/lib/api";
import type { GateStampResponse, GraphSnapshot, NodeExecutionResponse, RunResponse } from "@/lib/types";

// ---------------------------------------------------------------------------
// Tier control — a single mock backs both `useMediaQuery` (read directly by
// the page for the docked-panel query) and `useMobileBreakpoint` (which
// delegates to the same module), so one knob drives phone/tablet/desktop.
// ---------------------------------------------------------------------------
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

// ---------------------------------------------------------------------------
// RunDag — a light stub exposing onNodeSelect and the props it received, so
// tests can simulate a node click and inspect viewportKey/focusNodeId/etc.
// without exercising ELK/React-Flow at all.
// ---------------------------------------------------------------------------
const fitRenders: Array<{ inset: number | undefined; animate: boolean | undefined }> = [];
vi.mock("@/components/runs/RunDag", () => ({
  default: (props: {
    run: RunResponse;
    onNodeSelect: (id: string | null) => void;
    selectedNodeId?: string | null;
    focusNodeId?: string | null;
    compact?: boolean;
    viewportKey?: string;
    fitInsetRight?: number;
    animateRefit?: boolean;
    enterMotion?: boolean;
  }) => {
    fitRenders.push({ inset: props.fitInsetRight, animate: props.animateRefit });
    return (
    <div
      data-testid="rundag-stub"
      data-selected={props.selectedNodeId ?? ""}
      data-focus={props.focusNodeId ?? ""}
      data-compact={props.compact ? "true" : "false"}
      data-viewport-key={props.viewportKey ?? ""}
      data-fit-inset={String(props.fitInsetRight ?? "")}
      data-animate-refit={String(props.animateRefit ?? "")}
      data-enter-motion={String(props.enterMotion ?? false)}
    >
      {props.run.graphSnapshot?.nodes.map((n) => (
        <button key={n.template_node_id} onClick={() => props.onNodeSelect(n.template_node_id)}>
          {n.label}
        </button>
      ))}
      <button onClick={() => props.onNodeSelect(null)}>deselect-pane</button>
    </div>
    );
  },
}));

// ---------------------------------------------------------------------------
// Network-hitting hooks DetailPanel/HumanGatePanel pull in — mocked the same
// way DetailPanel.test.tsx mocks them, so a selected gate node can render
// without a real backend.
// ---------------------------------------------------------------------------
const mockPauseMutate = vi.fn();
const mockResumeMutate = vi.fn();
const mockCancelMutate = vi.fn();
const mockRenameMutate = vi.fn();
const mockSignalMutate = vi.fn();

let mockRun: RunResponse | undefined;
let mockIsLoading = false;
let mockIsError = false;
let mockError: unknown = null;
const mockRefetch = vi.fn();
let mockGateStamps: GateStampResponse[] = [];

// A settable flag stands in for "the last input was a key"; the page reads it per action.
let mockKeyboard = false;
vi.mock("@/lib/inputModality", () => ({
  KEYBOARD_ACTION_WINDOW_MS: 1000,
  lastInputWasKeyboard: () => mockKeyboard,
  installInputModality: () => {},
}));

vi.mock("@/hooks/useRuns", () => ({
  useRun: () => ({
    data: mockRun,
    isLoading: mockIsLoading,
    isError: mockIsError,
    error: mockError,
    refetch: mockRefetch,
  }),
  usePauseRun: () => ({ mutate: mockPauseMutate, isPending: false }),
  useResumeRun: () => ({ mutate: mockResumeMutate, isPending: false }),
  useCancelRun: () => ({ mutate: mockCancelMutate, isPending: false }),
  useRenameRun: () => ({ mutate: mockRenameMutate, isPending: false }),
  useSignalNode: () => ({ mutate: mockSignalMutate, isPending: false }),
  useRetryNode: () => ({ mutate: vi.fn(), isPending: false }),
  useReviewHistory: () => ({ data: [], isLoading: false }),
  useNodeLogs: () => ({ data: [], isLoading: false }),
}));

vi.mock("@/hooks/useGateStamps", () => ({
  useGateStamps: () => ({ data: mockGateStamps }),
}));

vi.mock("@/hooks/useRunSubscription", () => ({
  useRunSubscription: () => {},
}));

vi.mock("@/hooks/useArtifacts", () => ({
  useArtifacts: () => ({ data: [], isLoading: false }),
  useArtifactContent: () => ({ data: undefined, isLoading: false }),
  useArtifactsForGroups: () => [],
}));

const mockStoryTasks = [
  { taskId: "t1", title: "t1", state: "merged", branches: [], note: null, updatedAt: "2026-12-12T00:00:00Z" },
];
vi.mock("@/hooks/useStoryRuns", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useStoryRuns")>()),
  useRunStoryTasks: () => ({ data: mockStoryTasks, isLoading: false, isError: false }),
}));

vi.mock("@/hooks/useExecutionLogs", () => ({
  useExecutionLogs: () => ({ data: [], isLoading: false }),
}));

import RunMonitorPage from "../RunMonitorPage";

function makeSnapshot(
  nodes: Array<{ id: string; label?: string; executorType?: "ai" | "human" }>,
): GraphSnapshot {
  return {
    nodes: nodes.map((n) => ({
      template_node_id: n.id,
      label: n.label ?? n.id,
      executor_type: n.executorType ?? "ai",
      is_entrypoint: false,
    })),
    edges: [],
  };
}

function makeExecution(
  overrides: Partial<NodeExecutionResponse> & { templateNodeId: string; status: string },
): NodeExecutionResponse {
  return {
    id: `exec-${overrides.templateNodeId}`,
    result: null,
    decision: null,
    podName: null,
    iteration: 1,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    graphVersion: 1,
    artifactRefs: "{}",
    label: null,
    loopGroup: null,
    reviewerType: null,
    traversedEdgeIds: null,
    requiredArtifacts: null,
    candidateBreakdown: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Feature Dev",
    name: null,
    status: "running",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions: [],
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
    ...overrides,
  };
}

function makeStamp(status: GateStampResponse["status"]): GateStampResponse {
  return {
    id: `stamp-${status}`,
    gateTemplateNodeId: "gate",
    gateLabel: "final_approval",
    status,
    recheckRounds: 1,
    maxRecheckRounds: 2,
    voidReason: null,
    supersededByReviewer: false,
    parkedNodeExecutionId: null,
    createdAt: "2026-10-11T00:00:00Z",
    updatedAt: "2026-10-11T00:00:00Z",
  };
}

// Navigates in place, as the command palette's `navigate("/runs/<id>")` does.
let navigateInPlace: NavigateFunction = () => {};
function CaptureNavigate() {
  navigateInPlace = useNavigate();
  return null;
}

function renderPage(initialPath = "/runs/run-1") {
  const queryClient = createTestQueryClient();
  return render(
    <QueryClientProvider client={queryClient}>
      <ActivityFeedProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <CaptureNavigate />
          <Routes>
            <Route path="/runs/:id" element={<RunMonitorPage />} />
          </Routes>
        </MemoryRouter>
      </ActivityFeedProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTier = "desktop";
  mockRun = undefined;
  mockIsLoading = false;
  mockIsError = false;
  mockError = null;
  mockKeyboard = false;
  mockGateStamps = [];
});

describe("RunMonitorPage graph fit", () => {
  const graphRun = () =>
    makeRun({
      graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
      nodeExecutions: [makeExecution({ templateNodeId: "a", status: "completed" })],
    });
  const stub = () => screen.getByTestId("rundag-stub");

  beforeEach(() => {
    fitRenders.length = 0;
    localStorage.clear();
  });

  it("the docked panel's width plus 28 is the graph's right inset, and 0 while hidden", async () => {
    const user = userEvent.setup();
    mockRun = graphRun();
    renderPage();
    expect(stub()).toHaveAttribute("data-fit-inset", "358");
    expect(stub()).toHaveAttribute("data-enter-motion", "true");

    await user.click(screen.getByTestId("detail-panel-close-button"));
    expect(stub()).toHaveAttribute("data-fit-inset", "0");
    expect(stub()).toHaveAttribute("data-animate-refit", "true");

    await user.click(screen.getByTestId("detail-panel-open-button"));
    expect(stub()).toHaveAttribute("data-fit-inset", "358");
  });

  it("a keyboard open or close re-fits without animation", async () => {
    const user = userEvent.setup();
    mockRun = graphRun();
    renderPage();
    mockKeyboard = true;
    await user.click(screen.getByTestId("detail-panel-close-button"));
    expect(stub()).toHaveAttribute("data-animate-refit", "false");
  });

  it("holds the inset while the panel is dragged, then re-fits once, instantly", () => {
    mockRun = graphRun();
    renderPage();
    const handle = screen.getByRole("separator");

    fireEvent.pointerDown(handle, { clientX: 500, pointerId: 1 });
    fireEvent.pointerMove(document, { clientX: 460 });
    fireEvent.pointerMove(document, { clientX: 440 });
    expect(stub()).toHaveAttribute("data-fit-inset", "358");

    fitRenders.length = 0;
    fireEvent.pointerUp(document);
    expect(stub()).toHaveAttribute("data-fit-inset", "418");
    // The render that carries the new inset is the one that must not animate; later renders keep it.
    const refit = fitRenders.filter((r, i) => r.inset !== (fitRenders[i - 1]?.inset ?? 358));
    expect(refit).toEqual([{ inset: 418, animate: false }]);
    expect(new Set(fitRenders.map((r) => r.inset))).toEqual(new Set([418]));
  });
});

describe("RunMonitorPage breakpoint re-fit", () => {
  it("crossing the docked breakpoint re-fits without motion", async () => {
    const user = userEvent.setup();
    localStorage.clear();
    mockRun = makeRun({
      graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
      nodeExecutions: [makeExecution({ templateNodeId: "a", status: "completed" })],
    });
    renderPage();
    expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-fit-inset", "358");

    // Any state change re-renders the page; the tier mock is read on that render.
    fitRenders.length = 0;
    mockTier = "tablet";
    await user.click(screen.getByText("deselect-pane"));
    const toTablet = fitRenders.filter((r) => r.inset === 0);
    expect(toTablet.length).toBeGreaterThan(0);
    expect(toTablet[0].animate).toBe(false);

    fitRenders.length = 0;
    mockTier = "desktop";
    await user.click(screen.getByText("deselect-pane"));
    const toDesktop = fitRenders.filter((r) => r.inset === 358);
    expect(toDesktop.length).toBeGreaterThan(0);
    expect(toDesktop[0].animate).toBe(false);
  });
});

describe("RunMonitorPage", () => {
  it("shows the loading skeleton while the run is loading", () => {
    mockIsLoading = true;
    renderPage();
    expect(screen.queryByTestId("run-not-found")).not.toBeInTheDocument();
    expect(document.querySelectorAll('[class*="animate-pulse"]').length).toBeGreaterThan(0);
  });

  it("a 404 renders the Run not found h1 and a way back", () => {
    mockRun = undefined;
    mockIsError = true;
    mockError = new ApiError(404, "not found");
    renderPage();
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId("run-not-found")).toHaveTextContent("Run not found");
    expect(screen.getByRole("link", { name: /Back to Runs/ })).toHaveAttribute("href", "/runs");
  });

  it("no run and no error is also not found", () => {
    mockRun = undefined;
    renderPage();
    expect(screen.getByTestId("run-not-found").tagName).toBe("H1");
  });

  it("a load error renders an h1 and Retry", async () => {
    const user = userEvent.setup();
    mockRun = undefined;
    mockIsError = true;
    mockError = new ApiError(500, "boom");
    renderPage();

    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    expect(screen.getByTestId("run-load-error")).toHaveTextContent("Failed to load this run.");
    expect(screen.queryByTestId("run-not-found")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalled();
  });

  it("cached data after a failed refetch keeps showing the run", () => {
    mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
    mockIsError = true;
    mockError = new ApiError(500, "boom");
    renderPage();
    expect(screen.queryByTestId("run-load-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("rundag-stub")).toBeInTheDocument();
  });

  it("goes from loading to a run without throwing (hooks sit above the early returns)", () => {
    mockIsLoading = true;
    const { rerender } = renderPage();
    mockIsLoading = false;
    mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
    expect(() =>
      rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <ActivityFeedProvider>
            <MemoryRouter initialEntries={["/runs/run-1"]}>
              <Routes>
                <Route path="/runs/:id" element={<RunMonitorPage />} />
              </Routes>
            </MemoryRouter>
          </ActivityFeedProvider>
        </QueryClientProvider>,
      ),
    ).not.toThrow();
    expect(screen.getByTestId("rundag-stub")).toBeInTheDocument();
  });

  it("a keyboard jump to another run in place starts its page afresh: no rise, and the panel open", async () => {
    const user = userEvent.setup();
    mockRun = makeRun({ id: "run-1", graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]) });
    const { container } = renderPage("/runs/run-1");
    const root = () => container.querySelector("[data-page-enter]");
    expect(root()).toHaveAttribute("data-page-enter", "rise");
    await user.click(screen.getByTestId("detail-panel-close-button"));
    expect(screen.getByTestId("run-node-panel")).not.toHaveAttribute("data-open");

    mockKeyboard = true;
    mockRun = makeRun({ id: "run-2", graphSnapshot: makeSnapshot([{ id: "b", label: "step_two" }]) });
    act(() => {
      void navigateInPlace("/runs/run-2");
    });

    expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-viewport-key", "run-2");
    expect(root()).toHaveAttribute("data-page-enter", "instant");
    expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-open");
    expect(screen.queryByTestId("detail-panel-open-button")).not.toBeInTheDocument();
  });

  it("the page rises on a pointer visit and is instant after a key", () => {
    mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
    const pointer = renderPage();
    expect(pointer.container.querySelector("[data-page-enter]")).toHaveAttribute("data-page-enter", "rise");
    pointer.unmount();

    mockKeyboard = true;
    const key = renderPage();
    expect(key.container.querySelector("[data-page-enter]")).toHaveAttribute("data-page-enter", "instant");
  });

  describe("docked (desktop) tier", () => {
    it("renders the header summary and the empty state side by side", () => {
      mockRun = makeRun({ promptText: "Add a thing", graphSnapshot: makeSnapshot([{ id: "a" }]) });
      renderPage();

      expect(screen.getByTestId("run-summary")).toHaveAttribute("data-variant", "header");
      expect(screen.getByTestId("node-detail-empty")).toBeInTheDocument();
    });

    it("the docked panel is a floating overlay with one close control", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      expect(screen.getByTestId("detail-panel")).toBeInTheDocument();
      expect(screen.getByRole("complementary", { name: "Node details" })).toBe(screen.getByTestId("run-node-panel"));
      const close = screen.getByTestId("detail-panel-close-button");
      expect(close).toHaveAttribute("data-slot", "button");
      expect(close).toHaveAccessibleName("Close node details");
      expect(screen.getAllByRole("button", { name: /close node details/i })).toHaveLength(1);
    });

    it("Escape on the work area deselects and keeps the panel open", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");

      screen.getByRole("button", { name: "step_one" }).focus();
      await user.keyboard("{Escape}");

      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "");
      expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-open");
      expect(screen.getByTestId("node-detail-empty")).toBeInTheDocument();
    });

    it("Escape on body deselects on the docked tier", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");

      fireEvent.keyDown(document.body, { key: "Escape" });

      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "");
      expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-open");
      expect(screen.getByTestId("node-detail-empty")).toBeInTheDocument();
    });

    it("an Escape on body that something already handled keeps the node", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");
      const claim = (e: Event) => e.preventDefault();
      document.addEventListener("keydown", claim, true);
      try {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      } finally {
        document.removeEventListener("keydown", claim, true);
      }

      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");
    });

    it("Escape inside the gate feedback keeps the node and the text", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "gate", label: "review_gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      renderPage("/runs/run-1?node=gate");

      const feedback = await screen.findByTestId("gate-feedback-input");
      await user.type(feedback, "needs work");
      await user.keyboard("{Escape}");

      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "gate");
      expect(screen.getByTestId("gate-feedback-input")).toHaveValue("needs work");
    });

    it("Escape that closes a dialog opened from the panel keeps the node", async () => {
      // Base UI stops the keydown at the popup; the page's contains() guard is a second line of defence.
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "completed", result: "All done" })],
      });
      renderPage("/runs/run-1?node=a");

      await user.click(screen.getByRole("button", { name: "Expand result" }));
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      await user.keyboard("{Escape}");

      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");
    });

    it("a keyboard close is instant and focuses Details; a pointer close slides", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      await user.click(screen.getByTestId("detail-panel-close-button"));
      expect(screen.getByTestId("run-node-panel")).not.toHaveAttribute("data-instant");
      await user.click(screen.getByTestId("detail-panel-open-button"));

      mockKeyboard = true;
      screen.getByTestId("detail-panel-close-button").focus();
      await user.keyboard("{Enter}");
      expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-instant");
      expect(screen.getByTestId("detail-panel-open-button")).toHaveFocus();
    });

    it("a node swap fades unless the selection came from a key", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([
          { id: "a", label: "step_one" },
          { id: "b", label: "step_two" },
        ]),
        nodeExecutions: [
          makeExecution({ templateNodeId: "a", status: "pending" }),
          makeExecution({ templateNodeId: "b", status: "pending" }),
        ],
      });
      renderPage("/runs/run-1?node=a");

      await user.click(screen.getByRole("button", { name: "step_two" }));
      expect(screen.getByTestId("detail-panel").closest(".motion-swap")).not.toHaveAttribute("data-instant");

      mockKeyboard = true;
      await user.click(screen.getByRole("button", { name: "step_one" }));
      const swap = screen.getByTestId("detail-panel").closest(".motion-swap");
      expect(swap).toHaveAttribute("data-instant");
      // Remounting the wrapper must not drop focus to body: it lands on the new node's heading.
      await waitFor(() => expect(screen.getByTestId("detail-node-label")).toHaveFocus());
    });

    it("a keyboard arrival swaps the auto-focused node in without motion; a pointer arrival fades it", () => {
      const gateRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "gate", label: "review_gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      mockRun = gateRun;
      const pointer = renderPage();
      expect(pointer.container.querySelector(".motion-swap")).not.toHaveAttribute("data-instant");
      pointer.unmount();

      mockKeyboard = true;
      const key = renderPage();
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "gate");
      expect(key.container.querySelector(".motion-swap")).toHaveAttribute("data-instant");
    });

    it("clicking a node while the panel is hidden reopens it on that node", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      await user.click(screen.getByTestId("detail-panel-close-button"));
      expect(screen.getByTestId("run-node-panel")).not.toHaveAttribute("data-open");
      await user.click(screen.getByRole("button", { name: "step_one" }));

      expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-open");
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");
    });

    it("shows the run's pending held approval in the header", () => {
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      mockGateStamps = [makeStamp("consumed"), makeStamp("pending")];
      renderPage();

      expect(screen.getByTestId("run-summary-held-approval")).toHaveTextContent("round 1 of 2");
    });

    it("shows no held-approval chip once the run has ended", () => {
      mockRun = makeRun({ status: "cancelled", graphSnapshot: makeSnapshot([{ id: "a" }]) });
      mockGateStamps = [makeStamp("pending")];
      renderPage();

      expect(screen.queryByTestId("run-summary-held-approval")).not.toBeInTheDocument();
    });

    it("shows no held-approval chip when no stamp is pending", () => {
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      mockGateStamps = [makeStamp("consumed")];
      renderPage();

      expect(screen.queryByTestId("run-summary-held-approval")).not.toBeInTheDocument();
    });

    it("a valid ?node= selects that node and shows the detail panel", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      expect(screen.getByTestId("detail-panel")).toBeInTheDocument();
      expect(screen.getByTestId("detail-node-label")).toHaveTextContent("Step One");
      expect(screen.getByTestId("detail-node-label")).toHaveAttribute("data-label", "step_one");
    });

    it("an unknown ?node= falls back to the empty state", () => {
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      renderPage("/runs/run-1?node=does-not-exist");

      expect(screen.queryByTestId("detail-panel")).not.toBeInTheDocument();
      expect(screen.getByTestId("node-detail-empty")).toBeInTheDocument();
    });

    it("auto-focuses the awaiting-human node once, writing ?node= with replace, and not again after deselect", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([
          { id: "gate", label: "review_gate", executorType: "human" },
          { id: "other", label: "other_step" },
        ]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      renderPage("/runs/run-1");

      await waitFor(() => expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "gate"));

      // Deselecting (clicking the pane) must not bring auto-focus back.
      await user.click(screen.getByText("deselect-pane"));
      await waitFor(() => expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", ""));
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "");
    });

    it("re-applies auto-focus for a different run id, and RunDag's viewportKey matches the new run", async () => {
      mockRun = makeRun({
        id: "run-1",
        graphSnapshot: makeSnapshot([{ id: "gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      const { rerender } = renderPage("/runs/run-1");
      await waitFor(() => expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "gate"));
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-viewport-key", "run-1");

      mockRun = makeRun({
        id: "run-2",
        graphSnapshot: makeSnapshot([{ id: "gate2", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate2", status: "awaiting_human" })],
      });
      rerender(
        <QueryClientProvider client={createTestQueryClient()}>
          <ActivityFeedProvider>
            <MemoryRouter initialEntries={["/runs/run-2"]}>
              <Routes>
                <Route path="/runs/:id" element={<RunMonitorPage />} />
              </Routes>
            </MemoryRouter>
          </ActivityFeedProvider>
        </QueryClientProvider>,
      );

      await waitFor(() => expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "gate2"));
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-viewport-key", "run-2");
    });

    it("re-clicking the already-selected node keeps it selected", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      expect(screen.getByTestId("detail-panel")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "step_one" }));
      expect(screen.getByTestId("detail-panel")).toBeInTheDocument();
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");
    });

    it("✕ hides the panel and clears the selection; Details reopens it on the empty state", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");

      await user.click(screen.getByTestId("detail-panel-close-button"));
      expect(screen.getByTestId("run-node-panel")).not.toHaveAttribute("data-open");
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "");

      await user.click(screen.getByTestId("detail-panel-open-button"));
      expect(screen.getByTestId("run-node-panel")).toHaveAttribute("data-open");
      expect(screen.getByTestId("node-detail-empty")).toBeInTheDocument();
      expect(screen.queryByTestId("detail-panel-open-button")).not.toBeInTheDocument();
    });

    it("the Details pill keeps the overlay tone on hover, not a translucent wash", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      renderPage();
      await user.click(screen.getByTestId("detail-panel-close-button"));

      const pill = screen.getByTestId("detail-panel-open-button");
      expect(pill).toHaveClass("bg-popover", "hover:bg-[color-mix(in_srgb,var(--foreground)_7%,var(--popover))]");
      expect(pill.className).not.toMatch(/hover:bg-wash|\btransition-/);
    });
  });

  describe("tablet tier", () => {
    beforeEach(() => {
      mockTier = "tablet";
    });

    it("the banner shows; no docked panel or empty state", () => {
      mockRun = makeRun({
        status: "awaiting_retry",
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "failed", errorMessage: "boom" })],
      });
      renderPage();
      expect(screen.getByTestId("run-attention-banner")).toBeInTheDocument();
      expect(screen.queryByTestId("run-node-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("node-detail-empty")).not.toBeInTheDocument();
    });

    it("a story run whose Tasks have all merged still reaches its Story Tasks list, through Details", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        status: "awaiting_human",
        graphSnapshot: {
          nodes: [
            { template_node_id: "a", label: "plan", executor_type: "ai", is_entrypoint: true, config_overrides: { story_task_set: "seed" } },
          ],
          edges: [],
        },
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "completed" })],
      });
      renderPage();

      expect(screen.queryByTestId("run-summary-story-tasks")).not.toBeInTheDocument();
      expect(screen.queryByTestId("node-detail-empty")).not.toBeInTheDocument();
      await user.click(screen.getByTestId("run-summary-details"));
      await user.click(await screen.findByTestId("run-details-story-tasks"));
      expect(await screen.findByRole("dialog", { name: "Story Tasks" })).toBeInTheDocument();
    });

    it("Escape on body does nothing on the tablet tier", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage("/runs/run-1?node=a");
      expect(screen.getByTestId("rundag-stub")).toHaveAttribute("data-selected", "a");

      fireEvent.keyDown(document.body, { key: "Escape" });

      // The sheet's own dialog closes itself on Escape; the docked listener must add nothing
      // beside it (no docked panel, no empty state).
      expect(screen.queryByTestId("run-node-panel")).not.toBeInTheDocument();
      expect(screen.queryByTestId("node-detail-empty")).not.toBeInTheDocument();
    });

    it("selecting a node opens the mobile-detail-overlay sheet", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "a", label: "step_one" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "a", status: "pending" })],
      });
      renderPage();

      await user.click(screen.getByText("step_one"));
      expect(screen.getByTestId("mobile-detail-overlay")).toBeInTheDocument();
      expect(screen.getByTestId("detail-panel")).toBeInTheDocument();
    });
  });

  describe("phone tier", () => {
    beforeEach(() => {
      mockTier = "phone";
    });

    it("shows the run's pending held approval in the mobile bar", () => {
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      mockGateStamps = [makeStamp("pending")];
      renderPage();

      expect(screen.getByTestId("run-summary-held-approval")).toHaveTextContent("round 1 of 2");
    });

    it("renders the mobile bar, not the header summary", () => {
      mockRun = makeRun({ graphSnapshot: makeSnapshot([{ id: "a" }]) });
      renderPage();
      expect(screen.getByTestId("run-summary-mobile-bar")).toBeInTheDocument();
      expect(screen.queryByTestId("run-summary")).not.toBeInTheDocument();
    });

    it("no banner; the bar keeps the attention button", () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      renderPage();
      expect(screen.queryByTestId("run-attention-banner")).not.toBeInTheDocument();
      expect(screen.getByTestId("run-attention-button")).toBeInTheDocument();
    });

    it("the info button opens the run-info-sheet", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({ promptText: "Add a thing", graphSnapshot: makeSnapshot([{ id: "a" }]) });
      renderPage();

      await user.click(screen.getByTestId("run-info-open-button"));
      expect(screen.getByTestId("run-info-sheet")).toBeInTheDocument();
    });

    it("never auto-opens a sheet even with an awaiting gate", async () => {
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      renderPage();

      await waitFor(() => expect(screen.getByTestId("rundag-stub")).toBeInTheDocument());
      expect(screen.queryByTestId("mobile-detail-overlay")).not.toBeInTheDocument();
      expect(screen.queryByTestId("run-info-sheet")).not.toBeInTheDocument();
    });

    it("the attention button opens the node sheet", async () => {
      const user = userEvent.setup();
      mockRun = makeRun({
        graphSnapshot: makeSnapshot([{ id: "gate", label: "review_gate", executorType: "human" }]),
        nodeExecutions: [makeExecution({ templateNodeId: "gate", status: "awaiting_human" })],
      });
      renderPage();

      await user.click(screen.getByTestId("run-attention-button"));
      expect(screen.getByTestId("mobile-detail-overlay")).toBeInTheDocument();
    });
  });
});
