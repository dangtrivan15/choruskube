import type { RoadmapTimelineResponse, TimelineEpicSummary } from "../../src/lib/types";

const DAY_MS = 24 * 60 * 60 * 1000;
const START_MS = Date.UTC(2026, 0, 1);

function fixtureId(kind: number, n: number): string {
  return `00000000-0000-0000-01${String(kind).padStart(2, "0")}-${String(n).padStart(12, "0")}`;
}

/**
 * A server-shaped `GET /roadmap/timeline` body: `epicCount` Epics, oldest first as the server sends
 * them, sharing `storyCount` Stories created four days apart in lane order, so the newest Story is
 * in the last lane.
 */
export function timelineRoadmap(
  epicCount: number,
  storyCount: number,
): { roadmap: RoadmapTimelineResponse; newestStoryTitle: string } {
  const epics: TimelineEpicSummary[] = Array.from({ length: epicCount }, (_, i) => {
    const createdAt = new Date(START_MS + i * DAY_MS).toISOString();
    return {
      id: fixtureId(1, i + 1),
      title: `Timeline Epic ${i + 1}`,
      stage: "in_progress",
      priority: "medium",
      createdAt,
      updatedAt: createdAt,
      stories: [],
      stalled: false,
      milestone: null,
    };
  });
  for (let k = 0; k < storyCount; k++) {
    const epic = epics[Math.floor((k * epicCount) / storyCount)];
    const createdAt = new Date(START_MS + k * 4 * DAY_MS).toISOString();
    epic.stories.push({
      id: fixtureId(2, k + 1),
      epicId: epic.id,
      title: `Timeline Story ${k + 1}`,
      stage: "backlog",
      priority: "medium",
      createdAt,
      updatedAt: createdAt,
      readiness: "READY",
      stalled: false,
    });
  }
  return { roadmap: { epics }, newestStoryTitle: `Timeline Story ${storyCount}` };
}
