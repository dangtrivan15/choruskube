import { describe, it, expect } from "vitest";
import { TERMINAL_RUN_STATUSES, isTerminalRunStatus } from "../runStatus";

describe("runStatus", () => {
  it("counts blocked among the terminal statuses", () => {
    expect([...TERMINAL_RUN_STATUSES].sort()).toEqual(["blocked", "cancelled", "completed", "failed"]);
    expect(isTerminalRunStatus("blocked")).toBe(true);
    expect(isTerminalRunStatus("awaiting_retry")).toBe(false);
  });
});
