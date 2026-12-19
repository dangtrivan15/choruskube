import type { StatusTone } from "@/lib/statusColors";
import type { RunResponse, StoryRunTaskResponse, StoryTaskState, TaskStoryRunRef } from "@/lib/types";

/** A story run is the one whose graph has a node that seeds the Story's Task set. */
export function isStoryRun(run: Pick<RunResponse, "graphSnapshot">): boolean {
  return (run.graphSnapshot?.nodes ?? []).some((n) => typeof n.config_overrides?.story_task_set === "string");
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

export function storyRunNote(ref: TaskStoryRunRef): string {
  return `· ${ref.state} in run ${shortRunId(ref.runId)}`;
}

export function mergedCount(rows: StoryRunTaskResponse[]): { merged: number; total: number } {
  return { merged: rows.filter((r) => r.state === "merged").length, total: rows.length };
}
