import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { serveBoard } from "@/__tests__/serveBoard";
import StoryBoardPage from "@/pages/StoryBoardPage";
import type { PageResponse, StoryResponse, TaskResponse } from "@/lib/types";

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

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "Add a dark theme toggle",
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

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Implement toggle component",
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

function makePage(content: StoryResponse[]): PageResponse<StoryResponse> {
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
});

describe("StoryBoardPage", () => {
  it("pads the page through PageShell", async () => {
    serveBoard(mockApi.getPage, [makeStory()]);

    renderWithProviders(<StoryBoardPage />);

    const heading = await screen.findByTestId("story-board-heading");
    expect(heading.closest('[data-slot="page-shell"]')).not.toBeNull();
  });

  it("renders four columns with Stories grouped by stage", async () => {
    const stories = [
      makeStory({ id: "story-1", title: "Backlog Story", stage: "backlog" }),
      makeStory({ id: "story-2", title: "In Progress Story", stage: "in_progress" }),
      makeStory({ id: "story-3", title: "Rolled Out Story", stage: "rolled_out" }),
    ];
    serveBoard(mockApi.getPage, stories);

    renderWithProviders(<StoryBoardPage />);

    await waitFor(() => expect(screen.getByTestId("story-board")).toBeInTheDocument());

    expect(
      within(screen.getByTestId("board-column-backlog")).getByText("Backlog Story")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-in_progress")).getByText("In Progress Story")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-rolled_out")).getByText("Rolled Out Story")
    ).toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("0");
  });

  it("a Story whose Tasks are all done shows in Done whatever its stage, until it is rolled out", async () => {
    const stories = [
      makeStory({ id: "story-1", title: "Finished In Backlog", stage: "backlog", progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
      makeStory({ id: "story-2", title: "Finished In Progress", stage: "in_progress", progress: { totalTasks: 1, doneTasks: 1, startedTasks: 1 } }),
      makeStory({ id: "story-3", title: "Finished And Shipped", stage: "rolled_out", progress: { totalTasks: 1, doneTasks: 1, startedTasks: 1 } }),
      makeStory({ id: "story-4", title: "Not Planned Yet", stage: "backlog", progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 } }),
    ];
    serveBoard(mockApi.getPage, stories);

    renderWithProviders(<StoryBoardPage />);

    await waitFor(() => expect(screen.getByTestId("story-board")).toBeInTheDocument());
    const done = within(screen.getByTestId("board-column-done"));
    expect(done.getByText("Finished In Backlog")).toBeInTheDocument();
    expect(done.getByText("Finished In Progress")).toBeInTheDocument();
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("2");
    expect(
      within(screen.getByTestId("board-column-rolled_out")).getByText("Finished And Shipped")
    ).toBeInTheDocument();
    expect(within(screen.getByTestId("board-column-backlog")).getByText("Not Planned Yet")).toBeInTheDocument();
    expect(screen.getByTestId("board-column-done-caption")).toBeInTheDocument();
  });

  it.each(["backlog", "in_progress"])(
    "dropping a Done card on %s is refused with a toast and writes nothing",
    async (target) => {
      const story = makeStory({
        id: "story-1",
        title: "Finished Story",
        stage: "in_progress",
        progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 },
      });
      serveBoard(mockApi.getPage, [story]);

      renderWithProviders(<StoryBoardPage />);
      await waitFor(() => expect(screen.getByText("Finished Story")).toBeInTheDocument());

      dndState.onDragEnd!({
        active: { id: "story-1", data: { current: { stage: "in_progress" } } },
        over: { id: target },
      });

      expect(mockApi.patch).not.toHaveBeenCalled();
      expect(showMutationToast).toHaveBeenCalledWith(expect.stringContaining("Tasks are all done"), "info");
      expect(within(screen.getByTestId("board-column-done")).getByText("Finished Story")).toBeInTheDocument();
    }
  );

  it("dropping a Done card on Rolled Out rolls it out", async () => {
    const story = makeStory({
      id: "story-1",
      title: "Finished Story",
      stage: "backlog",
      progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 },
    });
    const board = serveBoard(mockApi.getPage, [story]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...story, stage: "rolled_out" }]);
      return { ...story, stage: "rolled_out" };
    });

    renderWithProviders(<StoryBoardPage />);
    await waitFor(() => expect(screen.getByText("Finished Story")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "story-1", data: { current: { stage: "backlog" } } },
      over: { id: "rolled_out" },
    });

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/stories/story-1/stage", { stage: "rolled_out" })
    );
    await waitFor(() =>
      expect(within(screen.getByTestId("board-column-rolled_out")).getByText("Finished Story")).toBeInTheDocument()
    );
  });

  it("a successful drag calls the stage-update mutation and the card ends up in the new column", async () => {
    const story = makeStory({ id: "story-1", title: "Movable Story", stage: "backlog" });
    // 1st call: initial load. 2nd call: the refetch `onSettled` triggers after the
    // mutation resolves — reflects the server's new persisted stage, like a real backend would.
    const board = serveBoard(mockApi.getPage, [story]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...story, stage: "in_progress" }]);
      return { ...story, stage: "in_progress" };
    });

    renderWithProviders(<StoryBoardPage />);

    await waitFor(() => expect(screen.getByText("Movable Story")).toBeInTheDocument());
    expect(dndState.onDragEnd).toBeDefined();

    dndState.onDragEnd!({
      active: { id: "story-1", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/stories/story-1/stage", { stage: "in_progress" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Movable Story")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-backlog")).queryByText("Movable Story")
    ).not.toBeInTheDocument();
  });

  it("an expanded Story a successful drag moves stays expanded", async () => {
    const story = makeStory({ id: "story-1", title: "Movable Story", stage: "backlog" });
    const board = serveBoard(mockApi.getPage, [story]);
    mockApi.get.mockResolvedValue([makeTask({ id: "task-1", title: "Toggle Task" })]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...story, stage: "in_progress" }]);
      return { ...story, stage: "in_progress" };
    });
    const user = userEvent.setup();

    renderWithProviders(<StoryBoardPage />);
    await user.click(await screen.findByTestId("story-board-card-expand"));
    expect(
      await within(screen.getByTestId("board-column-backlog")).findByTestId("story-board-card-task")
    ).toHaveTextContent("Toggle Task");

    act(() =>
      dndState.onDragEnd!({
        active: { id: "story-1", data: { current: { stage: "backlog" } } },
        over: { id: "in_progress" },
      })
    );

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/stories/story-1/stage", { stage: "in_progress" })
    );
    const row = await within(screen.getByTestId("board-column-in_progress")).findByTestId(
      "story-board-card-task"
    );
    expect(row).toHaveTextContent("Toggle Task");
  });

  it("dropping a card back into its own column is a no-op and does not call the mutation", async () => {
    const story = makeStory({ id: "story-1", title: "Stationary Story", stage: "backlog" });
    serveBoard(mockApi.getPage, [story]);

    renderWithProviders(<StoryBoardPage />);
    await waitFor(() => expect(screen.getByText("Stationary Story")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "story-1", data: { current: { stage: "backlog" } } },
      over: { id: "backlog" },
    });

    expect(mockApi.patch).not.toHaveBeenCalled();
  });

  it("a failed mutation rolls the card back to its original column", async () => {
    const story = makeStory({ id: "story-1", title: "Rollback Story", stage: "backlog" });
    serveBoard(mockApi.getPage, [story]);
    mockApi.patch.mockRejectedValueOnce(new Error("boom"));

    renderWithProviders(<StoryBoardPage />);
    await waitFor(() => expect(screen.getByText("Rollback Story")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "story-1", data: { current: { stage: "backlog" } } },
      over: { id: "in_progress" },
    });

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/stories/story-1/stage", { stage: "in_progress" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-backlog")).getByText("Rollback Story")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-in_progress")).queryByText("Rollback Story")
    ).not.toBeInTheDocument();
  });

  it("a roadmap-items STOMP message triggers a refetch", async () => {
    serveBoard(mockApi.getPage, [makeStory()]);

    renderWithProviders(<StoryBoardPage />);
    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(4));
    expect(stompState.callback).toBeDefined();

    stompState.callback!({ body: "{}" });

    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(8));
  });
});

describe("StoryBoardPage frame and page enter", () => {
  it("the heading reads Roadmap", async () => {
    serveBoard(mockApi.getPage, [makeStory()]);
    renderWithProviders(<StoryBoardPage />);
    expect(screen.getByTestId("story-board-heading")).toHaveTextContent(/^Roadmap$/);
    await screen.findByTestId("story-board");
  });

  it("a loading board keeps the board's 15rem columns and sideways scroll, so it doesn't jump when it loads", () => {
    mockApi.getPage.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<StoryBoardPage />);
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

  it("loading then loaded keeps one mounted page, and the board rises at 1", async () => {
    let resolve!: (page: ReturnType<typeof makePage>) => void;
    mockApi.getPage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithProviders(<StoryBoardPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makePage([makeStory()])));
    const board = await screen.findByTestId("story-board");
    expect(shell.contains(board)).toBe(true);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(board).toHaveClass("motion-enter");
    expect(board.style.getPropertyValue("--enter-i")).toBe("1");
  });

  it("a failed load says so with Retry instead of an empty board", async () => {
    serveBoard(mockApi.getPage, [makeStory({ title: "Back again" })]);
    mockApi.getPage.mockRejectedValueOnce(new Error("boom"));
    renderWithProviders(<StoryBoardPage />);
    expect(await screen.findByText("Failed to load the board.")).toBeInTheDocument();
    expect(screen.queryByTestId("story-board")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Back again")).toBeInTheDocument();
  });
});

describe("StoryBoardPage columns page on their own", () => {
  const backlogStories = (n: number) =>
    Array.from({ length: n }, (_, i) => makeStory({ id: `story-${i}`, title: `Story ${i}`, stage: "backlog" }));
  const cards = (lane: string) =>
    within(screen.getByTestId(`board-column-${lane}`)).queryAllByTestId("story-board-card");

  it("each column counts its own lane, and 51 offers Show 1 more", async () => {
    serveBoard(mockApi.getPage, [
      ...backlogStories(51),
      makeStory({ id: "fin", stage: "in_progress", progress: { totalTasks: 1, doneTasks: 1, startedTasks: 1 } }),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<StoryBoardPage />);

    await waitFor(() => expect(cards("backlog")).toHaveLength(50));
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("1");
    expect(screen.getByTestId("board-column-more-backlog")).toHaveTextContent("Show 1 more");
    expect(screen.queryByTestId("board-column-more-done")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("board-column-more-backlog"));

    await waitFor(() => expect(cards("backlog")).toHaveLength(51));
    expect(mockApi.getPage).toHaveBeenCalledWith("/stories?lane=backlog", { page: 1, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
  });

  it("exactly 50 shows no Show more", async () => {
    serveBoard(mockApi.getPage, backlogStories(50));

    renderWithProviders(<StoryBoardPage />);

    await waitFor(() => expect(cards("backlog")).toHaveLength(50));
    expect(screen.queryByTestId("board-column-more-backlog")).not.toBeInTheDocument();
  });

  it("a card from page 2 moves at once, and a refusal puts it back", async () => {
    serveBoard(mockApi.getPage, backlogStories(51));
    let rejectPatch!: (error: Error) => void;
    mockApi.patch.mockReturnValueOnce(new Promise((_resolve, reject) => (rejectPatch = reject)));
    const user = userEvent.setup();
    renderWithProviders(<StoryBoardPage />);
    await user.click(await screen.findByTestId("board-column-more-backlog"));
    await screen.findByText("Story 50");

    dndState.onDragEnd!({
      active: { id: "story-50", data: { current: { stage: "backlog" } } },
      over: { id: "rolled_out" },
    });

    await within(screen.getByTestId("board-column-rolled_out")).findByText("Story 50");
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("50");

    await act(async () => rejectPatch(new Error("refused")));

    await within(screen.getByTestId("board-column-backlog")).findByText("Story 50");
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-rolled_out")).toHaveTextContent("0");
  });
});
