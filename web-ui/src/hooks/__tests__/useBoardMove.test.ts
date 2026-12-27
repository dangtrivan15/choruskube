import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { createTestHookWrapper } from "@/__tests__/test-utils";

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
import { useUpdateEpicStage } from "@/hooks/useEpics";
import { useUpdateStoryStage } from "@/hooks/useStories";
import { useUpdateTaskStatus } from "@/hooks/useTasks";
import type { EpicResponse, PageResponse, StoryResponse, TaskResponse } from "@/lib/types";

const mockApi = api as unknown as { patch: ReturnType<typeof vi.fn> };

function makeEpic(overrides: Partial<EpicResponse> = {}): EpicResponse {
  return {
    id: "epic-1",
    title: "Add dark mode",
    description: "Add a dark theme",
    motivation: null,
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readyItemCount: 0,
    milestone: null,
    ...overrides,
  };
}

type Cache = InfiniteData<PageResponse<EpicResponse>, number>;

function page(content: EpicResponse[], number: number, totalElements: number): PageResponse<EpicResponse> {
  return {
    content,
    totalElements,
    totalPages: Math.ceil(totalElements / 50),
    size: 50,
    number,
    first: number === 0,
    last: false,
    empty: content.length === 0,
  };
}

/** A column of `pages` loaded pages whose server count is `total`. */
function seed(
  queryClient: QueryClient,
  column: string,
  pages: EpicResponse[][],
  total = pages.flat().length,
  filters: Record<string, string> = {},
) {
  queryClient.setQueryData<Cache>(["epics", "board", column, filters], {
    pages: pages.map((content, i) => page(content, i, total)),
    pageParams: pages.map((_, i) => i),
  });
}

const column = (queryClient: QueryClient, name: string, filters: Record<string, string> = {}) =>
  queryClient.getQueryData<Cache>(["epics", "board", name, filters]);
const ids = (cache: Cache | undefined) => cache?.pages.map((p) => p.content.map((e) => e.id));
const total = (cache: Cache | undefined) => cache?.pages[0].totalElements;

function setup() {
  const { wrapper, queryClient } = createTestHookWrapper();
  // The seeded caches have no observer, which the wrapper's default `gcTime: 0` would collect.
  queryClient.setQueryDefaults(["epics"], { gcTime: Infinity });
  return { wrapper, queryClient };
}

describe("a board move", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("PATCHes the stage", async () => {
    mockApi.patch.mockResolvedValueOnce(makeEpic({ stage: "in_progress" }));
    const { wrapper } = setup();
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    result.current.mutate({ id: "epic-1", stage: "in_progress" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockApi.patch).toHaveBeenCalledWith("/epics/epic-1/stage", { stage: "in_progress" });
  });

  it("takes the card out of its column and puts it on top of the target's first page, before the call resolves", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = setup();
    seed(queryClient, "backlog", [[makeEpic({ id: "a" }), makeEpic({ id: "b" })]], 2);
    seed(queryClient, "in_progress", [[makeEpic({ id: "c", stage: "in_progress" })]], 1);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "a", stage: "in_progress" }));

    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["a", "c"]]));
    expect(column(queryClient, "in_progress")?.pages[0].content[0].stage).toBe("in_progress");
    expect(ids(column(queryClient, "backlog"))).toEqual([["b"]]);
    expect(total(column(queryClient, "backlog"))).toBe(1);
    expect(total(column(queryClient, "in_progress"))).toBe(2);
  });

  it("moves a card that came in on page 2, and counts the column it left by the server's total", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = setup();
    const first = Array.from({ length: 50 }, (_, i) => makeEpic({ id: `e${i}` }));
    seed(queryClient, "backlog", [first, [makeEpic({ id: "late" })]], 51);
    seed(queryClient, "in_progress", [[]], 0);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "late", stage: "in_progress" }));

    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["late"]]));
    const backlog = column(queryClient, "backlog");
    expect(backlog?.pages[1].content).toEqual([]);
    expect(total(backlog)).toBe(50);
    expect(total(column(queryClient, "in_progress"))).toBe(1);
  });

  it("a finished card dragged out of Rolled Out lands in Done, not under the stage it was written", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = setup();
    const finished = makeEpic({
      id: "fin",
      stage: "rolled_out",
      progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 },
    });
    seed(queryClient, "rolled_out", [[finished]]);
    seed(queryClient, "in_progress", [[]], 0);
    seed(queryClient, "done", [[]], 0);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "fin", stage: "in_progress" }));

    await waitFor(() => expect(ids(column(queryClient, "done"))).toEqual([["fin"]]));
    expect(ids(column(queryClient, "in_progress"))).toEqual([[]]);
    expect(total(column(queryClient, "done"))).toBe(1);
    expect(total(column(queryClient, "in_progress"))).toBe(0);
    expect(total(column(queryClient, "rolled_out"))).toBe(0);
  });

  it("leaves the counts alone when the target column already holds the card", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = setup();
    seed(queryClient, "backlog", [[makeEpic({ id: "a" })]], 1);
    seed(queryClient, "in_progress", [[makeEpic({ id: "a", stage: "in_progress" })]], 1);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "a", stage: "in_progress" }));

    await waitFor(() => expect(ids(column(queryClient, "backlog"))).toEqual([[]]));
    expect(ids(column(queryClient, "in_progress"))).toEqual([["a"]]);
    expect(total(column(queryClient, "in_progress"))).toBe(1);
  });

  it("rolls both columns back to where the card was when the call fails", async () => {
    let rejectPatch!: (err: Error) => void;
    mockApi.patch.mockReturnValueOnce(new Promise((_r, reject) => (rejectPatch = reject)));
    const { wrapper, queryClient } = setup();
    const first = Array.from({ length: 50 }, (_, i) => makeEpic({ id: `e${i}` }));
    seed(queryClient, "backlog", [first, [makeEpic({ id: "late" }), makeEpic({ id: "later" })]], 52);
    seed(queryClient, "in_progress", [[makeEpic({ id: "c", stage: "in_progress" })]], 1);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "late", stage: "in_progress" }));
    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["late", "c"]]));
    act(() => rejectPatch(new Error("boom")));
    await waitFor(() => expect(result.current.isError).toBe(true));

    const backlog = column(queryClient, "backlog");
    expect(backlog?.pages[1].content.map((e) => e.id)).toEqual(["late", "later"]);
    expect(backlog?.pages[1].content[0].stage).toBe("backlog");
    expect(total(backlog)).toBe(52);
    expect(ids(column(queryClient, "in_progress"))).toEqual([["c"]]);
    expect(total(column(queryClient, "in_progress"))).toBe(1);
  });

  it("refetches both columns once the call settles", async () => {
    mockApi.patch.mockResolvedValueOnce(makeEpic({ stage: "in_progress" }));
    const { wrapper, queryClient } = setup();
    seed(queryClient, "backlog", [[makeEpic()]]);
    seed(queryClient, "in_progress", [[]]);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    result.current.mutate({ id: "epic-1", stage: "in_progress" });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    await waitFor(() => {
      expect(queryClient.getQueryState(["epics", "board", "backlog", {}])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryState(["epics", "board", "in_progress", {}])?.isInvalidated).toBe(true);
    });
  });

  it("moves a card only within the filtered copy that held it", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = setup();
    const ready = { readiness: "READY" };
    seed(queryClient, "backlog", [[makeEpic({ id: "a" })]], 1, ready);
    seed(queryClient, "in_progress", [[]], 0, ready);
    seed(queryClient, "backlog", [[makeEpic({ id: "a" }), makeEpic({ id: "b" })]], 2);
    seed(queryClient, "in_progress", [[]], 0);
    const { result } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => result.current.mutate({ id: "b", stage: "in_progress" }));

    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["b"]]));
    expect(ids(column(queryClient, "backlog", ready))).toEqual([["a"]]);
    expect(ids(column(queryClient, "in_progress", ready))).toEqual([[]]);
  });

  it("rolling back a failed move does not clobber a different card's concurrent move", async () => {
    let rejectA!: (err: Error) => void;
    mockApi.patch.mockImplementationOnce(() => new Promise((_r, reject) => (rejectA = reject)));
    mockApi.patch.mockResolvedValueOnce(makeEpic({ id: "b", stage: "rolled_out" }));
    const { wrapper, queryClient } = setup();
    seed(queryClient, "backlog", [[makeEpic({ id: "a" }), makeEpic({ id: "b" })]], 2);
    seed(queryClient, "in_progress", [[]], 0);
    seed(queryClient, "rolled_out", [[]], 0);
    const { result: resultA } = renderHook(() => useUpdateEpicStage(), { wrapper });
    const { result: resultB } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => resultA.current.mutate({ id: "a", stage: "in_progress" }));
    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["a"]]));
    act(() => resultB.current.mutate({ id: "b", stage: "rolled_out" }));
    await waitFor(() => expect(resultB.current.isSuccess).toBe(true));
    act(() => rejectA(new Error("boom")));
    await waitFor(() => expect(resultA.current.isError).toBe(true));

    expect(ids(column(queryClient, "backlog"))).toEqual([["a"]]);
    expect(ids(column(queryClient, "rolled_out"))).toEqual([["b"]]);
  });

  it("a stale failure on a re-dragged card does not undo its later move", async () => {
    let rejectA!: (err: Error) => void;
    mockApi.patch.mockImplementationOnce(() => new Promise((_r, reject) => (rejectA = reject)));
    mockApi.patch.mockResolvedValueOnce(makeEpic({ stage: "rolled_out" }));
    const { wrapper, queryClient } = setup();
    seed(queryClient, "backlog", [[makeEpic()]], 1);
    seed(queryClient, "in_progress", [[]], 0);
    seed(queryClient, "rolled_out", [[]], 0);
    const { result: resultA } = renderHook(() => useUpdateEpicStage(), { wrapper });
    const { result: resultB } = renderHook(() => useUpdateEpicStage(), { wrapper });

    act(() => resultA.current.mutate({ id: "epic-1", stage: "in_progress" }));
    await waitFor(() => expect(ids(column(queryClient, "in_progress"))).toEqual([["epic-1"]]));
    act(() => resultB.current.mutate({ id: "epic-1", stage: "rolled_out" }));
    await waitFor(() => expect(resultB.current.isSuccess).toBe(true));
    act(() => rejectA(new Error("boom")));
    await waitFor(() => expect(resultA.current.isError).toBe(true));

    expect(ids(column(queryClient, "rolled_out"))).toEqual([["epic-1"]]);
    expect(ids(column(queryClient, "backlog"))).toEqual([[]]);
  });

  it("moves a Story between its columns", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = createTestHookWrapper();
    queryClient.setQueryDefaults(["stories"], { gcTime: Infinity });
    const story = { id: "s1", stage: "backlog" } as StoryResponse;
    queryClient.setQueryData(["stories", "board", "backlog", {}], {
      pages: [{ ...page([], 0, 1), content: [story] }],
      pageParams: [0],
    });
    queryClient.setQueryData(["stories", "board", "rolled_out", {}], {
      pages: [{ ...page([], 0, 0) }],
      pageParams: [0],
    });
    const { result } = renderHook(() => useUpdateStoryStage(), { wrapper });

    act(() => result.current.mutate({ id: "s1", stage: "rolled_out" }));

    await waitFor(() => {
      const target = queryClient.getQueryData<InfiniteData<PageResponse<StoryResponse>>>([
        "stories", "board", "rolled_out", {},
      ]);
      expect(target?.pages[0].content.map((s) => [s.id, s.stage])).toEqual([["s1", "rolled_out"]]);
    });
  });

  it("moves a Task between its status columns", async () => {
    mockApi.patch.mockReturnValueOnce(new Promise(() => {}));
    const { wrapper, queryClient } = createTestHookWrapper();
    queryClient.setQueryDefaults(["tasks"], { gcTime: Infinity });
    const task = { id: "t1", status: "in_progress" } as TaskResponse;
    queryClient.setQueryData(["tasks", "board", "in_progress", {}], {
      pages: [{ ...page([], 0, 1), content: [task] }],
      pageParams: [0],
    });
    queryClient.setQueryData(["tasks", "board", "done", {}], { pages: [{ ...page([], 0, 0) }], pageParams: [0] });
    const { result } = renderHook(() => useUpdateTaskStatus(), { wrapper });

    act(() => result.current.mutate({ id: "t1", status: "done" }));

    await waitFor(() => {
      const target = queryClient.getQueryData<InfiniteData<PageResponse<TaskResponse>>>([
        "tasks", "board", "done", {},
      ]);
      expect(target?.pages[0].content.map((t) => [t.id, t.status])).toEqual([["t1", "done"]]);
      expect(target?.pages[0].totalElements).toBe(1);
    });
  });
});
