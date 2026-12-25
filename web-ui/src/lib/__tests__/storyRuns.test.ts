import { describe, expect, it } from "vitest";
import { isStoryRun, mergedCount, storyRunOpen, shortRunId, storyRunFact, storyRunNote, storyTaskStateTone } from "@/lib/storyRuns";
import type { StoryRunTaskResponse, StoryTaskState } from "@/lib/types";

const runWith = (o: Record<string, unknown>) => ({
  graphSnapshot: {
    edges: [],
    nodes: [
      {
        template_node_id: "a",
        label: "approve_plan",
        executor_type: "human" as const,
        is_entrypoint: false,
        config_overrides: o,
      },
    ],
  },
});
const row = (state: StoryTaskState): StoryRunTaskResponse => ({
  taskId: "t",
  title: "t",
  state,
  branches: [],
  note: null,
  updatedAt: "2026-12-12T00:00:00Z",
});

describe("storyRuns", () => {
  it("detects a story run from the node that seeds the set", () => {
    expect(isStoryRun(runWith({ story_task_set: "seed" }))).toBe(true);
    expect(isStoryRun(runWith({ story_task_set: "other" }))).toBe(false);
    expect(isStoryRun(runWith({ materialize: "roadmap_extension" }))).toBe(false);
    expect(isStoryRun({ graphSnapshot: null })).toBe(false);
  });

  it("writes the Task run note, tones states and counts merged rows", () => {
    expect(shortRunId("1a2b3c4d-5e6f")).toBe("1a2b3c4d");
    expect(storyRunNote({ runId: "1a2b3c4d-5e6f", state: "merged" })).toBe("· merged in run 1a2b3c4d");
    expect(storyRunFact({ runId: "1a2b3c4d-5e6f", state: "merged" })).toBe("merged in run 1a2b3c4d");
    expect((["planned", "started", "built", "merged"] as StoryTaskState[]).map(storyTaskStateTone)).toEqual([
      "neutral",
      "info",
      "info",
      "success",
    ]);
    expect(mergedCount([row("merged"), row("built"), row("merged")])).toEqual({ merged: 2, total: 3 });
  });
});

describe("storyRunOpen", () => {
  it("is true only when the open run is the latest story run", () => {
    const latestRun = { id: "r1", status: "running" };
    expect(storyRunOpen({ openDesignRunId: "r1", latestRun })).toBe(true);
    expect(storyRunOpen({ openDesignRunId: "d1", latestRun })).toBe(false);
    expect(storyRunOpen({ openDesignRunId: null, latestRun })).toBe(false);
    expect(storyRunOpen({ openDesignRunId: "r1", latestRun: null })).toBe(false);
    expect(storyRunOpen({ openDesignRunId: "r1" })).toBe(false);
  });
});
