import { describe, it, expect } from "vitest";
import {
  boardDrop,
  boardLane,
  readyToRollOut,
  tasksAllDone,
  type BoardLane,
  type BoardStage,
} from "@/lib/boardLanes";
import type { WorkItemProgress } from "@/lib/types";

const progress = (totalTasks: number, doneTasks: number): WorkItemProgress => ({
  totalTasks,
  doneTasks,
  startedTasks: doneTasks,
});

describe("tasksAllDone", () => {
  it("is true when every Task is done", () => expect(tasksAllDone(progress(3, 3))).toBe(true));
  it("is false while a Task is unfinished", () => expect(tasksAllDone(progress(3, 2))).toBe(false));
  // Emptiness is not completion: a Story with no Tasks yet is waiting for its plan, not finished.
  it("is false with no Tasks at all", () => expect(tasksAllDone(progress(0, 0))).toBe(false));
});

describe("readyToRollOut", () => {
  const cases: { name: string; stage: BoardStage; progress: WorkItemProgress; expected: boolean }[] = [
    { name: "every Task done and not yet shipped", stage: "backlog", progress: progress(4, 4), expected: true },
    {
      name: "every Task done while the board already says in progress",
      stage: "in_progress",
      progress: progress(2, 2),
      expected: true,
    },
    { name: "already rolled out", stage: "rolled_out", progress: progress(4, 4), expected: false },
    { name: "work still outstanding", stage: "backlog", progress: progress(4, 3), expected: false },
    // An empty container has vacuously "no unfinished Tasks"; prompting to ship it would invite a
    // shipped-but-empty Epic, which is exactly what EpicReadinessAssembler refuses to treat as
    // satisfied. Emptiness is not completion.
    { name: "no Tasks at all", stage: "backlog", progress: progress(0, 0), expected: false },
  ];

  it.each(cases)("is $expected for $name", ({ stage, progress: p, expected }) => {
    expect(readyToRollOut(stage, p)).toBe(expected);
  });
});

describe("boardLane", () => {
  it.each<[string, BoardStage, WorkItemProgress, BoardLane]>([
    ["an empty item is not done", "in_progress", progress(0, 0), "in_progress"],
    ["all done in backlog is done", "backlog", progress(2, 2), "done"],
    ["all done and in progress is done", "in_progress", progress(2, 2), "done"],
    ["all done and rolled out is rolled_out", "rolled_out", progress(2, 2), "rolled_out"],
    ["partly done keeps its stage", "backlog", progress(2, 1), "backlog"],
    ["partly done in progress keeps its stage", "in_progress", progress(2, 1), "in_progress"],
    ["partly done and rolled out keeps its stage", "rolled_out", progress(2, 1), "rolled_out"],
  ])("%s", (_name, stage, p, lane) => {
    expect(boardLane(stage, p)).toBe(lane);
  });
});

describe("boardDrop", () => {
  it.each<[BoardLane, string, ReturnType<typeof boardDrop>]>([
    ["backlog", "in_progress", { kind: "move", stage: "in_progress" }],
    ["in_progress", "rolled_out", { kind: "move", stage: "rolled_out" }],
    ["backlog", "backlog", { kind: "none" }],
    ["done", "rolled_out", { kind: "move", stage: "rolled_out" }],
    ["done", "backlog", { kind: "refuse" }],
    ["done", "in_progress", { kind: "refuse" }],
    // A rolled-out item whose Tasks are all done can be taken back to "not shipped"; it then sits in
    // Done, which is where an unshipped finished item belongs.
    ["rolled_out", "in_progress", { kind: "move", stage: "in_progress" }],
    ["backlog", "done", { kind: "none" }],
    ["backlog", "somewhere", { kind: "none" }],
  ])("from %s onto %s is %o", (from, target, expected) => {
    expect(boardDrop(from, target)).toEqual(expected);
  });
});

