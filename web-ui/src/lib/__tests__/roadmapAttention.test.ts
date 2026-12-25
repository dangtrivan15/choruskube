import { describe, it, expect } from "vitest";
import { blockedRoots } from "@/lib/roadmapAttention";
import type { RoadmapGraphSnapshot, StoryResponse, TaskResponse } from "@/lib/types";

function story(id: string, readiness: StoryResponse["readiness"]): StoryResponse {
  return { id, epicId: "epic-1", title: `Story ${id}`, readiness } as StoryResponse;
}

function task(id: string, storyId: string, readiness: TaskResponse["readiness"]): TaskResponse {
  return { id, storyId, title: `Task ${id}`, readiness } as TaskResponse;
}

function snapshot(stories: StoryResponse[], tasks: TaskResponse[]): Pick<RoadmapGraphSnapshot, "stories" | "tasks"> {
  return { stories, tasks };
}

describe("blockedRoots", () => {
  it("lists a blocked Story, and not a Task inside it", () => {
    const roots = blockedRoots(snapshot([story("s1", "BLOCKED")], [task("t1", "s1", "BLOCKED")]));
    expect(roots).toEqual([{ id: "s1", itemType: "story", title: "Story s1" }]);
  });

  it("lists a blocked Task in a free Story", () => {
    const roots = blockedRoots(snapshot([story("s2", "READY")], [task("t2", "s2", "BLOCKED")]));
    expect(roots).toEqual([{ id: "t2", itemType: "task", title: "Task t2" }]);
  });

  it("lists Stories first, then Tasks, each in snapshot order", () => {
    const roots = blockedRoots(
      snapshot(
        [story("s1", "READY"), story("s2", "BLOCKED"), story("s3", "BLOCKED")],
        [task("t1", "s1", "BLOCKED"), task("t2", "s1", "BLOCKED")],
      ),
    );
    expect(roots.map((r) => r.id)).toEqual(["s2", "s3", "t1", "t2"]);
  });

  it("lists nothing when nothing is blocked", () => {
    expect(blockedRoots(snapshot([story("s1", "READY")], [task("t1", "s1", "READY")]))).toEqual([]);
  });
});
