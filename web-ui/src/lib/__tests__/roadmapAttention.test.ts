import { describe, it, expect } from "vitest";
import { blockedRoots, timelineAttention } from "@/lib/roadmapAttention";
import type {
  RoadmapGraphSnapshot,
  RoadmapTimelineResponse,
  StoryResponse,
  TaskResponse,
  TimelineEpicSummary,
  TimelineStorySummary,
} from "@/lib/types";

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

function tStory(id: string, over: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id,
    epicId: "e1",
    title: `Story ${id}`,
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readiness: "READY",
    stalled: false,
    ...over,
  };
}

function tEpic(id: string, over: Partial<TimelineEpicSummary> = {}): TimelineEpicSummary {
  return {
    id,
    title: `Epic ${id}`,
    stage: "in_progress",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    stories: [],
    stalled: false,
    milestone: null,
    ...over,
  };
}

describe("timelineAttention", () => {
  it("lists blocked Stories newest first, each naming its Epic", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        tEpic("e1", {
          stories: [
            tStory("old", { readiness: "BLOCKED", createdAt: "2026-01-01T00:00:00Z" }),
            tStory("new", { readiness: "BLOCKED", createdAt: "2026-03-01T00:00:00Z" }),
            tStory("free"),
          ],
        }),
        tEpic("e2", { stories: [tStory("mid", { epicId: "e2", readiness: "BLOCKED", createdAt: "2026-02-01T00:00:00Z" })] }),
      ],
    };
    const { blocked } = timelineAttention(data);
    expect(blocked.map((r) => r.storyId)).toEqual(["new", "mid", "old"]);
    expect(blocked[1]).toEqual({
      level: "story",
      epicId: "e2",
      storyId: "mid",
      title: "Story mid",
      epicTitle: "Epic e2",
    });
  });

  it("breaks a tie by id, ascending", () => {
    const data: RoadmapTimelineResponse = {
      epics: [tEpic("e1", { stories: [tStory("b", { readiness: "BLOCKED" }), tStory("a", { readiness: "BLOCKED" })] })],
    };
    expect(timelineAttention(data).blocked.map((r) => r.storyId)).toEqual(["a", "b"]);
  });

  it("lists a stalled Epic as itself and stalled Stories under their Epic", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        tEpic("e1", { stalled: true, createdAt: "2026-05-01T00:00:00Z", stories: [tStory("s1", { stalled: true, createdAt: "2026-04-01T00:00:00Z" })] }),
      ],
    };
    const { stalled } = timelineAttention(data);
    expect(stalled).toEqual([
      { level: "epic", epicId: "e1", title: "Epic e1", epicTitle: "Epic e1" },
      { level: "story", epicId: "e1", storyId: "s1", title: "Story s1", epicTitle: "Epic e1" },
    ]);
  });

  it("lists nothing when nothing is blocked or stalled", () => {
    const data: RoadmapTimelineResponse = { epics: [tEpic("e1", { stories: [tStory("s1")] })] };
    expect(timelineAttention(data)).toEqual({ blocked: [], stalled: [] });
  });
});
