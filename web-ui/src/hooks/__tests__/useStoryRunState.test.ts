import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook } from "@testing-library/react";
import { useStoryRunState } from "@/hooks/useStoryRunState";
import type { BlockingChainResponse, StoryResponse } from "@/lib/types";

let chain: Partial<BlockingChainResponse> | undefined;
const enabledArgs: boolean[] = [];

vi.mock("@/hooks/useBlockingChain", () => ({
  useBlockingChain: (_type: string, _id: string, enabled: boolean) => {
    enabledArgs.push(enabled);
    return { data: chain };
  },
}));

function story(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "s1",
    epicId: "e1",
    title: "Checkout",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    latestRun: null,
    ...overrides,
  };
}

const blockedChain: Partial<BlockingChainResponse> = {
  readiness: "BLOCKED",
  status: "backlog",
  blockedBy: [
    { itemType: "story", itemId: "x", title: "Other Story", status: "backlog", blockedBy: [] },
  ],
};

beforeEach(() => {
  chain = undefined;
  enabledArgs.length = 0;
});

describe("useStoryRunState", () => {
  it("a run the server still holds open is live even when completed", () => {
    const { result } = renderHook(() =>
      useStoryRunState(
        story({ openDesignRunId: "r1", latestRun: { id: "r1", status: "completed" } }),
      ),
    );
    expect(result.current.live).toBe(true);
  });

  it("a finished run the server no longer holds is not live", () => {
    const { result } = renderHook(() =>
      useStoryRunState(story({ latestRun: { id: "r1", status: "completed" } })),
    );
    expect(result.current.live).toBe(false);
  });

  it("the chain is asked only while no run is live", () => {
    renderHook(() => useStoryRunState(story({ latestRun: { id: "r1", status: "running" } })));
    expect(enabledArgs[enabledArgs.length - 1]).toBe(false);
    renderHook(() => useStoryRunState(story()));
    expect(enabledArgs[enabledArgs.length - 1]).toBe(true);
  });

  it("blocked only when the chain says so, with its direct blockers", () => {
    chain = blockedChain;
    const blocked = renderHook(() => useStoryRunState(story()));
    expect(blocked.result.current.blocked).toBe(true);
    expect(blocked.result.current.blockers.map((b) => b.title)).toEqual(["Other Story"]);

    chain = { readiness: "READY", status: "backlog", blockedBy: [] };
    const ready = renderHook(() => useStoryRunState(story()));
    expect(ready.result.current.blocked).toBe(false);
    expect(ready.result.current.blockers).toEqual([]);
  });

  it("a blocked last run is not live", () => {
    const { result } = renderHook(() =>
      useStoryRunState(story({ latestRun: { id: "r2", status: "blocked" } })),
    );
    expect(result.current.live).toBe(false);
    expect(result.current.lastBlocked).toBe(true);
  });

  it("a live Story is neither blocked nor last-blocked even if the chain lingers (guard)", () => {
    chain = blockedChain;
    const { result } = renderHook(() =>
      useStoryRunState(story({ latestRun: { id: "r1", status: "running" } })),
    );
    expect(result.current.blocked).toBe(false);
    expect(result.current.blockers).toEqual([]);
    expect(result.current.lastBlocked).toBe(false);
  });
});
