import type { CSSProperties } from "react";
import { KEYBOARD_ACTION_WINDOW_MS, lastInputWasKeyboard } from "@/lib/inputModality";

/** Stagger position for a `motion-enter` element; the CSS caps it at 6. */
export function enterStyle(index: number): CSSProperties {
  return { "--enter-i": index } as CSSProperties;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (s: number) => ((ax * s + bx) * s + cx) * s;
  const sampleY = (s: number) => ((ay * s + by) * s + cy) * s;
  const slopeX = (s: number) => (3 * ax * s + 2 * bx) * s + cx;

  const solve = (x: number): number => {
    let s = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(s) - x;
      if (Math.abs(err) < 1e-7) return s;
      const slope = slopeX(s);
      if (Math.abs(slope) < 1e-6) break;
      s -= err / slope;
    }
    let lo = 0;
    let hi = 1;
    s = x;
    for (let i = 0; i < 40; i++) {
      const err = sampleX(s) - x;
      if (Math.abs(err) < 1e-7) break;
      if (err > 0) hi = s;
      else lo = s;
      s = (lo + hi) / 2;
    }
    return s;
  };

  return (t) => (t <= 0 ? 0 : t >= 1 ? 1 : sampleY(solve(t)));
}

// The graph viewport moves in JS, so it carries its own copy of --ease-drawer and --dur-panel-in.
export const VIEWPORT_EASE_POINTS = [0.32, 0.72, 0, 1] as const;
export const VIEWPORT_EASE = cubicBezier(...VIEWPORT_EASE_POINTS);
export const VIEWPORT_DURATION_MS = 320;

/** A viewport move eases on the drawer's curve, and is instant for reduced motion or a keyboard action. */
export function viewportMotion(): { duration: number; ease: (t: number) => number } {
  return {
    duration: prefersReducedMotion() || lastInputWasKeyboard(KEYBOARD_ACTION_WINDOW_MS) ? 0 : VIEWPORT_DURATION_MS,
    ease: VIEWPORT_EASE,
  };
}

/** A scroll never animates for reduced motion or a keyboard action. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() || lastInputWasKeyboard(KEYBOARD_ACTION_WINDOW_MS) ? "auto" : "smooth";
}
