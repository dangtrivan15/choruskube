import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PAGE_ENTER_SETTLE_MS } from "@/hooks/usePageEnter";
import { VIEWPORT_EASE_POINTS } from "@/lib/motion";

const css = readFileSync(path.resolve(__dirname, "../index.css"), "utf-8");
const motionRoot = (): string => {
  const blocks = [...css.matchAll(/:root\s*{([^}]*)}/g)].map((m) => m[1]);
  const block = blocks.find((b) => b.includes("--dur-menu-in"));
  if (!block) throw new Error("no motion :root block");
  return block;
};
const reduced = (): string => {
  const m = css.match(/@media \(prefers-reduced-motion: reduce\)\s*{([\s\S]*?)\n}/);
  if (!m) throw new Error("no reduced-motion block");
  return m[1];
};
const prop = (block: string, name: string) =>
  block.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim();

describe("motion tokens", () => {
  it("the first :root block is still the theme block", () => {
    expect(css.match(/:root\s*{([^}]*)}/)?.[1]).toContain("--background");
  });
  it.each([
    ["dur-press", "160ms"],
    ["dur-hover", "150ms"],
    ["dur-menu-in", "190ms"],
    ["dur-menu-out", "110ms"],
    ["dur-dialog-in", "340ms"],
    ["dur-dialog-out", "160ms"],
    ["dur-panel-in", "320ms"],
    ["dur-panel-out", "180ms"],
    ["dur-toast-in", "420ms"],
    ["dur-toast-out", "180ms"],
    ["dur-lift", "200ms"],
    ["scale-press", "0.97"],
    ["scale-menu", "0.93"],
    ["scale-dialog", "0.9"],
    ["shift-sheet", "100%"],
    ["shift-drawer", "-100%"],
    ["shift-lift", "-2px"],
    ["dur-nav-in", "240ms"],
    ["dur-nav-out", "140ms"],
    ["shift-nav", "-14px"],
    ["shift-nav-item", "-6px"],
    ["stagger-nav", "22ms"],
    ["dur-enter", "320ms"],
    ["shift-enter", "10px"],
    ["stagger-enter", "45ms"],
    ["shift-panel", "28px"],
    ["dur-swap", "200ms"],
    ["blur-swap", "2px"],
    ["dur-pop", "420ms"],
    ["scale-pop", "1.9"],
    ["dur-flow", "500ms"],
  ])("--%s is %s", (name, v) => expect(prop(motionRoot(), name)).toBe(v));
  it("every exit is faster than its enter", () => {
    for (const k of ["menu", "dialog", "panel", "toast", "nav"]) {
      expect(parseInt(prop(motionRoot(), `dur-${k}-out`)!)).toBeLessThan(
        parseInt(prop(motionRoot(), `dur-${k}-in`)!),
      );
    }
  });
  it.each([
    ["scale-press", "1"],
    ["scale-menu", "1"],
    ["scale-dialog", "1"],
    ["shift-sheet", "0%"],
    ["shift-drawer", "0%"],
    ["shift-lift", "0px"],
    ["shift-nav", "0px"],
    ["shift-nav-item", "0px"],
    ["stagger-nav", "0ms"],
    ["shift-enter", "0px"],
    ["stagger-enter", "0ms"],
    ["shift-panel", "0px"],
    ["blur-swap", "0px"],
    ["scale-pop", "1"],
  ])("reduced motion sets --%s to %s", (name, v) => expect(prop(reduced(), name)).toBe(v));
  it("reduced motion stops the breathing ring", () =>
    expect(reduced()).toMatch(/\.motion-breathe\s*{[^}]*animation:\s*none/));
  it.each([
    "pressable",
    "pressable-toggle",
    "motion-popup",
    "motion-dialog",
    "motion-backdrop",
    "motion-sheet",
    "motion-drawer",
    "motion-breathe",
    "motion-nav",
    "motion-rail",
    "hover-lift",
    "motion-enter",
    "motion-panel",
    "motion-swap",
    "motion-pop",
    "motion-flow",
  ])("@utility %s exists", (u) => expect(css).toMatch(new RegExp(`@utility ${u}\\s*{`)));
  it("recipes transition only transform, translate, opacity, filter or colours", () => {
    const allowed = new Set(["transform", "translate", "opacity", "filter", "background-color", "color", "visibility"]);
    const bodies = [...css.matchAll(/@utility (?:pressable|motion-[a-z]+|hover-lift)\s*{([\s\S]*?)\n}/g)]
      .filter((m) => !m[0].startsWith("@utility motion-rail"))
      .map((m) => m[1]);
    for (const body of bodies)
      for (const decl of body.matchAll(/transition:\s*([^;]+);/g)) {
        for (const part of decl[1].split(","))
          expect(allowed.has(part.trim().split(/\s+/)[0])).toBe(true);
        for (const part of decl[1].split(",").filter((x) => x.trim().startsWith("visibility")))
          expect(part.trim()).toMatch(/^visibility 0s\b/);
      }
  });
  it("pressable-toggle transitions transform only and scales by the reduced-motion token", () => {
    const body = css.match(/@utility pressable-toggle\s*{([\s\S]*?)\n}/)![1];
    expect(body).toMatch(/transition:\s*transform [^,;]+;/);
    expect(body).toContain("scale(var(--scale-press))");
  });
  it("hover-lift lifts by translate on a fine pointer and fades its shadow without transitioning box-shadow", () => {
    const body = css.match(/@utility hover-lift\s*{([\s\S]*?)\n}/)![1];
    const fineHover = body.match(/@media \(hover: hover\) and \(pointer: fine\)\s*{((?:[^{}]|{[^{}]*})*)}/)![1];
    expect(fineHover).toMatch(/&:hover\s*{[^{}]*translate: 0 var\(--shift-lift\)[^{}]*}/);
    expect(body).toMatch(/transition:\s*translate /);
    expect(body).not.toMatch(/transition:\s*transform/);
    expect(body).toContain("box-shadow: var(--elevation-lift)");
    for (const decl of body.matchAll(/transition:\s*([^;]+);/g))
      expect(decl[1]).not.toContain("box-shadow");
  });
  it("motion-nav hides a closed menu, slides on the nav tokens, staggers its items and has an instant path", () => {
    const body = css.match(/@utility motion-nav\s*{([\s\S]*?)\n}/)![1];
    for (const needle of [
      "visibility: hidden",
      "translate: var(--shift-nav) 0",
      "var(--dur-nav-in)",
      "var(--dur-nav-out)",
      "[data-instant]",
      "var(--stagger-nav)",
    ])
      expect(body).toContain(needle);
    expect(css).toMatch(/@keyframes nav-item-in\s*{[^}]*translate: var\(--shift-nav-item\) 0/);
  });
  it("motion-rail is the one recipe that animates width: it widens on the nav tokens, hides when collapsed and snaps under reduced motion", () => {
    const body = css.match(/@utility motion-rail\s*{([\s\S]*?)\n}/)![1];
    for (const needle of [
      "width: 0",
      "width: 210px",
      "margin-right: -8px",
      "visibility: hidden",
      "translate: var(--shift-nav) 0",
      "var(--dur-nav-in)",
      "var(--dur-nav-out)",
      "var(--ease-out)",
    ])
      expect(body).toContain(needle);
    expect(reduced()).toMatch(/\.motion-rail\s*{[^}]*transition-property:\s*opacity, visibility/);
  });
  it("motion-enter rises on the enter tokens, staggers by --enter-i capped at 6, and an instant page skips it", () => {
    const body = css.match(/@utility motion-enter\s*{([\s\S]*?)\n}/)![1];
    for (const needle of [
      "page-enter var(--dur-enter)",
      "min(var(--enter-i, 0), 6) * var(--stagger-enter)",
      ':is([data-page-enter="instant"], [data-page-enter="done"]) &',
    ])
      expect(body).toContain(needle);
    expect(css).toMatch(/@keyframes page-enter\s*{[^}]*translate: 0 var\(--shift-enter\)/);
  });
  it("the settle window outlasts the rise and the capped stagger", () => {
    const ms = (name: string) => Number(css.match(new RegExp(`${name}:\\s*(\\d+)ms`))![1]);
    expect(PAGE_ENTER_SETTLE_MS).toBeGreaterThan(ms("--dur-enter") + 6 * ms("--stagger-enter"));
  });
  it("motion-panel slides from the right on the panel tokens and hides a closed panel", () => {
    const body = css.match(/@utility motion-panel\s*{([\s\S]*?)\n}/)![1];
    for (const needle of ["translate: var(--shift-panel) 0", "visibility: hidden", "var(--dur-panel-in)", "[data-instant]"])
      expect(body).toContain(needle);
  });
  it("motion-swap fades in through a small blur and has an instant path", () => {
    const body = css.match(/@utility motion-swap\s*{([\s\S]*?)\n}/)![1];
    expect(body).toContain("content-swap var(--dur-swap)");
    expect(body).toContain("[data-instant]");
    expect(css).toMatch(/@keyframes content-swap\s*{[^}]*filter: blur\(var\(--blur-swap\)\)/);
  });
  it("motion-pop scales the status dot by --scale-pop", () => {
    const body = css.match(/@utility motion-pop\s*{([\s\S]*?)\n}/)![1];
    expect(body).toContain("status-pop var(--dur-pop)");
    expect(css).toMatch(/@keyframes status-pop\s*{[^}]*scale: var\(--scale-pop\)/);
  });
  it("reduced motion stops the edge flow", () =>
    expect(reduced()).toMatch(/\.motion-flow\s*{[^}]*animation:\s*none/));
  it("graph controls take the overlay tier", () => {
    expect(css).toContain("--xy-controls-button-background-color: var(--popover)");
    expect(css).toContain("--xy-controls-box-shadow: var(--elevation-overlay)");
  });
  it("the viewport easing mirrors --ease-drawer", () => {
    const m = css.match(/--ease-drawer:\s*cubic-bezier\(([^)]+)\)/)!;
    expect(m[1].split(",").map(Number)).toEqual([...VIEWPORT_EASE_POINTS]);
  });
  it("easings are declared in @theme static", () => {
    expect(css).toMatch(/@theme static\s*{[^}]*--ease-out:\s*cubic-bezier\(0\.23, 1, 0\.32, 1\)/);
    expect(css).toMatch(/--ease-spring:\s*cubic-bezier\(0\.34, 1\.32, 0\.64, 1\)/);
  });
});
