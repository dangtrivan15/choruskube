import { describe, it, expect, vi } from "vitest";
import {
  boardDrop,
  boardLane,
  groupByLane,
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
  it.each<[BoardStage, WorkItemProgress, BoardLane]>([
    ["backlog", progress(2, 2), "done"],
    ["in_progress", progress(2, 2), "done"],
    ["rolled_out", progress(2, 2), "rolled_out"],
    ["backlog", progress(2, 1), "backlog"],
    ["in_progress", progress(2, 1), "in_progress"],
    ["rolled_out", progress(2, 1), "rolled_out"],
    ["in_progress", progress(0, 0), "in_progress"],
  ])("stage %s with %o sits in %s", (stage, p, lane) => {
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

describe("groupByLane", () => {
  it("puts finished items in Done whatever their stage, and skips an unknown stage", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const items = [
      { id: "a", stage: "backlog" as BoardStage, progress: progress(1, 0) },
      { id: "b", stage: "in_progress" as BoardStage, progress: progress(2, 2) },
      { id: "c", stage: "backlog" as BoardStage, progress: progress(3, 3) },
      { id: "d", stage: "rolled_out" as BoardStage, progress: progress(3, 3) },
      { id: "e", stage: "archived" as BoardStage, progress: progress(1, 1) },
    ];

    const groups = groupByLane(items, "Test Board", "item");

    expect(groups.backlog.map((i) => i.id)).toEqual(["a"]);
    expect(groups.in_progress).toEqual([]);
    expect(groups.done.map((i) => i.id)).toEqual(["b", "c"]);
    expect(groups.rolled_out.map((i) => i.id)).toEqual(["d"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('item e with unrecognized stage "archived"'));
    warn.mockRestore();
  });
});
