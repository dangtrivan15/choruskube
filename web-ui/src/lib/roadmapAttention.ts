import type { RoadmapGraphSnapshot } from "@/lib/types";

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
