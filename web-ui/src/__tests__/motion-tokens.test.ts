import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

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
  ])("--%s is %s", (name, v) => expect(prop(motionRoot(), name)).toBe(v));
  it("every exit is faster than its enter", () => {
    for (const k of ["menu", "dialog", "panel", "toast"]) {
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
    "hover-lift",
  ])("@utility %s exists", (u) => expect(css).toMatch(new RegExp(`@utility ${u}\\s*{`)));
  it("recipes transition only transform, translate, opacity, filter or colours", () => {
    const allowed = new Set(["transform", "translate", "opacity", "filter", "background-color", "color"]);
    const bodies = [...css.matchAll(/@utility (?:pressable|motion-[a-z]+|hover-lift)\s*{([\s\S]*?)\n}/g)].map(
      (m) => m[1],
    );
    for (const body of bodies)
      for (const decl of body.matchAll(/transition:\s*([^;]+);/g)) {
        for (const part of decl[1].split(","))
          expect(allowed.has(part.trim().split(/\s+/)[0])).toBe(true);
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
  it("easings are declared in @theme static", () => {
    expect(css).toMatch(/@theme static\s*{[^}]*--ease-out:\s*cubic-bezier\(0\.23, 1, 0\.32, 1\)/);
    expect(css).toMatch(/--ease-spring:\s*cubic-bezier\(0\.34, 1\.32, 0\.64, 1\)/);
  });
});
