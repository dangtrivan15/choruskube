import { afterEach, describe, expect, it, vi } from "vitest";
import { installInputModality } from "../inputModality";
import {
  cubicBezier,
  enterStyle,
  prefersReducedMotion,
  scrollBehavior,
  VIEWPORT_DURATION_MS,
  VIEWPORT_EASE,
  VIEWPORT_EASE_POINTS,
  viewportMotion,
} from "../motion";

afterEach(() => vi.unstubAllGlobals());

describe("cubicBezier", () => {
  it("a linear curve is the identity", () => {
    expect(cubicBezier(0, 0, 1, 1)(0.5)).toBeCloseTo(0.5, 3);
  });
  it.each([
    { curve: "--ease-drawer", points: [...VIEWPORT_EASE_POINTS], x: 0.25, y: 0.7791312 },
    { curve: "--ease-drawer", points: [...VIEWPORT_EASE_POINTS], x: 0.5, y: 0.9548094 },
    { curve: "--ease-out", points: [0.23, 1, 0.32, 1], x: 0.25, y: 0.7753817 },
    { curve: "--ease-out", points: [0.23, 1, 0.32, 1], x: 0.5, y: 0.9659826 },
    { curve: "--ease-spring", points: [0.34, 1.32, 0.64, 1], x: 0.25, y: 0.7149107 },
    { curve: "--ease-spring", points: [0.34, 1.32, 0.64, 1], x: 0.5, y: 0.9988059 },
    { curve: "CSS ease", points: [0.25, 0.1, 0.25, 1], x: 0.25, y: 0.4085106 },
    { curve: "CSS ease", points: [0.25, 0.1, 0.25, 1], x: 0.5, y: 0.8024034 },
  ] as { curve: string; points: [number, number, number, number]; x: number; y: number }[])(
    "$curve at $x is $y",
    ({ points, x, y }) => {
      expect(cubicBezier(...points)(x)).toBeCloseTo(y, 5);
    },
  );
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

describe("scrollBehavior", () => {
  it("is smooth by default, auto under reduced motion, and auto right after a key", () => {
    const stub = (reduce: boolean) =>
      vi.stubGlobal("matchMedia", () => ({ matches: reduce }) as MediaQueryList);
    installInputModality();
    stub(false);
    document.dispatchEvent(new Event("pointerdown"));
    expect(scrollBehavior()).toBe("smooth");
    stub(true);
    expect(scrollBehavior()).toBe("auto");
    stub(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
    expect(scrollBehavior()).toBe("auto");
    document.dispatchEvent(new Event("pointerdown"));
    expect(scrollBehavior()).toBe("smooth");
  });
});

describe("viewportMotion", () => {
  it("a viewport move eases unless the last input was a key", () => {
    installInputModality();
    vi.stubGlobal("matchMedia", () => ({ matches: false }) as MediaQueryList);
    document.dispatchEvent(new Event("pointerdown"));
    expect(viewportMotion()).toEqual({ duration: VIEWPORT_DURATION_MS, ease: VIEWPORT_EASE });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(viewportMotion()).toEqual({ duration: 0, ease: VIEWPORT_EASE });
    document.dispatchEvent(new Event("pointerdown"));
    vi.stubGlobal("matchMedia", () => ({ matches: true }) as MediaQueryList);
    expect(viewportMotion().duration).toBe(0);
  });
});
