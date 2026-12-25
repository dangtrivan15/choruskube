import type { RoadmapGraphSnapshot, RoadmapTimelineResponse } from "@/lib/types";

export interface BlockedItemRef {
  id: string;
  itemType: "story" | "task";
  title: string;
}

/** The graph's blocked Stories and Tasks, leaving out a Task whose Story is blocked too (its block comes from there). */
export function blockedRoots(snapshot: Pick<RoadmapGraphSnapshot, "stories" | "tasks">): BlockedItemRef[] {
  // A Task inside a blocked Story is blocked by its Story, so listing it would send you to the wrong item.
  const blockedStoryIds = new Set(snapshot.stories.filter((s) => s.readiness === "BLOCKED").map((s) => s.id));
  return [
    ...snapshot.stories
      .filter((s) => blockedStoryIds.has(s.id))
      .map((s) => ({ id: s.id, itemType: "story" as const, title: s.title })),
    ...snapshot.tasks
      .filter((t) => t.readiness === "BLOCKED" && !blockedStoryIds.has(t.storyId))
      .map((t) => ({ id: t.id, itemType: "task" as const, title: t.title })),
  ];
}

export interface TimelineAttentionRef {
  level: "epic" | "story";
  epicId: string;
  storyId?: string;
  title: string;
  epicTitle: string;
}

/** The roadmap's blocked Stories and its stalled Epics and Stories, newest first. */
export function timelineAttention(data: RoadmapTimelineResponse): {
  blocked: TimelineAttentionRef[];
  stalled: TimelineAttentionRef[];
} {
  // Newest first, so what a person just created or just let stall is in the first ten.
  type Entry = { ref: TimelineAttentionRef; createdAt: string; id: string };
  const blocked: Entry[] = [];
  const stalled: Entry[] = [];
  for (const epic of data.epics) {
    if (epic.stalled) {
      stalled.push({
        ref: { level: "epic", epicId: epic.id, title: epic.title, epicTitle: epic.title },
        createdAt: epic.createdAt,
        id: epic.id,
      });
    }
    for (const story of epic.stories) {
      const ref: TimelineAttentionRef = {
        level: "story",
        epicId: epic.id,
        storyId: story.id,
        title: story.title,
        epicTitle: epic.title,
      };
      if (story.readiness === "BLOCKED") blocked.push({ ref, createdAt: story.createdAt, id: story.id });
      if (story.stalled) stalled.push({ ref, createdAt: story.createdAt, id: story.id });
    }
  }
  const newestFirst = (a: Entry, b: Entry) =>
    a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return {
    blocked: blocked.sort(newestFirst).map((e) => e.ref),
    stalled: stalled.sort(newestFirst).map((e) => e.ref),
  };
}
