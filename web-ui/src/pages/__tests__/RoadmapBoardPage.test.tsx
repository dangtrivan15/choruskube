import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { serveBoard } from "@/__tests__/serveBoard";
import RoadmapBoardPage from "@/pages/RoadmapBoardPage";
import type { EpicResponse, PageResponse, StoryResponse } from "@/lib/types";

// Spies on every `useSearchParams()` call in the rendered tree — mirrors
// RoadmapTimelinePage.test.tsx's identical spy; see that file's comment for why this captures the
// raw `URLSearchParams#toString()` output rather than just the parsed focus.
const searchParamsSpy = vi.hoisted(() => ({
  calls: [] as Array<{ init: unknown; options: unknown }>,
  latestSearch: "",
}));
vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useSearchParams: (...args: Parameters<typeof actual.useSearchParams>) => {
      const [params, setParams] = actual.useSearchParams(...args);
      searchParamsSpy.latestSearch = params.toString();
      const spiedSetParams: typeof setParams = (init, options) => {
        searchParamsSpy.calls.push({ init, options });
        setParams(init, options);
      };
      return [params, spiedSetParams];
    },
  };
});

// --- @/lib/api ---------------------------------------------------------
vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    getPage: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
import { api } from "@/lib/api";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  getPage: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
};

vi.mock("@/lib/toast-messages", () => ({
  showMutationToast: vi.fn((message: string, variant: string) => ({
    id: "mock-toast-id",
    timestamp: 0,
    message,
    variant,
  })),
}));
import { showMutationToast } from "@/lib/toast-messages";

// --- @/lib/stomp — capture the roadmap-items subscription callback -----
const stompState = vi.hoisted(() => ({
  callback: undefined as ((msg: { body: string }) => void) | undefined,
}));
vi.mock("@/lib/stomp", () => ({
  subscribe: (_topic: string, cb: (msg: { body: string }) => void) => {
    stompState.callback = cb;
    return () => {};
  },
}));

// --- @dnd-kit/core — capture onDragEnd so tests can simulate a drop ----
const dndState = vi.hoisted(() => ({
  onDragEnd: undefined as
    | ((event: {
        active: { id: string; data: { current?: { stage?: string } } };
        over: { id: string } | null;
        activatorEvent?: Event;
      }) => void)
    | undefined,
}));
vi.mock("@dnd-kit/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@dnd-kit/core")>();
  return {
    ...actual,
    DndContext: ({
      children,
      onDragEnd,
    }: {
      children: React.ReactNode;
      onDragEnd: (event: unknown) => void;
    }) => {
      dndState.onDragEnd = onDragEnd as typeof dndState.onDragEnd;
      return children;
    },
  };
});

function makeEpic(overrides: Partial<EpicResponse> = {}): EpicResponse {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    title: "Add dark mode",
    description: "Add a dark theme",
    motivation: null,
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    progress: { totalTasks: 3, doneTasks: 1, startedTasks: 1 },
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
    id: "22222222-2222-4222-8222-111111111111",
    epicId: "11111111-1111-4111-8111-111111111111",
    title: "Dark theme toggle",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 2, doneTasks: 1, startedTasks: 1 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

function makePage(content: EpicResponse[]): PageResponse<EpicResponse> {
  return {
    content,
    totalElements: content.length,
    totalPages: 1,
    size: 200,
    number: 0,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

beforeEach(() => {
  fireEvent.pointerDown(document);
  vi.clearAllMocks();
  mockApi.getPage.mockReset();
  mockApi.get.mockReset();
  mockApi.patch.mockReset();
  dndState.onDragEnd = undefined;
  stompState.callback = undefined;
  searchParamsSpy.calls = [];
  searchParamsSpy.latestSearch = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("RoadmapBoardPage", () => {
  it("pads the page through PageShell", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);

    renderWithProviders(<RoadmapBoardPage />);

    const heading = await screen.findByTestId("roadmap-board-heading");
    expect(heading.closest('[data-slot="page-shell"]')).not.toBeNull();
  });

  it("a failed load says so with Retry instead of an empty board", async () => {
    serveBoard(mockApi.getPage, [makeEpic({ title: "Back again" })]);
    mockApi.getPage.mockRejectedValueOnce(new Error("boom"));

    renderWithProviders(<RoadmapBoardPage />);

    expect(await screen.findByText("Failed to load the board.")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-board")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Back again")).toBeInTheDocument();
  });

  it("the board's loading, error and ready states share its spacing", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);
    mockApi.getPage.mockRejectedValueOnce(new Error("boom"));

    renderWithProviders(<RoadmapBoardPage />);

    const frame = (await screen.findByText("Failed to load the board.")).closest(".mt-4");
    expect(frame).not.toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect((await screen.findByTestId("roadmap-board")).closest(".mt-4")).toBe(frame);
  });

  it("an empty lane shows the compact empty state", async () => {
    serveBoard(mockApi.getPage, []);

    renderWithProviders(<RoadmapBoardPage />);

    expect(await screen.findByTestId("board-column-empty-backlog")).toHaveTextContent("No epics");
  });

  it("renders four columns with Epics placed by stage", async () => {
    const epics = [
      makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Backlog Epic", stage: "backlog" }),
      makeEpic({ id: "11111111-1111-4111-8111-222222222222", title: "In Progress Epic", stage: "in_progress" }),
      makeEpic({ id: "epic-3", title: "Rolled Out Epic", stage: "rolled_out" }),
    ];
    serveBoard(mockApi.getPage, epics);

    renderWithProviders(<RoadmapBoardPage />);

    await waitFor(() => expect(screen.getByTestId("roadmap-board")).toBeInTheDocument());

    expect(
      within(screen.getByTestId("board-column-backlog")).getByText("Backlog Epic")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-in_progress")).getByText("In Progress Epic")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-rolled_out")).getByText("Rolled Out Epic")
    ).toBeInTheDocument();
  });

  it("an Epic whose Tasks are all done shows in Done until it is rolled out", async () => {
    const epics = [
      makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Finished Epic", stage: "in_progress", progress: { totalTasks: 3, doneTasks: 3, startedTasks: 3 } }),
      makeEpic({ id: "11111111-1111-4111-8111-222222222222", title: "Shipped Epic", stage: "rolled_out", progress: { totalTasks: 3, doneTasks: 3, startedTasks: 3 } }),
    ];
    serveBoard(mockApi.getPage, epics);

    renderWithProviders(<RoadmapBoardPage />);

    await waitFor(() => expect(screen.getByTestId("roadmap-board")).toBeInTheDocument());
    expect(within(screen.getByTestId("board-column-done")).getByText("Finished Epic")).toBeInTheDocument();
    expect(within(screen.getByTestId("board-column-rolled_out")).getByText("Shipped Epic")).toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("0");
  });

  it("a Done card dropped on In Progress is refused; dropped on Rolled Out it rolls out", async () => {
    const epic = makeEpic({
      id: "11111111-1111-4111-8111-111111111111",
      title: "Finished Epic",
      stage: "backlog",
      progress: { totalTasks: 3, doneTasks: 3, startedTasks: 3 },
    });
    serveBoard(mockApi.getPage, [epic]);
    mockApi.patch.mockResolvedValueOnce({ ...epic, stage: "rolled_out" });

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Finished Epic")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });
    expect(mockApi.patch).not.toHaveBeenCalled();
    expect(showMutationToast).toHaveBeenCalledWith(expect.stringContaining("Tasks are all done"), "info");

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "rolled_out" },
    });
    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/epics/11111111-1111-4111-8111-111111111111/stage", { stage: "rolled_out" })
    );
  });

  it("expanding a card fetches and shows its Stories' mini progress", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);
    mockApi.get.mockResolvedValueOnce([makeStory()]);

    renderWithProviders(<RoadmapBoardPage />);
    const user = userEvent.setup();

    await waitFor(() => expect(screen.getByTestId("epic-board-card-expand")).toBeInTheDocument());
    await user.click(screen.getByTestId("epic-board-card-expand"));

    await waitFor(() => expect(screen.getByTestId("epic-board-card-story")).toBeInTheDocument());
    expect(screen.getByTestId("epic-board-card-story-progress")).toHaveTextContent("1/2");
    expect(mockApi.get).toHaveBeenCalledWith("/epics/11111111-1111-4111-8111-111111111111/stories");
  });

  it("a successful drag calls the stage-update mutation and the card ends up in the new column", async () => {
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Movable Epic", stage: "backlog" });
    // 1st call: initial load. 2nd call: the refetch `onSettled` triggers after the
    // mutation resolves — reflects the server's new persisted stage, like a real backend would.
    const board = serveBoard(mockApi.getPage, [epic]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...epic, stage: "in_progress" }]);
      return { ...epic, stage: "in_progress" };
    });

    renderWithProviders(<RoadmapBoardPage />);

    await waitFor(() => expect(screen.getByText("Movable Epic")).toBeInTheDocument());
    expect(dndState.onDragEnd).toBeDefined();

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    // `mutate()` kicks off `onMutate` asynchronously — the underlying api.patch
    // call is not necessarily made in the same tick as the onDragEnd call above.
    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/epics/11111111-1111-4111-8111-111111111111/stage", { stage: "in_progress" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Movable Epic")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-backlog")).queryByText("Movable Epic")
    ).not.toBeInTheDocument();
  });

  it("dropping a card back into its own column is a no-op and does not call the mutation", async () => {
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Stationary Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [epic]);

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Stationary Epic")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "backlog" },
    });

    expect(mockApi.patch).not.toHaveBeenCalled();
  });

  it("a failed mutation rolls the card back to its original column", async () => {
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Rollback Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [epic]);
    mockApi.patch.mockRejectedValueOnce(new Error("boom"));

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Rollback Epic")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    // The mutation must actually run (and fail) — otherwise this assertion would
    // pass trivially, since the card started in "backlog" and never left.
    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/epics/11111111-1111-4111-8111-111111111111/stage", { stage: "in_progress" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-backlog")).getByText("Rollback Epic")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-in_progress")).queryByText("Rollback Epic")
    ).not.toBeInTheDocument();
  });

  describe("a moved card", () => {
    const keyboardDrop = (over: string) =>
      act(() =>
        dndState.onDragEnd!({
          active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
          over: { id: over },
          activatorEvent: new KeyboardEvent("keydown", { code: "Space" }),
        })
      );
    const cardIn = (lane: string) =>
      within(screen.getByTestId(`board-column-${lane}`)).findByTestId("epic-board-card");

    async function renderFocused(epic: EpicResponse) {
      serveBoard(mockApi.getPage, [epic]);
      renderWithProviders(<RoadmapBoardPage />);
      const card = await screen.findByTestId("epic-board-card");
      act(() => card.focus());
      expect(document.activeElement).toBe(card);
      return card;
    }

    it("a card moved with the keyboard keeps focus in its new lane", async () => {
      mockApi.patch.mockReturnValue(new Promise(() => {}));
      await renderFocused(makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog" }));

      keyboardDrop("in_progress");

      const moved = await cardIn("in_progress");
      expect(document.activeElement).toBe(moved);
    });

    it("a pointer drop moves the card and leaves focus alone", async () => {
      mockApi.patch.mockReturnValue(new Promise(() => {}));
      await renderFocused(makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog" }));

      act(() =>
        dndState.onDragEnd!({
          active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
          over: { id: "in_progress" },
          activatorEvent: new MouseEvent("pointerdown"),
        })
      );

      const moved = await cardIn("in_progress");
      expect(document.activeElement).not.toBe(moved);
    });

    it("a refused keyboard drop keeps focus where it was (regression guard)", async () => {
      const card = await renderFocused(
        makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog", progress: { totalTasks: 3, doneTasks: 3, startedTasks: 3 } })
      );

      keyboardDrop("in_progress");

      expect(showMutationToast).toHaveBeenCalledWith(expect.stringContaining("Tasks are all done"), "info");
      expect(screen.getByTestId("epic-board-card")).toBe(card);
      expect(document.activeElement).toBe(card);
    });

    it("a keyboard-moved card whose PATCH fails keeps focus after the rollback", async () => {
      // Rejected only once the card has moved: a PATCH that fails at once rolls back before the
      // optimistic move ever renders, and the card never leaves its lane.
      let rejectPatch!: (error: Error) => void;
      mockApi.patch.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        })
      );
      await renderFocused(makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog" }));

      keyboardDrop("in_progress");
      await cardIn("in_progress");
      await act(async () => rejectPatch(new Error("boom")));

      await waitFor(() => expect(showMutationToast).toHaveBeenCalledWith("Failed to move epic", "error"));
      const back = await cardIn("backlog");
      await waitFor(() => expect(document.activeElement).toBe(back));
    });

    it("a rollback's remount leaves focus on a control the user moved to", async () => {
      let rejectPatch!: (error: Error) => void;
      mockApi.patch.mockReturnValueOnce(
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        })
      );
      await renderFocused(makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog" }));

      keyboardDrop("in_progress");
      await cardIn("in_progress");
      const toggle = screen.getByTestId("ready-to-start-toggle");
      act(() => toggle.focus());
      await act(async () => rejectPatch(new Error("boom")));

      await waitFor(() => expect(showMutationToast).toHaveBeenCalledWith("Failed to move epic", "error"));
      await cardIn("backlog");
      expect(document.activeElement).toBe(toggle);
    });

    it("an expanded card a live update moves stays expanded", async () => {
      const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", stage: "backlog" });
      serveBoard(mockApi.getPage, [epic]);
      mockApi.get.mockResolvedValue([makeStory({ id: "22222222-2222-4222-8222-111111111111", title: "Live Story" })]);
      const user = userEvent.setup();
      renderWithProviders(<RoadmapBoardPage />);

      await user.click(await screen.findByTestId("epic-board-card-expand"));
      expect(
        await within(screen.getByTestId("board-column-backlog")).findByTestId("epic-board-card-story")
      ).toHaveTextContent("Live Story");

      serveBoard(mockApi.getPage, [{ ...epic, stage: "in_progress" }]);
      act(() => stompState.callback!({ body: "{}" }));

      const row = await within(screen.getByTestId("board-column-in_progress")).findByTestId(
        "epic-board-card-story"
      );
      expect(row).toHaveTextContent("Live Story");
    });
  });

  it("a roadmap-items STOMP message triggers a refetch", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(4));
    expect(stompState.callback).toBeDefined();

    stompState.callback!({ body: "{}" });

    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(8));
  });

  // --- "Ready to start" filter ---

  it("toggling the filter reduces visible cards per column", async () => {
    const readyEpic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Ready Epic", stage: "backlog" });
    const blockedEpic = makeEpic({ id: "11111111-1111-4111-8111-222222222222", title: "Blocked Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [readyEpic, blockedEpic], { isReady: (e) => e.id === "11111111-1111-4111-8111-111111111111" });

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Blocked Epic")).toBeInTheDocument());

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));

    await waitFor(() => expect(screen.queryByText("Blocked Epic")).not.toBeInTheDocument());
    expect(screen.getByText("Ready Epic")).toBeInTheDocument();
  });

  it("existing drag-and-drop still works with the toggle off (regression guard)", async () => {
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Off-State Movable Epic", stage: "backlog" });
    const board = serveBoard(mockApi.getPage, [epic]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...epic, stage: "in_progress" }]);
      return { ...epic, stage: "in_progress" };
    });

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Off-State Movable Epic")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Off-State Movable Epic")
      ).toBeInTheDocument()
    );
  });

  it("dragging a card with the 'Ready to start' toggle ON optimistically updates the filtered (readyOnly: true) board before the mutation resolves", async () => {
    // If the optimistic update wrote to the unfiltered columns while the board renders the
    // filtered ones, the move would not show until the mutation settles — so asserting it *before*
    // the patch resolves proves the write reached the filtered columns.
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Ready Movable Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [epic]);
    let resolvePatch: (value: EpicResponse) => void;
    mockApi.patch.mockReturnValueOnce(
      new Promise<EpicResponse>((resolve) => {
        resolvePatch = resolve;
      })
    );

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Ready Movable Epic")).toBeInTheDocument());

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));
    await waitFor(() =>
      expect(mockApi.getPage).toHaveBeenLastCalledWith(
        expect.stringContaining("readiness=READY"),
        expect.anything()
      )
    );

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Ready Movable Epic")
      ).toBeInTheDocument()
    );

    resolvePatch!({ ...epic, stage: "in_progress" });
  });

  it("dragging a card with the toggle OFF optimistically updates the unfiltered (readyOnly: false) board before the mutation resolves", async () => {
    // Companion to the ON-state case above: the unfiltered columns move the same way.
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Off Movable Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [epic]);
    let resolvePatch: (value: EpicResponse) => void;
    mockApi.patch.mockReturnValueOnce(
      new Promise<EpicResponse>((resolve) => {
        resolvePatch = resolve;
      })
    );

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Off Movable Epic")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "11111111-1111-4111-8111-111111111111", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Off Movable Epic")
      ).toBeInTheDocument()
    );

    resolvePatch!({ ...epic, stage: "in_progress" });
  });

  it("shows filter-aware empty-column copy for empty stages when the 'Ready to start' filter is active", async () => {
    const epic = makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Ready Epic", stage: "backlog" });
    serveBoard(mockApi.getPage, [epic]);

    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(screen.getByText("Ready Epic")).toBeInTheDocument());
    expect(
      within(screen.getByTestId("board-column-in_progress")).getByText("No epics")
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Nothing ready in this stage")
      ).toBeInTheDocument()
    );
  });

  // --- Focus / RoadmapViewControls wiring ---

  describe("focus", () => {
    it("with ?epic=11111111-1111-4111-8111-111111111111 in the URL, that Epic's card receives the highlight/isFocused treatment", async () => {
      const epics = [
        makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Focused Epic" }),
        makeEpic({ id: "11111111-1111-4111-8111-222222222222", title: "Other Epic" }),
      ];
      serveBoard(mockApi.getPage, epics);

      renderWithProviders(<RoadmapBoardPage />, { initialEntries: ["/roadmap/board?epic=11111111-1111-4111-8111-111111111111"] });

      await waitFor(() =>
        expect(screen.getByText("Focused Epic").closest('[data-testid="epic-board-card"]')).toHaveAttribute(
          "data-focused",
          "true",
        )
      );
      expect(screen.getByText("Other Epic").closest('[data-testid="epic-board-card"]')).toHaveAttribute(
        "data-focused",
        "false",
      );
    });

    it("clicking a card updates the epic query param via history replace, not push", async () => {
      serveBoard(mockApi.getPage, [makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Clickable Epic" })]);
      const user = userEvent.setup();

      renderWithProviders(<RoadmapBoardPage />);
      await waitFor(() => expect(screen.getByText("Clickable Epic")).toBeInTheDocument());

      // Not the title — that is a Link to the Epic detail page and stops the click precisely so it
      // does not also focus. The progress line is card body that carries no navigation of its own.
      await user.click(screen.getByTestId("epic-board-card-progress"));

      await waitFor(() => expect(searchParamsSpy.latestSearch).toBe("epic=11111111-1111-4111-8111-111111111111"));
      expect(searchParamsSpy.calls[searchParamsSpy.calls.length - 1]?.options).toEqual({ replace: true });
    });

    it("with ?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111, that Epic's card renders expanded with 22222222-2222-4222-8222-111111111111 highlighted", async () => {
      serveBoard(mockApi.getPage, [makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Story-Focused Epic" })]);
      mockApi.get.mockResolvedValue([
        makeStory({ id: "22222222-2222-4222-8222-111111111111", title: "The Focused Story" }),
        makeStory({ id: "22222222-2222-4222-8222-222222222222", title: "Another Story" }),
      ]);

      renderWithProviders(<RoadmapBoardPage />, {
        initialEntries: ["/roadmap/board?epic=11111111-1111-4111-8111-111111111111&story=22222222-2222-4222-8222-111111111111"],
      });

      await waitFor(() => expect(screen.getByTestId("epic-board-card-stories")).toBeInTheDocument());
      const rows = screen.getAllByTestId("epic-board-card-story");
      const focusedRow = rows.find((r) => r.getAttribute("data-story-id") === "22222222-2222-4222-8222-111111111111")!;
      const otherRow = rows.find((r) => r.getAttribute("data-story-id") === "22222222-2222-4222-8222-222222222222")!;
      expect(focusedRow).toHaveAttribute("data-focused", "true");
      expect(otherRow).toHaveAttribute("data-focused", "false");
    });

    it("an epic/story param matching no loaded Epic renders exactly like the no-focus case", async () => {
      serveBoard(mockApi.getPage, [makeEpic({ id: "11111111-1111-4111-8111-111111111111", title: "Unfocused Epic" })]);

      renderWithProviders(<RoadmapBoardPage />, {
        initialEntries: ["/roadmap/board?epic=does-not-exist&story=also-does-not-exist"],
      });

      await waitFor(() => expect(screen.getByText("Unfocused Epic")).toBeInTheDocument());
      expect(
        screen.getByText("Unfocused Epic").closest('[data-testid="epic-board-card"]')
      ).toHaveAttribute("data-focused", "false");
      expect(screen.queryByTestId("epic-board-card-stories")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
    });
  });
});

describe("RoadmapBoardPage frame and page enter", () => {
  const enterIndex = (el: Element) => (el as HTMLElement).style.getPropertyValue("--enter-i");

  it("the heading names the roadmap; the controls name the slice", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);
    renderWithProviders(<RoadmapBoardPage />);
    expect(screen.getByTestId("roadmap-board-heading")).toHaveTextContent(/^Roadmap$/);
    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("roadmap-level-select")).toHaveTextContent("Epics");
    await screen.findByTestId("roadmap-board");
  });

  it("Ready sits on the toolbar row with no rule beside it", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);
    renderWithProviders(<RoadmapBoardPage />);
    const toolbar = document.querySelector<HTMLElement>('[data-slot="page-header-toolbar"]')!;
    expect(within(toolbar).getByTestId("ready-to-start-toggle")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="separator"]')).toBeNull();
    await screen.findByTestId("roadmap-board");
  });

  it("the page rises: header at 0, then the board as one at 1; no column rises", async () => {
    serveBoard(mockApi.getPage, [makeEpic()]);
    renderWithProviders(<RoadmapBoardPage />);
    const header = screen.getByTestId("roadmap-board-heading").closest('[data-slot="page-header"]')!;
    expect(header).toHaveClass("motion-enter");
    expect(enterIndex(header)).toBe("0");
    const board = await screen.findByTestId("roadmap-board");
    expect(board).toHaveClass("motion-enter");
    expect(enterIndex(board)).toBe("1");
    expect(screen.getByTestId("board-column-backlog")).not.toHaveClass("motion-enter");
  });

  it("a loading board keeps the board's 15rem columns and sideways scroll, so it doesn't jump when it loads", () => {
    mockApi.getPage.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<RoadmapBoardPage />);
    const bars = [...document.querySelectorAll('[data-slot="skeleton"]')];
    expect(bars).toHaveLength(4);
    expect(bars[0].parentElement).toHaveClass(
      "grid",
      "auto-cols-[minmax(15rem,1fr)]",
      "grid-flow-col",
      "gap-x-4",
      "overflow-x-auto",
    );
    for (const bar of bars) expect(bar).not.toHaveClass("flex-1");
  });

  it("loading then loaded keeps one mounted page", async () => {
    let resolve!: (page: PageResponse<EpicResponse>) => void;
    mockApi.getPage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithProviders(<RoadmapBoardPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makePage([makeEpic()])));
    const board = await screen.findByTestId("roadmap-board");
    expect(shell.contains(board)).toBe(true);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
  });

  describe("a focused card's scroll", () => {
    let scrollIntoView: ReturnType<typeof vi.fn>;
    beforeEach(() => {
      scrollIntoView = vi.fn();
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        writable: true,
        value: scrollIntoView,
      });
      serveBoard(mockApi.getPage, [makeEpic({ id: "11111111-1111-4111-8111-111111111111" })]);
    });
    afterEach(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });

    it("scrolls into view without motion under reduced motion", async () => {
      vi.stubGlobal("matchMedia", (query: string) => ({
        matches: query.includes("prefers-reduced-motion"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: ["/roadmap/board?epic=11111111-1111-4111-8111-111111111111"] });
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "nearest" });
    });

    it("scrolls smoothly when motion is allowed", async () => {
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: ["/roadmap/board?epic=11111111-1111-4111-8111-111111111111"] });
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "nearest" });
    });
  });
});

describe("RoadmapBoardPage columns page on their own", () => {
  const backlogEpics = (n: number) =>
    Array.from({ length: n }, (_, i) => makeEpic({ id: `epic-${i}`, title: `Epic ${i}`, stage: "backlog" }));
  const cards = (lane: string) =>
    within(screen.getByTestId(`board-column-${lane}`)).queryAllByTestId("epic-board-card");

  it("each column counts its own lane, not what the board loaded", async () => {
    serveBoard(mockApi.getPage, [
      ...backlogEpics(51),
      makeEpic({ id: "wip", stage: "in_progress" }),
      makeEpic({ id: "fin", stage: "backlog", progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
    ]);

    renderWithProviders(<RoadmapBoardPage />);

    await waitFor(() => expect(cards("backlog")).toHaveLength(50));
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("1");
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("1");
    expect(screen.getByTestId("board-column-count-rolled_out")).toHaveTextContent("0");
  });

  it("a column with exactly 50 shows no Show more", async () => {
    serveBoard(mockApi.getPage, backlogEpics(50));

    renderWithProviders(<RoadmapBoardPage />);

    await waitFor(() => expect(cards("backlog")).toHaveLength(50));
    expect(screen.queryByTestId("board-column-more-backlog")).not.toBeInTheDocument();
    expect(screen.queryByText(/Show \d+ more/)).not.toBeInTheDocument();
  });

  it("a column with 51 shows Show 1 more, and it appends the last card", async () => {
    serveBoard(mockApi.getPage, backlogEpics(51));
    const user = userEvent.setup();
    renderWithProviders(<RoadmapBoardPage />);

    const more = await screen.findByTestId("board-column-more-backlog");
    expect(more).toHaveTextContent("Show 1 more");
    expect(cards("backlog")).toHaveLength(50);

    await user.click(more);

    await waitFor(() => expect(cards("backlog")).toHaveLength(51));
    expect(screen.queryByTestId("board-column-more-backlog")).not.toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("51");
    expect(mockApi.getPage).toHaveBeenCalledWith("/epics?lane=backlog", { page: 1, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
  });

  it("a card that came in on page 2 moves to its new column at once, and a refusal puts it back", async () => {
    serveBoard(mockApi.getPage, backlogEpics(51));
    let rejectPatch!: (error: Error) => void;
    mockApi.patch.mockReturnValueOnce(new Promise((_resolve, reject) => (rejectPatch = reject)));
    const user = userEvent.setup();
    renderWithProviders(<RoadmapBoardPage />);
    await user.click(await screen.findByTestId("board-column-more-backlog"));
    await screen.findByText("Epic 50");

    dndState.onDragEnd!({
      active: { id: "epic-50", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await within(screen.getByTestId("board-column-in_progress")).findByText("Epic 50");
    expect(cards("backlog")).toHaveLength(50);
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("50");
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("1");

    await act(async () => rejectPatch(new Error("refused")));

    await within(screen.getByTestId("board-column-backlog")).findByText("Epic 50");
    expect(cards("in_progress")).toHaveLength(0);
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("0");
  });

  it("turning Ready on asks every column again with the filter", async () => {
    serveBoard(mockApi.getPage, backlogEpics(2));
    const user = userEvent.setup();
    renderWithProviders(<RoadmapBoardPage />);
    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(4));

    await user.click(screen.getByTestId("ready-to-start-toggle"));

    await waitFor(() => {
      for (const lane of ["backlog", "in_progress", "done", "rolled_out"]) {
        expect(mockApi.getPage).toHaveBeenCalledWith(`/epics?lane=${lane}&readiness=READY`, { page: 0, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
      }
    });
  });
});

describe("RoadmapBoardPage focus and ordering past the first page", () => {
  const LANE_DIGIT = { backlog: "1", in_progress: "2", rolled_out: "3" } as const;
  const laneId = (stage: keyof typeof LANE_DIGIT, i: number) =>
    `${String(i).padStart(8, "0")}-0000-4000-8000-${LANE_DIGIT[stage].repeat(12)}`;
  const GONE_ID = "88888888-0000-4000-8000-888888888888";
  const LATE_ID = "99999999-0000-4000-8000-999999999999";
  const inLane = (n: number, stage: keyof typeof LANE_DIGIT) =>
    Array.from({ length: n }, (_, i) =>
      makeEpic({
        id: laneId(stage, i),
        title: `${stage} ${i}`,
        stage,
        // Newest change first, so a higher index is older.
        updatedAt: new Date(Date.UTC(2026, 11, 1) - i * 60_000).toISOString(),
      }),
    );
  const cards = (lane: string) =>
    within(screen.getByTestId(`board-column-${lane}`)).queryAllByTestId("epic-board-card");

  it("a dropped card is on top of the target column after the settle refetch", async () => {
    const wip = inLane(51, "in_progress");
    const moving = makeEpic({ id: "moving", title: "Moving Epic", stage: "backlog", updatedAt: "2020-01-01T00:00:00Z" });
    const board = serveBoard(mockApi.getPage, [...wip, moving]);
    mockApi.patch.mockImplementationOnce(async () => {
      // The write advances updatedAt, which is what the board's sort reads.
      board.set([...wip, { ...moving, stage: "in_progress", updatedAt: "2026-12-27T00:00:00Z" }]);
      return { ...moving, stage: "in_progress" };
    });
    renderWithProviders(<RoadmapBoardPage />);
    await screen.findByText("Moving Epic");

    dndState.onDragEnd!({
      active: { id: "moving", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() => expect(mockApi.patch).toHaveBeenCalled());
    const firstIn = () => cards("in_progress")[0];
    await waitFor(() => expect(firstIn()).toHaveTextContent("Moving Epic"));
    // The refetch after the settle asks again and the card is still first.
    await waitFor(() => expect(mockApi.getPage.mock.calls.length).toBeGreaterThanOrEqual(8));
    await waitFor(() => expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("52"));
    expect(firstIn()).toHaveTextContent("Moving Epic");
    expect(cards("in_progress")).toHaveLength(50);
  });

  it("Show more does not scroll the board back to the focused card", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scrollIntoView });
    try {
      serveBoard(mockApi.getPage, inLane(51, "backlog"));
      const user = userEvent.setup();
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${laneId("backlog", 0)}`] });
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));

      await user.click(await screen.findByTestId("board-column-more-backlog"));
      await waitFor(() => expect(cards("backlog")).toHaveLength(51));

      expect(scrollIntoView).toHaveBeenCalledTimes(1);
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  describe("a deep link to an Epic past its column's first page", () => {
    const late = makeEpic({ id: LATE_ID, title: "Late Shipped Epic", stage: "rolled_out", updatedAt: "2019-01-01T00:00:00Z" });
    const serveLate = () => {
      serveBoard(mockApi.getPage, [...inLane(51, "rolled_out"), late]);
      mockApi.get.mockImplementation((path: string) =>
        path === `/epics/${LATE_ID}` ? Promise.resolve(late) : Promise.reject(new Error("not found")),
      );
    };

    it("is fetched, shown first in its lane, focused, and keeps Graph enabled", async () => {
      serveLate();
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${LATE_ID}`] });

      await waitFor(() => expect(cards("rolled_out")[0]).toHaveTextContent("Late Shipped Epic"));
      expect(cards("rolled_out")[0]).toHaveAttribute("data-focused", "true");
      expect(cards("rolled_out")).toHaveLength(51);
      expect(screen.getByTestId("roadmap-graph-action")).toBeEnabled();
      expect(screen.getByTestId("board-column-count-rolled_out")).toHaveTextContent("52");
    });

    it("shows once when its own page loads", async () => {
      serveLate();
      const user = userEvent.setup();
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${LATE_ID}`] });
      await waitFor(() => expect(cards("rolled_out")[0]).toHaveTextContent("Late Shipped Epic"));

      await user.click(screen.getByTestId("board-column-more-rolled_out"));

      await waitFor(() => expect(cards("rolled_out")).toHaveLength(52));
      expect(screen.getAllByText("Late Shipped Epic")).toHaveLength(1);
    });

    it("stays unfocused when the fetch fails", async () => {
      serveBoard(mockApi.getPage, inLane(51, "rolled_out"));
      mockApi.get.mockRejectedValue(new Error("not found"));
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${GONE_ID}`] });

      await waitFor(() => expect(cards("rolled_out")).toHaveLength(50));
      await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(`/epics/${GONE_ID}`));
      expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
      expect(screen.queryAllByTestId("epic-board-card").some((c) => c.getAttribute("data-focused") === "true")).toBe(false);
    });
  });

  describe("a focus that is not a UUID", () => {
    const wip = () => inLane(2, "backlog");

    it.each(["../runs/x", "..%2Fruns%2Fx", "x/../../runs/x", "not-a-uuid"])(
      "?epic=%s focuses nothing and requests nothing outside /epics/{uuid}",
      async (bad) => {
        serveBoard(mockApi.getPage, wip());
        renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${encodeURIComponent(bad)}`] });

        await waitFor(() => expect(cards("backlog")).toHaveLength(2));
        await new Promise((r) => setTimeout(r, 50));

        expect(mockApi.get).not.toHaveBeenCalled();
        const paths = [...mockApi.getPage.mock.calls, ...mockApi.get.mock.calls].map((c) => String(c[0]));
        expect(paths.every((p) => /^\/epics(\?|\/[0-9a-f-]{36}$)/.test(p))).toBe(true);
        expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
        expect(screen.queryAllByTestId("epic-board-card").some((c) => c.getAttribute("data-focused") === "true")).toBe(false);
      },
    );

    it("?story=../runs/x is dropped even beside a valid Epic", async () => {
      serveBoard(mockApi.getPage, wip());
      renderWithProviders(<RoadmapBoardPage />, {
        initialEntries: [`/roadmap/board?epic=${laneId("backlog", 0)}&story=${encodeURIComponent("../runs/x")}`],
      });

      await waitFor(() => expect(cards("backlog")[0]).toHaveAttribute("data-focused", "true"));
      expect(screen.queryByTestId("epic-board-card-stories")).not.toBeInTheDocument();
      expect(mockApi.get).not.toHaveBeenCalled();
    });

    it("ignores a fetched Epic whose id is not the one asked for", async () => {
      serveBoard(mockApi.getPage, inLane(1, "backlog"));
      const other = makeEpic({ id: GONE_ID, title: "Someone Else's Epic", stage: "rolled_out" });
      mockApi.get.mockResolvedValue(other);
      renderWithProviders(<RoadmapBoardPage />, { initialEntries: [`/roadmap/board?epic=${LATE_ID}`] });

      await waitFor(() => expect(mockApi.get).toHaveBeenCalledWith(`/epics/${LATE_ID}`));
      await new Promise((r) => setTimeout(r, 50));

      expect(screen.queryByText("Someone Else's Epic")).not.toBeInTheDocument();
      expect(screen.getByTestId("roadmap-graph-action")).toBeDisabled();
    });
  });
});
