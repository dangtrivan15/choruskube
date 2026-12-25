import { describe, it, expect } from "vitest";
import { formatNodeLabel } from "../nodeLabel";

describe("formatNodeLabel", () => {
  it("title-cases multi-word snake_case labels", () => {
    expect(formatNodeLabel("draft_spec_and_plan")).toBe("Draft Spec And Plan");
  });

  it("title-cases a single word", () => {
    expect(formatNodeLabel("implement")).toBe("Implement");
  });

  it("returns an empty string for an empty label", () => {
    expect(formatNodeLabel("")).toBe("");
  });
});
