import type { EpicStage, WorkItemProgress } from "@/lib/types";

/** The stored board stage of an Epic or Story; `StoryStage` mirrors `EpicStage` exactly. */
export type BoardStage = EpicStage;

/**
 * Where a card sits on the Epic and Story boards: its stored stage, or `done`, which no request
 * ever writes. See docs/decisions/2026-12-23---02-the-board-shows-done-from-tasks-and-a-person-rolls-it-out.md.
 */
export type BoardLane = BoardStage | "done";

export const BOARD_LANES: { lane: BoardLane; label: string; takesDrops: boolean; caption?: string }[] = [
  { lane: "backlog", label: "Backlog", takesDrops: true },
  { lane: "in_progress", label: "In Progress", takesDrops: true },
  { lane: "done", label: "Done", takesDrops: false, caption: "Every Task done, not yet rolled out" },
  { lane: "rolled_out", label: "Rolled Out", takesDrops: true },
];

const STAGES: ReadonlySet<string> = new Set<BoardStage>(["backlog", "in_progress", "rolled_out"]);

/**
 * Every Task finished. An item with no Tasks is not done: shipping an empty Epic is exactly what
 * EpicReadinessAssembler refuses to treat as satisfied.
 */
export function tasksAllDone(progress: WorkItemProgress): boolean {
  return progress.totalTasks > 0 && progress.doneTasks === progress.totalTasks;
}

/**
 * Finished but not yet marked shipped. The move to `rolled_out` stays a person's: every Task can be
 * merged while the change is still undeployed, which a Task count cannot see.
 */
export function readyToRollOut(stage: string, progress: WorkItemProgress): boolean {
  return stage !== "rolled_out" && tasksAllDone(progress);
}

export function boardLane(stage: BoardStage, progress: WorkItemProgress): BoardLane {
  return readyToRollOut(stage, progress) ? "done" : stage;
}

/**
 * Groups items into the board's lanes. A stage this build predates (an enum value added by a newer
 * backend mid-deploy) is skipped with a warning rather than crashing the whole page.
 */
export function groupByLane<T extends { id: string; stage: BoardStage; progress: WorkItemProgress }>(
  items: readonly T[],
  boardName: string,
  itemNoun: string,
): Record<BoardLane, T[]> {
  const groups: Record<BoardLane, T[]> = { backlog: [], in_progress: [], done: [], rolled_out: [] };
  for (const item of items) {
    if (!STAGES.has(item.stage)) {
      console.warn(`${boardName}: skipping ${itemNoun} ${item.id} with unrecognized stage "${item.stage}"`);
      continue;
    }
    groups[boardLane(item.stage, item.progress)].push(item);
  }
  return groups;
}

export const DONE_DROP_REFUSED =
  "Its Tasks are all done. Start a new run on a Story to add work, or drag it to Rolled Out once it has shipped.";

export type BoardDrop = { kind: "none" } | { kind: "refuse" } | { kind: "move"; stage: BoardStage };

/**
 * What dropping a card from `from` onto the `target` column does. Only Rolled Out takes a Done card:
 * a stage of Backlog or In Progress would not move it out of Done, so writing one would look like a
 * move that did nothing.
 */
export function boardDrop(from: BoardLane, target: string): BoardDrop {
  if (!STAGES.has(target) || from === target) return { kind: "none" };
  if (from === "done" && target !== "rolled_out") return { kind: "refuse" };
  return { kind: "move", stage: target as BoardStage };
}
