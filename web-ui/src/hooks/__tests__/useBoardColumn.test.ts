import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { createTestHookWrapper } from "@/__tests__/test-utils";
import { serveBoard } from "@/__tests__/serveBoard";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")), api: { getPage: vi.fn() } }));

import { api } from "@/lib/api";
import { BOARD_COLUMN_PAGE_SIZE, boardStatus, useBoardColumn } from "@/hooks/useBoardColumn";

const mockGetPage = api.getPage as unknown as ReturnType<typeof vi.fn>;

const epics = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `e${i}`, stage: "backlog" }));

describe("useBoardColumn", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("asks the server for one page of 50 of its lane, with the filters beside it", async () => {
    serveBoard(mockGetPage, epics(3));
    const { wrapper } = createTestHookWrapper();

    renderHook(() => useBoardColumn("epics", "backlog", { readiness: "READY" }), { wrapper });

    await waitFor(() => expect(mockGetPage).toHaveBeenCalled());
    expect(BOARD_COLUMN_PAGE_SIZE).toBe(50);
    expect(mockGetPage).toHaveBeenCalledWith("/epics?lane=backlog&readiness=READY", { page: 0, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
  });

  // `updatedAt` ties; without `id` after it, offset pages can repeat one card and hide another.
  it("sorts on updatedAt then id, so a page boundary through tied rows is stable", async () => {
    serveBoard(mockGetPage, epics(3));
    const { wrapper } = createTestHookWrapper();

    renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });

    await waitFor(() => expect(mockGetPage).toHaveBeenCalled());
    expect(mockGetPage.mock.calls[0][1].sort).toEqual([
      { field: "updatedAt", direction: "desc" },
      { field: "id", direction: "desc" },
    ]);
  });

  it("asks for a Task column by status", async () => {
    serveBoard(mockGetPage, []);
    const { wrapper } = createTestHookWrapper();

    renderHook(() => useBoardColumn("tasks", "done"), { wrapper });

    await waitFor(() => expect(mockGetPage).toHaveBeenCalledWith("/tasks?status=done", { page: 0, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] }));
  });

  it("keys the column under its kind, so a prefix invalidation reaches it", async () => {
    serveBoard(mockGetPage, epics(1));
    const { wrapper, queryClient } = createTestHookWrapper();
    const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(1));

    await queryClient.invalidateQueries({ queryKey: ["epics"] });

    expect(queryClient.getQueryState(["epics", "board", "backlog", {}])).toBeDefined();
    expect(mockGetPage).toHaveBeenCalledTimes(2);
  });

  it("exactly 50 items fit one page: the real total, nothing more to show", async () => {
    serveBoard(mockGetPage, epics(50));
    const { wrapper } = createTestHookWrapper();

    const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });

    await waitFor(() => expect(result.current.items).toHaveLength(50));
    expect(result.current.total).toBe(50);
    expect(result.current.hasMore).toBe(false);
    expect(result.current.remaining).toBe(0);
    expect(result.current.more).toBeUndefined();
  });

  it("51 items offer to show 1 more, and showMore appends the second page", async () => {
    serveBoard(mockGetPage, epics(51));
    const { wrapper } = createTestHookWrapper();

    const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });

    await waitFor(() => expect(result.current.items).toHaveLength(50));
    expect(result.current.total).toBe(51);
    expect(result.current.hasMore).toBe(true);
    expect(result.current.remaining).toBe(1);
    expect(result.current.more?.count).toBe(1);

    act(() => result.current.showMore());

    await waitFor(() => expect(result.current.items).toHaveLength(51));
    expect(mockGetPage).toHaveBeenLastCalledWith("/epics?lane=backlog", { page: 1, size: 50, sort: [{ field: "updatedAt", direction: "desc" }, { field: "id", direction: "desc" }] });
    expect(result.current.items[50].id).toBe("e50");
    expect(result.current.total).toBe(51);
    expect(result.current.hasMore).toBe(false);
  });

  it("caps what the foot offers at one page", async () => {
    serveBoard(mockGetPage, epics(130));
    const { wrapper } = createTestHookWrapper();

    const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });

    await waitFor(() => expect(result.current.items).toHaveLength(50));
    expect(result.current.remaining).toBe(80);
    expect(result.current.more?.count).toBe(50);
  });

  describe("polling", () => {
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("a column with one page refetches on the 15s poll", async () => {
      serveBoard(mockGetPage, epics(3));
      const { wrapper } = createTestHookWrapper();
      const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });
      await waitFor(() => expect(result.current.items).toHaveLength(3));
      expect(mockGetPage).toHaveBeenCalledTimes(1);

      await act(() => vi.advanceTimersByTimeAsync(15_000));

      await waitFor(() => expect(mockGetPage).toHaveBeenCalledTimes(2));
    });

    it("a column shown past its first page does not poll, yet refetches on invalidation", async () => {
      serveBoard(mockGetPage, epics(51));
      const { wrapper, queryClient } = createTestHookWrapper();
      const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });
      await waitFor(() => expect(result.current.items).toHaveLength(50));
      act(() => result.current.showMore());
      await waitFor(() => expect(result.current.items).toHaveLength(51));
      expect(mockGetPage).toHaveBeenCalledTimes(2);

      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(mockGetPage).toHaveBeenCalledTimes(2);

      await act(() => queryClient.invalidateQueries({ queryKey: ["epics"] }));

      expect(mockGetPage).toHaveBeenCalledTimes(4);
      expect(mockGetPage.mock.calls.slice(2).map((c) => c[1].page)).toEqual([0, 1]);
    });
  });

  it("shows a card once when it sits on two loaded pages", async () => {
    mockGetPage.mockImplementation((_path: string, p: { page: number }) =>
      Promise.resolve({
        content: p.page === 0 ? epics(50) : [{ id: "e49" }, { id: "e50" }],
        totalElements: 52,
        totalPages: 2,
        size: 50,
        number: p.page,
        first: p.page === 0,
        last: p.page === 1,
        empty: false,
      }),
    );
    const { wrapper } = createTestHookWrapper();
    const { result } = renderHook(() => useBoardColumn("epics", "backlog"), { wrapper });
    await waitFor(() => expect(result.current.items).toHaveLength(50));

    act(() => result.current.showMore());

    await waitFor(() => expect(result.current.items).toHaveLength(51));
  });
});

describe("boardStatus", () => {
  const ok = { isLoading: false, isError: false, data: {} };

  it("is loading while any column is", () => {
    expect(boardStatus([ok, { ...ok, isLoading: true, data: undefined }])).toBe("loading");
  });

  it("is an error when a column failed with nothing to show", () => {
    expect(boardStatus([ok, { isLoading: false, isError: true, data: undefined }])).toBe("error");
  });

  it("keeps a column's rows when only its background refetch failed", () => {
    expect(boardStatus([ok, { isLoading: false, isError: true, data: {} }])).toBe("ready");
  });
});
