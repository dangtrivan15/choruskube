import type { StatusTone } from "@/lib/statusColors";
import type { RunResponse, StoryResponse, StoryRunTaskResponse, StoryTaskState, TaskStoryRunRef } from "@/lib/types";

/** A story run is the one whose graph has a node that seeds the Story's Task set. */
export function isStoryRun(run: Pick<RunResponse, "graphSnapshot">): boolean {
  return (run.graphSnapshot?.nodes ?? []).some((n) => n.config_overrides?.story_task_set === "seed");
}

/**
 * `openDesignRunId` counts every open run of the Story, a story run included; this is true when
 * that open run is the Story's latest story run.
 */
export function storyRunOpen(story: Pick<StoryResponse, "openDesignRunId" | "latestRun">): boolean {
  return story.openDesignRunId != null && story.openDesignRunId === story.latestRun?.id;
}

export function shortRunId(runId: string): string {
  return runId.slice(0, 8);
}

export function storyTaskStateTone(state: StoryTaskState): StatusTone {
  switch (state) {
    case "planned":
      return "neutral";
    case "started":
    case "built":
      return "info";
    case "merged":
      return "success";
  }
}

/** The pinned Task note as its two halves, so a caller can link the second one. */
export function storyRunNoteParts(ref: TaskStoryRunRef): { lead: string; run: string } {
  return { lead: `· ${ref.state} in`, run: `run ${shortRunId(ref.runId)}` };
}

/** The same note without its leading dot, for a caller whose line supplies the separator. */
export function storyRunFact(ref: TaskStoryRunRef): string {
  return `${ref.state} in run ${shortRunId(ref.runId)}`;
}

export function storyRunNote(ref: TaskStoryRunRef): string {
  return `· ${storyRunFact(ref)}`;
}

export function mergedCount(rows: StoryRunTaskResponse[]): { merged: number; total: number } {
  return { merged: rows.filter((r) => r.state === "merged").length, total: rows.length };
}
