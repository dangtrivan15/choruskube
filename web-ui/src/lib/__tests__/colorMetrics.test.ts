import { describe, it, expect } from "vitest";
import {
  hexToOklch,
  oklchToHex,
  adjustInkOklch,
  shiftL,
  contrastRatio,
  blendOver,
  DAWN,
  MAIN,
  LIGHT_INK_FLOOR,
  DARK_INK_FLOOR,
} from "./helpers/colorMetrics";

describe("OKLCH round trip", () => {
  it.each(Object.values(DAWN))("%s survives hex → OKLCH → hex", (hex) => {
    expect(oklchToHex(hexToOklch(hex))).toBe(hex);
  });
});

describe("ink floors", () => {
  it("light floor is overlay with a 7% text wash", () => expect(LIGHT_INK_FLOOR).toBe("#e7deda"));
  it("dark floor is overlay with a 7% text wash", () => expect(DARK_INK_FLOOR).toBe("#333047"));
});

describe("adjustInkOklch", () => {
  it("returns a passing ink unchanged", () => {
    expect(adjustInkOklch(DAWN.text, LIGHT_INK_FLOOR, 4.5, "deepen")).toBe(DAWN.text);
  });
  it.each([
    [DAWN.subtle, "#635f7c"],
    [DAWN.iris, "#6f5a87"],
    [DAWN.love, "#984a62"],
  ])("deepens light %s to %s, the first 0.005-L step clearing 4.5:1 on the light floor", (hex, expected) => {
    expect(adjustInkOklch(hex, LIGHT_INK_FLOOR, 4.5, "deepen")).toBe(expected);
  });
  it.each([
    [MAIN.subtle, "#9b97b5"],
    [MAIN.iris, "#c4a7e7"],
    [MAIN.love, "#ef7295"],
  ])("lifts dark %s to %s on the dark floor", (hex, expected) => {
    expect(adjustInkOklch(hex, DARK_INK_FLOOR, 4.5, "lift")).toBe(expected);
  });
  it("keeps hue within 1° and chroma within 0.005", () => {
    for (const hex of [DAWN.subtle, DAWN.iris, DAWN.love]) {
      const a = hexToOklch(hex);
      const b = hexToOklch(adjustInkOklch(hex, LIGHT_INK_FLOOR, 4.5, "deepen"));
      expect(Math.abs(a.H - b.H)).toBeLessThan(1);
      expect(Math.abs(a.C - b.C)).toBeLessThan(0.005);
    }
  });
  it("dark --input lifts to #74708c to clear 3:1 on the dark well", () =>
    expect(adjustInkOklch("#6e6a86", blendOver(MAIN.text, 0.05, MAIN.surface), 3, "lift")).toBe("#74708c"));
});

describe("shiftL", () => {
  it("darkens light primary by 0.04 L for its hover", () => expect(shiftL("#6f5a87", -0.04)).toBe("#644f7b"));
  it("darkens light destructive by 0.04 L", () => expect(shiftL("#984a62", -0.04)).toBe("#8b3f57"));
  it("lightens dark primary by 0.04 L", () => expect(shiftL("#c4a7e7", 0.04)).toBe("#d1b4f4"));
  it("lightens dark destructive by 0.04 L", () => expect(shiftL("#ef7295", 0.04)).toBe("#fd7fa1"));
  it("the result still clears 4.5:1 with its foreground", () => {
    expect(contrastRatio("#faf4ed", "#644f7b")).toBeGreaterThanOrEqual(4.5);
  });
});
