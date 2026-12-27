import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { serveBoard } from "@/__tests__/serveBoard";
import TaskBoardPage from "@/pages/TaskBoardPage";
import type { PageResponse, TaskResponse } from "@/lib/types";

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

vi.mock("@/lib/toast-messages", () => ({
  showMutationToast: vi.fn((message: string, variant: string) => ({
    id: "mock-toast-id",
    timestamp: Date.now(),
    message,
    variant,
  })),
}));
import { showMutationToast } from "@/lib/toast-messages";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  getPage: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
};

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
        active: { id: string; data: { current?: { status?: string } } };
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

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Implement dark mode toggle",
    description: "Add a toggle control",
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

function makePage(content: TaskResponse[]): PageResponse<TaskResponse> {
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

describe("TaskBoardPage", () => {
  it("pads the page through PageShell", async () => {
    serveBoard(mockApi.getPage, [makeTask()]);

    renderWithProviders(<TaskBoardPage />);

    const heading = await screen.findByTestId("task-board-heading");
    expect(heading.closest('[data-slot="page-shell"]')).not.toBeNull();
  });

  it("renders three columns with Tasks grouped by status", async () => {
    const tasks = [
      makeTask({ id: "task-1", title: "Backlog Task", status: "backlog" }),
      makeTask({ id: "task-2", title: "In Progress Task", status: "in_progress" }),
      makeTask({ id: "task-3", title: "Done Task", status: "done" }),
    ];
    serveBoard(mockApi.getPage, tasks);

    renderWithProviders(<TaskBoardPage />);

    await waitFor(() => expect(screen.getByTestId("task-board")).toBeInTheDocument());

    expect(
      within(screen.getByTestId("board-column-backlog")).getByText("Backlog Task")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-in_progress")).getByText("In Progress Task")
    ).toBeInTheDocument();
    expect(
      within(screen.getByTestId("board-column-done")).getByText("Done Task")
    ).toBeInTheDocument();
  });

  it("a successful drag calls the status-update mutation and the card ends up in the new column", async () => {
    const task = makeTask({ id: "task-1", title: "Movable Task", status: "in_progress" });
    // 1st call: initial load. 2nd call: the refetch `onSettled` triggers after the
    // mutation resolves — reflects the server's new persisted status, like a real backend would.
    const board = serveBoard(mockApi.getPage, [task]);
    mockApi.patch.mockImplementationOnce(async () => {
      board.set([{ ...task, status: "done" }]);
      return { ...task, status: "done" };
    });

    renderWithProviders(<TaskBoardPage />);

    await waitFor(() => expect(screen.getByText("Movable Task")).toBeInTheDocument());
    expect(dndState.onDragEnd).toBeDefined();

    dndState.onDragEnd!({
      active: { id: "task-1", data: { current: { status: "in_progress" } } },
      over: { id: "done" },
    });

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/tasks/task-1/status", { status: "done" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-done")).getByText("Movable Task")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-in_progress")).queryByText("Movable Task")
    ).not.toBeInTheDocument();
  });

  it("dropping a card back into its own column is a no-op and does not call the mutation", async () => {
    const task = makeTask({ id: "task-1", title: "Stationary Task", status: "backlog" });
    serveBoard(mockApi.getPage, [task]);

    renderWithProviders(<TaskBoardPage />);
    await waitFor(() => expect(screen.getByText("Stationary Task")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "task-1", data: { current: { status: "backlog" } } },
      over: { id: "backlog" },
    });

    expect(mockApi.patch).not.toHaveBeenCalled();
  });

  it("a failed mutation rolls the card back to its original column", async () => {
    const task = makeTask({ id: "task-1", title: "Rollback Task", status: "in_progress" });
    serveBoard(mockApi.getPage, [task]);
    mockApi.patch.mockRejectedValueOnce(new Error("boom"));

    renderWithProviders(<TaskBoardPage />);
    await waitFor(() => expect(screen.getByText("Rollback Task")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "task-1", data: { current: { status: "in_progress" } } },
      over: { id: "done" },
    });

    await waitFor(() =>
      expect(mockApi.patch).toHaveBeenCalledWith("/tasks/task-1/status", { status: "done" })
    );

    await waitFor(() =>
      expect(
        within(screen.getByTestId("board-column-in_progress")).getByText("Rollback Task")
      ).toBeInTheDocument()
    );
    expect(
      within(screen.getByTestId("board-column-done")).queryByText("Rollback Task")
    ).not.toBeInTheDocument();
  });

  it("a backlog card dropped on In Progress sends nothing and says how a Task starts", async () => {
    const task = makeTask({ id: "task-1", title: "Backlog Task", status: "backlog" });
    serveBoard(mockApi.getPage, [task]);

    renderWithProviders(<TaskBoardPage />);
    await waitFor(() => expect(screen.getByText("Backlog Task")).toBeInTheDocument());

    dndState.onDragEnd!({
      active: { id: "task-1", data: { current: { status: "backlog" } } },
      over: { id: "in_progress" },
    });

    expect(showMutationToast).toHaveBeenCalledWith(
      "A Task starts with its Story's run: start a run from the Story's page.",
      "info"
    );
    expect(mockApi.patch).not.toHaveBeenCalled();
  });

  it("a roadmap-items STOMP message triggers a refetch", async () => {
    serveBoard(mockApi.getPage, [makeTask()]);

    renderWithProviders(<TaskBoardPage />);
    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(3));
    expect(stompState.callback).toBeDefined();

    stompState.callback!({ body: "{}" });

    await waitFor(() => expect(mockApi.getPage).toHaveBeenCalledTimes(6));
  });
});

describe("TaskBoardPage frame and page enter", () => {
  it("the heading reads Roadmap", async () => {
    serveBoard(mockApi.getPage, [makeTask()]);
    renderWithProviders(<TaskBoardPage />);
    expect(screen.getByTestId("task-board-heading")).toHaveTextContent(/^Roadmap$/);
    await screen.findByTestId("task-board");
  });

  it("a loading board keeps the board's 15rem columns and sideways scroll, so it doesn't jump when it loads", () => {
    mockApi.getPage.mockReturnValue(new Promise(() => {}));
    renderWithProviders(<TaskBoardPage />);
    const bars = [...document.querySelectorAll('[data-slot="skeleton"]')];
    expect(bars).toHaveLength(3);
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
    renderWithProviders(<TaskBoardPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makePage([makeTask()])));
    const board = await screen.findByTestId("task-board");
    expect(shell.contains(board)).toBe(true);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(board).toHaveClass("motion-enter");
    expect(board.style.getPropertyValue("--enter-i")).toBe("1");
  });

  it("a failed load says so with Retry instead of an empty board", async () => {
    serveBoard(mockApi.getPage, [makeTask({ title: "Back again" })]);
    mockApi.getPage.mockRejectedValueOnce(new Error("boom"));
    renderWithProviders(<TaskBoardPage />);
    expect(await screen.findByText("Failed to load the board.")).toBeInTheDocument();
    expect(screen.queryByTestId("task-board")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Back again")).toBeInTheDocument();
  });
});

describe("TaskBoardPage columns page on their own", () => {
  const doneTasks = (n: number) =>
    Array.from({ length: n }, (_, i) => makeTask({ id: `task-${i}`, title: `Task ${i}`, status: "done" }));
  const cards = (status: string) =>
    within(screen.getByTestId(`board-column-${status}`)).queryAllByTestId("task-board-card");

  it("each column counts its own status, and 51 offers Show 1 more", async () => {
    serveBoard(mockApi.getPage, [...doneTasks(51), makeTask({ id: "b", status: "backlog" })]);
    const user = userEvent.setup();
    renderWithProviders(<TaskBoardPage />);

    await waitFor(() => expect(cards("done")).toHaveLength(50));
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-backlog")).toHaveTextContent("1");
    expect(screen.getByTestId("board-column-more-done")).toHaveTextContent("Show 1 more");
    expect(screen.queryByTestId("board-column-more-backlog")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("board-column-more-done"));

    await waitFor(() => expect(cards("done")).toHaveLength(51));
    expect(mockApi.getPage).toHaveBeenCalledWith("/tasks?status=done", { page: 1, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
  });

  it("exactly 50 shows no Show more", async () => {
    serveBoard(mockApi.getPage, doneTasks(50));

    renderWithProviders(<TaskBoardPage />);

    await waitFor(() => expect(cards("done")).toHaveLength(50));
    expect(screen.queryByTestId("board-column-more-done")).not.toBeInTheDocument();
  });

  it("a card from page 2 moves at once, and a refusal puts it back", async () => {
    serveBoard(mockApi.getPage, [
      ...Array.from({ length: 51 }, (_, i) => makeTask({ id: `task-${i}`, title: `Task ${i}`, status: "in_progress" })),
    ]);
    let rejectPatch!: (error: Error) => void;
    mockApi.patch.mockReturnValueOnce(new Promise((_resolve, reject) => (rejectPatch = reject)));
    const user = userEvent.setup();
    renderWithProviders(<TaskBoardPage />);
    await user.click(await screen.findByTestId("board-column-more-in_progress"));
    await screen.findByText("Task 50");

    dndState.onDragEnd!({
      active: { id: "task-50", data: { current: { status: "in_progress" } } },
      over: { id: "done" },
    });

    await within(screen.getByTestId("board-column-done")).findByText("Task 50");
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("50");

    await act(async () => rejectPatch(new Error("refused")));

    await within(screen.getByTestId("board-column-in_progress")).findByText("Task 50");
    expect(screen.getByTestId("board-column-count-in_progress")).toHaveTextContent("51");
    expect(screen.getByTestId("board-column-count-done")).toHaveTextContent("0");
  });
});
