import { describe, it, expect } from "vitest";
import { STAGE_TOKEN_MAP, stageColors, stageTone } from "../timelineStage";
import { statusColorTokens } from "../statusColors";

describe("stageColors", () => {
  it("maps every known stage in STAGE_TOKEN_MAP to its tint, full-strength edge and mark, the well when neutral", () => {
    expect(Object.keys(STAGE_TOKEN_MAP).sort()).toEqual(["backlog", "in_progress", "rolled_out"]);
    expect(stageColors("backlog")).toEqual({
      bg: "bg-well",
      border: "border-status-neutral",
      text: statusColorTokens("pending").text,
    });
    expect(stageColors("in_progress")).toEqual({
      bg: statusColorTokens("running").tint,
      border: "border-status-info",
      text: statusColorTokens("running").text,
    });
    expect(stageColors("rolled_out")).toEqual({
      bg: statusColorTokens("completed").tint,
      border: "border-status-success",
      text: statusColorTokens("completed").text,
    });
  });

  it("falls through to the neutral well and edge for an unknown stage", () => {
    expect(stageColors("some-unknown-stage")).toEqual({
      bg: "bg-well",
      border: "border-status-neutral",
      text: statusColorTokens("some-unknown-stage").text,
    });
  });

  it("neutral stages sit on the well", () => {
    expect(stageColors("backlog").bg).toBe("bg-well");
  });
});

describe("stageTone", () => {
  it("maps each board stage to the tone its status token carries, falling back to neutral", () => {
    expect(stageTone("backlog")).toBe("neutral");
    expect(stageTone("in_progress")).toBe("info");
    expect(stageTone("rolled_out")).toBe("success");
    expect(stageTone("some-unknown-stage")).toBe("neutral");
  });
});
