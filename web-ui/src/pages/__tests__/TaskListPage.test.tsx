import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PAGE_ENTER_SETTLE_MS } from "@/hooks/usePageEnter";
import { createTestHookWrapper, renderWithProviders } from "@/__tests__/test-utils";
import TaskListPage from "@/pages/TaskListPage";
import type { PageResponse, TaskResponse } from "@/lib/types";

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

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

const mockApi = api as unknown as { getPage: ReturnType<typeof vi.fn> };

function makeTask(overrides: Partial<TaskResponse> = {}): TaskResponse {
  return {
    id: "task-1",
    storyId: "story-1",
    title: "Wire up the toggle",
    description: "desc",
    status: "in_progress",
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
    size: 20,
    number: 0,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

const enterIndex = (el: Element) => (el as HTMLElement).style.getPropertyValue("--enter-i");

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.getPage.mockReset();
  fireEvent.pointerDown(document);
});

describe("TaskListPage", () => {
  it("pads the page through PageShell", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));

    renderWithProviders(<TaskListPage />);

    const heading = await screen.findByTestId("task-list-heading");
    expect(heading.closest('[data-slot="page-shell"]')).not.toBeNull();
  });

  it("lists every Task in the org from the org-wide listing endpoint", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask(), makeTask({ id: "task-2", title: "Second" })]));

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getAllByTestId("task-item")).toHaveLength(2));
    expect(mockApi.getPage).toHaveBeenCalledWith("/tasks", { page: 0, size: 20 });
    for (const row of screen.getAllByTestId("task-item")) expect(row).toHaveAttribute("data-slot", "list-row");
  });

  it("links each row's title to that Task's own detail route", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask({ id: "task-42", title: "Support OAuth" })]));

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getByText("Support OAuth")).toBeInTheDocument());
    expect(screen.getByText("Support OAuth").closest("a")).toHaveAttribute("href", "/tasks/task-42");
  });

  it("renders a Task's status, not an Epic-style stage — `done` is a status a stage never is", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask({ status: "done" })]));

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getByText("done")).toBeInTheDocument());
  });

  it("shows the latest run's status when the Task has run", async () => {
    mockApi.getPage.mockResolvedValue(
      makePage([makeTask({ latestRunId: "run-1", latestRunStatus: "running" })]),
    );

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getByText("running")).toBeInTheDocument());
  });

  it("marks itself as the Tasks x List surface in the shared header", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getByTestId("task-list-empty")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-level-select")).toHaveTextContent("Tasks");
    expect(screen.getByTestId("roadmap-view-list")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute("href", "/roadmap/board/tasks");
    expect(screen.queryByTestId("roadmap-view-timeline")).not.toBeInTheDocument();
  });

  it("says the load failed, with Retry, and never the empty copy, when the listing errors", async () => {
    mockApi.getPage.mockRejectedValue(new Error("boom"));

    renderWithProviders(<TaskListPage />);

    await waitFor(() => expect(screen.getByText("Failed to load tasks.")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("task-list-empty")).not.toBeInTheDocument();
  });

  it("the heading names the roadmap; the view controls name the slice", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));
    renderWithProviders(<TaskListPage />);
    await screen.findByTestId("task-list-empty");
    expect(screen.getByTestId("task-list-heading")).toHaveTextContent("Roadmap");
    expect(screen.getByTestId("roadmap-level-select")).toHaveTextContent("Tasks");
  });

  it("rows sit in the shared paged list", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask()]));
    renderWithProviders(<TaskListPage />);
    await screen.findByTestId("task-item");
    expect(screen.getByTestId("task-list")).toHaveAttribute("data-slot", "paged-list");
  });

  it("the page rises: the header at 0, then rows from 1", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask(), makeTask({ id: "task-2", title: "Second" })]));
    renderWithProviders(<TaskListPage />);
    await screen.findAllByTestId("task-item");
    const header = screen.getByTestId("task-list-heading").closest('[data-slot="page-header-row"]')!;
    expect(header).toHaveClass("motion-enter");
    expect(enterIndex(header)).toBe("0");
    const rows = screen.getAllByTestId("task-item");
    expect(rows.map(enterIndex)).toEqual(["1", "2"]);
    expect(rows[0]).toHaveClass("motion-enter");
  });

  it("loading then loaded keeps one mounted page", async () => {
    let resolve!: (p: PageResponse<TaskResponse>) => void;
    mockApi.getPage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithProviders(<TaskListPage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makePage([makeTask()])));
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(enterIndex(await screen.findByTestId("task-item"))).toBe("1");
  });

  it("a row that arrives after the page settled appears on the same mounted page (guard against a remount or a loading fall-back)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let resolveRefetch!: (p: ReturnType<typeof makePage>) => void;
      mockApi.getPage
        .mockResolvedValueOnce(makePage([makeTask()]))
        .mockReturnValueOnce(new Promise((r) => (resolveRefetch = r)));
      const { queryClient, wrapper } = createTestHookWrapper();
      render(<TaskListPage />, { wrapper });
      await screen.findByTestId("task-item");
      act(() => {
        vi.advanceTimersByTime(PAGE_ENTER_SETTLE_MS);
      });
      const shell = document.querySelector('[data-slot="page-shell"]')!;
      expect(shell).toHaveAttribute("data-page-enter", "done");
      const firstRow = screen.getByTestId("task-item");

      let refetch!: Promise<void>;
      act(() => {
        refetch = queryClient.invalidateQueries({ queryKey: ["tasks"] });
      });
      // Query notifications are timer-batched; let the in-flight state reach the page.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.getByTestId("task-item")).toBe(firstRow);
      expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
      await act(async () => {
        resolveRefetch(makePage([makeTask({ id: "task-2" }), makeTask()]));
        await refetch;
      });

      await waitFor(() => expect(screen.getAllByTestId("task-item")).toHaveLength(2));
      expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
      expect(shell).toHaveAttribute("data-page-enter", "done");
      expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(screen.getAllByTestId("task-item")).toContain(firstRow);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a Task in a story run states its run fact without a leading dot", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask({ storyRun: { runId: "r1", state: "started" } })]));
    renderWithProviders(<TaskListPage />);
    expect(await screen.findByTestId("task-run-state")).toHaveTextContent(/^started in run r1$/);
  });

  it("the project sits in its truncating fact", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeTask()]));
    renderWithProviders(<TaskListPage />);
    const meta = await screen.findByTestId("task-item-meta");
    const fact = screen.getByTestId("task-item-project");
    expect(meta).toContainElement(fact);
    expect(fact.querySelector(".lucide-git-branch")).not.toBeNull();
    expect(fact).toHaveTextContent("backend-api");
    expect(meta.querySelector("time")).not.toBeNull();
  });
});
