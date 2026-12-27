import { isTerminalRunStatus } from "@/lib/runStatus";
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

/** The Story's latest run is still going: it is the open design run, or has not reached a terminal status. */
export function storyRunLive(story: Pick<StoryResponse, "openDesignRunId" | "latestRun">): boolean {
  const latest = story.latestRun;
  return latest != null && (storyRunOpen(story) || !isTerminalRunStatus(latest.status));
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

/** A Task's run note without its leading dot, for a caller whose line supplies the separator. */
export function storyRunFact(ref: TaskStoryRunRef): string {
  return `${ref.state} in run ${shortRunId(ref.runId)}`;
}

export function storyRunNote(ref: TaskStoryRunRef): string {
  return `· ${storyRunFact(ref)}`;
}

export function mergedCount(rows: StoryRunTaskResponse[]): { merged: number; total: number } {
  return { merged: rows.filter((r) => r.state === "merged").length, total: rows.length };
}

/** Some Task of the run is not yet merged into the story branch. */
export function tasksStillMerging(rows: StoryRunTaskResponse[]): boolean {
  const { merged, total } = mergedCount(rows);
  return merged < total;
}
