import { describe, it, expect } from "vitest";
import { milestoneProgressSegments } from "../milestoneProgress";

describe("milestoneProgressSegments", () => {
  it("returns all-zero segments for a Milestone with no descendant Tasks (no NaN)", () => {
    const segments = milestoneProgressSegments({
      totalTasks: 0,
      doneTasks: 0,
      inProgressTasks: 0,
      notStartedTasks: 0,
    });

    expect(segments).toEqual({ done: 0, inProgress: 0 });
    expect(Number.isNaN(segments.done)).toBe(false);
    expect(Number.isNaN(segments.inProgress)).toBe(false);
  });

  it("splits proportionally for a mix of done/in-progress/not-started Tasks", () => {
    const segments = milestoneProgressSegments({
      totalTasks: 4,
      doneTasks: 1,
      inProgressTasks: 1,
      notStartedTasks: 2,
    });

    expect(segments).toEqual({ done: 25, inProgress: 25 });
  });

  it("fills the bar for an all-done Milestone", () => {
    const segments = milestoneProgressSegments({
      totalTasks: 3,
      doneTasks: 3,
      inProgressTasks: 0,
      notStartedTasks: 0,
    });

    expect(segments).toEqual({ done: 100, inProgress: 0 });
  });

  it("gives each bucket its share of an odd task count that doesn't divide evenly", () => {
    const segments = milestoneProgressSegments({
      totalTasks: 3,
      doneTasks: 1,
      inProgressTasks: 1,
      notStartedTasks: 1,
    });

    expect(segments.done).toBeCloseTo(100 / 3);
    expect(segments.inProgress).toBeCloseTo(100 / 3);
  });
});
