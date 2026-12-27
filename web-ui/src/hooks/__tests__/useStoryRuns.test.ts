import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createTestHookWrapper } from "@/__tests__/test-utils";
import type { StoryRunTaskResponse } from "@/lib/types";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: { get: vi.fn(), post: vi.fn() },
}));

const navigate = vi.fn();
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useNavigate: () => navigate,
}));

const addEntry = vi.fn();
vi.mock("@/hooks/useActivityFeed", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useActivityFeed")>()),
  useActivityFeed: () => ({ addEntry }),
}));

vi.mock("@/lib/toast-messages", () => ({
  showMutationToast: vi.fn((message: string, variant: string, link?: string) => ({
    id: "t",
    timestamp: 0,
    message,
    variant,
    link,
  })),
}));

const mockSubscribe = vi.fn();
vi.mock("@/hooks/useStompSubscription", () => ({
  useStompSubscription: (
    topic: string | null,
    onMessage: (message: unknown) => void,
    onReconnect?: () => void,
  ) => mockSubscribe(topic, onMessage, onReconnect),
}));

import { api } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import {
  storyTasksQueryKey,
  useRefetchOnRoadmapEvents,
  useRunStoryTasks,
  useStartStoryRun,
} from "@/hooks/useStoryRuns";

const row: StoryRunTaskResponse = {
  taskId: "t1",
  title: "Task",
  state: "planned",
  branches: [],
  note: null,
  updatedAt: "2026-12-12T00:00:00Z",
};

describe("useStoryRuns", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads the run's story tasks under the run's key, only when enabled", async () => {
    const { wrapper, queryClient } = createTestHookWrapper();
    vi.mocked(api.get).mockResolvedValue([row]);
    renderHook(() => useRunStoryTasks("r2", false), { wrapper });
    const { result } = renderHook(() => useRunStoryTasks("r1", true), { wrapper });
    await waitFor(() => expect(result.current.data).toEqual([row]));
    expect(vi.mocked(api.get).mock.calls).toEqual([["/runs/r1/story-tasks"]]);
    expect(storyTasksQueryKey("r1")).toEqual(["runs", "r1", "story-tasks"]);
    expect(queryClient.getQueryCache().find({ queryKey: storyTasksQueryKey("r1") })?.observers[0].options.refetchInterval).toBe(10_000);
  });

  it("starts a story run, refreshes the lists, toasts and opens it", async () => {
    const { wrapper, queryClient } = createTestHookWrapper();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    vi.mocked(api.post).mockResolvedValue({ id: "r9" });
    const { result } = renderHook(() => useStartStoryRun(), { wrapper });
    await act(() => result.current.mutateAsync("s1"));
    expect(api.post).toHaveBeenCalledWith("/stories/s1/run");
    expect(navigate).toHaveBeenCalledWith("/runs/r9");
    expect(showMutationToast).toHaveBeenCalledWith("Story run started", "success", "/runs/r9");
    expect(addEntry).toHaveBeenCalledWith(vi.mocked(showMutationToast).mock.results[0].value);
    for (const key of ["stories", "tasks", "epics", "runs"])
      expect(invalidate).toHaveBeenCalledWith({ queryKey: [key] });
  });

  it("refetches a shown deletion list on any roadmap event, without a toast", () => {
    const { wrapper, queryClient } = createTestHookWrapper();
    queryClient.setQueryData(["runs", "r1"], {});
    renderHook(() => useRefetchOnRoadmapEvents(["runs", "r1"], true), { wrapper });
    expect(mockSubscribe.mock.calls[0][0]).toBe("/topic/roadmap-items");
    mockSubscribe.mock.calls[0][1]({
      body: JSON.stringify({ itemType: "task_changed", itemId: "t1", status: "in_progress" }),
    });
    expect(queryClient.getQueryState(["runs", "r1"])?.isInvalidated).toBe(true);
    expect(addEntry).not.toHaveBeenCalled();
  });

  it("a reconnect refetches a shown deletion list, without a toast", () => {
    const { wrapper, queryClient } = createTestHookWrapper();
    queryClient.setQueryData(["runs", "r1"], {});
    renderHook(() => useRefetchOnRoadmapEvents(["runs", "r1"], true), { wrapper });
    expect(queryClient.getQueryState(["runs", "r1"])?.isInvalidated).toBe(false);

    mockSubscribe.mock.calls[0][2]();

    expect(queryClient.getQueryState(["runs", "r1"])?.isInvalidated).toBe(true);
    expect(addEntry).not.toHaveBeenCalled();
  });

  it("subscribes to nothing while no deletion list is shown", () => {
    renderHook(() => useRefetchOnRoadmapEvents(["runs", "r1"], false), {
      wrapper: createTestHookWrapper().wrapper,
    });
    expect(mockSubscribe.mock.calls[0]?.[0] ?? null).toBeNull();
  });
});
