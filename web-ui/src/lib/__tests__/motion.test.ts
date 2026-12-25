import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cubicBezier,
  enterStyle,
  prefersReducedMotion,
  VIEWPORT_DURATION_MS,
  VIEWPORT_EASE,
  VIEWPORT_EASE_POINTS,
} from "../motion";

afterEach(() => vi.unstubAllGlobals());

describe("cubicBezier", () => {
  it("a linear curve is the identity", () => {
    expect(cubicBezier(0, 0, 1, 1)(0.5)).toBeCloseTo(0.5, 3);
  });
  it.each([
    [...VIEWPORT_EASE_POINTS],
    [0.23, 1, 0.32, 1],
    [0.34, 1.32, 0.64, 1],
  ] as [number, number, number, number][])("(%f, %f, %f, %f) maps 0 to 0 and 1 to 1", (a, b, c, d) => {
    const f = cubicBezier(a, b, c, d);
    expect(f(0)).toBeCloseTo(0, 6);
    expect(f(1)).toBeCloseTo(1, 6);
  });
});

describe("VIEWPORT_EASE", () => {
  it("never goes backwards and is mostly done by halfway", () => {
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = VIEWPORT_EASE(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
    expect(VIEWPORT_EASE(0.5)).toBeGreaterThan(0.8);
  });
  it("lasts the panel-in duration", () => expect(VIEWPORT_DURATION_MS).toBe(320));
});

describe("enterStyle", () => {
  it("carries the stagger index", () => expect(enterStyle(3)).toEqual({ "--enter-i": 3 }));
});

describe("prefersReducedMotion", () => {
  it("follows matchMedia", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    expect(prefersReducedMotion()).toBe(true);
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    expect(prefersReducedMotion()).toBe(false);
  });
  it("is false without matchMedia", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});
