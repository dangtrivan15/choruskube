import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PAGE_ENTER_SETTLE_MS } from "@/hooks/usePageEnter";
import { createTestHookWrapper, renderWithProviders } from "@/__tests__/test-utils";
import StoryListPage from "@/pages/StoryListPage";
import type { PageResponse, StoryResponse } from "@/lib/types";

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

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "desc",
    stage: "in_progress",
    priority: "high",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 4, doneTasks: 1, startedTasks: 1 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

function makePage(content: StoryResponse[]): PageResponse<StoryResponse> {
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

describe("StoryListPage", () => {
  it("pads the page through PageShell", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));

    renderWithProviders(<StoryListPage />);

    const heading = await screen.findByTestId("story-list-heading");
    expect(heading.closest('[data-slot="page-shell"]')).not.toBeNull();
  });

  it("lists every Story in the org from the org-wide listing endpoint", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory(), makeStory({ id: "story-2", title: "Second" })]));

    renderWithProviders(<StoryListPage />);

    await waitFor(() => expect(screen.getAllByTestId("story-item")).toHaveLength(2));
    expect(mockApi.getPage).toHaveBeenCalledWith("/stories", { page: 0, size: 20 });
    for (const row of screen.getAllByTestId("story-item")) expect(row).toHaveAttribute("data-slot", "list-row");
  });

  it("links each row's title to that Story's detail page under its Epic", async () => {
    mockApi.getPage.mockResolvedValue(
      makePage([makeStory({ id: "story-42", epicId: "epic-7", title: "Support OAuth" })]),
    );

    renderWithProviders(<StoryListPage />);

    await waitFor(() => expect(screen.getByText("Support OAuth")).toBeInTheDocument());
    expect(screen.getByText("Support OAuth").closest("a")).toHaveAttribute(
      "href",
      "/roadmap/epics/epic-7/stories/story-42",
    );
  });

  it("renders the shared stage/priority/progress row chrome", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory()]));

    renderWithProviders(<StoryListPage />);

    await waitFor(() => expect(screen.getByTestId("story-item-stage")).toBeInTheDocument());
    expect(screen.getByTestId("story-item-priority-badge")).toBeInTheDocument();
    expect(screen.getByTestId("story-item-progress")).toHaveTextContent("1/4 tasks done");
  });

  it("marks itself as the Stories x List surface in the shared header", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));

    renderWithProviders(<StoryListPage />);

    await waitFor(() => expect(screen.getByTestId("story-list-empty")).toBeInTheDocument());
    expect(screen.getByTestId("roadmap-level-select")).toHaveTextContent("Stories");
    expect(screen.getByTestId("roadmap-view-list")).toHaveAttribute("aria-current", "page");
    expect(screen.getByTestId("roadmap-view-board")).toHaveAttribute("href", "/roadmap/board/stories");
    expect(screen.queryByTestId("roadmap-view-timeline")).not.toBeInTheDocument();
  });

  it("says the load failed, with Retry, and never the empty copy, when the listing errors", async () => {
    mockApi.getPage.mockRejectedValue(new Error("boom"));

    renderWithProviders(<StoryListPage />);

    await waitFor(() => expect(screen.getByText("Failed to load stories.")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("story-list-empty")).not.toBeInTheDocument();
  });

  it("the heading names the roadmap; the view controls name the slice", async () => {
    mockApi.getPage.mockResolvedValue(makePage([]));
    renderWithProviders(<StoryListPage />);
    await screen.findByTestId("story-list-empty");
    expect(screen.getByTestId("story-list-heading")).toHaveTextContent("Roadmap");
    expect(screen.getByTestId("roadmap-level-select")).toHaveTextContent("Stories");
  });

  it("rows sit in the shared paged list", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory()]));
    renderWithProviders(<StoryListPage />);
    await screen.findByTestId("story-item");
    expect(screen.getByTestId("story-list")).toHaveAttribute("data-slot", "paged-list");
  });

  it("the page rises: the header at 0, then rows from 1", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory(), makeStory({ id: "story-2", title: "Second" })]));
    renderWithProviders(<StoryListPage />);
    await screen.findAllByTestId("story-item");
    const header = screen.getByTestId("story-list-heading").closest('[data-slot="page-header-row"]')!;
    expect(header).toHaveClass("motion-enter");
    expect(enterIndex(header)).toBe("0");
    const rows = screen.getAllByTestId("story-item");
    expect(rows.map(enterIndex)).toEqual(["1", "2"]);
    expect(rows[0]).toHaveClass("motion-enter");
  });

  it("loading then loaded keeps one mounted page", async () => {
    let resolve!: (p: PageResponse<StoryResponse>) => void;
    mockApi.getPage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithProviders(<StoryListPage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makePage([makeStory()])));
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(enterIndex(await screen.findByTestId("story-item"))).toBe("1");
  });

  it("a row that arrives after the page settled appears on the same mounted page (guard against a remount or a loading fall-back)", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let resolveRefetch!: (p: ReturnType<typeof makePage>) => void;
      mockApi.getPage
        .mockResolvedValueOnce(makePage([makeStory()]))
        .mockReturnValueOnce(new Promise((r) => (resolveRefetch = r)));
      const { queryClient, wrapper } = createTestHookWrapper();
      render(<StoryListPage />, { wrapper });
      await screen.findByTestId("story-item");
      act(() => {
        vi.advanceTimersByTime(PAGE_ENTER_SETTLE_MS);
      });
      const shell = document.querySelector('[data-slot="page-shell"]')!;
      expect(shell).toHaveAttribute("data-page-enter", "done");
      const firstRow = screen.getByTestId("story-item");

      let refetch!: Promise<void>;
      act(() => {
        refetch = queryClient.invalidateQueries({ queryKey: ["stories"] });
      });
      // Query notifications are timer-batched; let the in-flight state reach the page.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      expect(screen.getByTestId("story-item")).toBe(firstRow);
      expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
      await act(async () => {
        resolveRefetch(makePage([makeStory({ id: "story-2" }), makeStory()]));
        await refetch;
      });

      await waitFor(() => expect(screen.getAllByTestId("story-item")).toHaveLength(2));
      expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
      expect(shell).toHaveAttribute("data-page-enter", "done");
      expect(document.querySelector('[data-slot="skeleton"]')).toBeNull();
      expect(screen.getAllByTestId("story-item")).toContain(firstRow);
    } finally {
      vi.useRealTimers();
    }
  });

  it("each row's facts sit on one meta line: stage, priority, progress, created", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory({ readiness: "BLOCKED" })]));
    renderWithProviders(<StoryListPage />);
    const meta = await screen.findByTestId("story-item-meta");
    expect(meta).toHaveAttribute("data-slot", "meta-line");
    for (const id of ["story-item-stage", "story-item-priority-badge", "story-item-readiness-badge", "story-item-progress"]) {
      expect(meta).toContainElement(screen.getByTestId(id));
    }
    expect(meta.querySelector("time")).not.toBeNull();
  });

  it("an unknown priority and no readiness leave no stray dot", async () => {
    mockApi.getPage.mockResolvedValue(makePage([makeStory({ priority: "bogus" as never, readiness: null })]));
    renderWithProviders(<StoryListPage />);
    const meta = await screen.findByTestId("story-item-meta");
    expect(meta.children).toHaveLength(3);
  });
});
