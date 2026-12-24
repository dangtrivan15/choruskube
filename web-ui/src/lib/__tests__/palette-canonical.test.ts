import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import {
  DAWN,
  MAIN,
  adjustInkOklch,
  shiftL,
  blendOver,
  compositeOver,
  contrastRatio,
  hexToOklch,
  readThemeTokens,
  LIGHT_INK_FLOOR,
  DARK_INK_FLOOR,
  LIGHT_OWN_TINT,
  DARK_OWN_TINT,
} from "./helpers/colorMetrics";

// Guards the theme blocks against drift from canonical Rose Pine and the ink recipes in
// docs/decisions/2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md. It parses the raw
// blocks, so it also catches a hex changed by hand without running the app.
const CSS_PATH = path.resolve(__dirname, "../../index.css");

function readRootBlock(): string {
  const css = readFileSync(CSS_PATH, "utf-8");
  const match = css.match(/:root\s*{([^}]*)}/);
  if (!match) {
    throw new Error("Could not find :root block in index.css");
  }
  return match[1];
}

function readDarkBlock(): string {
  const css = readFileSync(CSS_PATH, "utf-8");
  const match = css.match(/\.dark\s*{([^}]*)}/);
  if (!match) {
    throw new Error("Could not find .dark block in index.css");
  }
  return match[1];
}

function tokenValue(block: string, token: string): string {
  const match = block.match(
    new RegExp(`--${token}:\\s*([^;]+);`),
  );
  if (!match) {
    throw new Error(`Token --${token} not found in :root block`);
  }
  return match[1].trim();
}

describe("light theme accent tokens match canonical Rose Pine Dawn", () => {
  const block = readRootBlock();

  // Canonical Dawn hues (rosepinetheme.com); a deliberate deviation is recorded in
  // docs/decisions/2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md.
  // The text inks (--primary, --destructive, --muted-foreground) are pinned as recipes below instead.
  it.each([
    ["primary-foreground", "#faf4ed"], // base
    ["sidebar-primary-foreground", "#faf4ed"], // base
    ["ring", "#907aa9"], // iris
    ["sidebar-ring", "#907aa9"], // iris
    ["chart-1", "#56949f"], // foam
    ["chart-2", "#907aa9"], // iris
    ["chart-3", "#d7827e"], // rose
    ["chart-4", "#286983"], // pine
    ["chart-5", "#ea9d34"], // gold
    ["status-success", "#56949f"], // foam
    ["status-error", "#b4637a"], // love
    ["status-info", "#286983"], // pine
    ["status-warning", "#ea9d34"], // gold
    ["status-accent", "#797593"], // subtle: paused takes neutral's colour, its glyph tells it apart
    ["status-neutral", "#797593"], // subtle
    ["emphasis", "#907aa9"], // iris
  ])("--%s equals canonical Dawn %s", (token, canonical) => {
    expect(tokenValue(block, token)).toBe(canonical);
  });
});

// Each ink steps OKLCH L from its canonical role, hue and chroma held, until it
// clears 4.5:1 on the theme's darkest text floor (overlay under the hover wash).
// Primary and destructive also render on their own 10% tint, so that tint is a floor too.
const L_INK = (role: "subtle") => adjustInkOklch(DAWN[role], LIGHT_INK_FLOOR, 4.5, "deepen");
const D_INK = (role: "subtle") => adjustInkOklch(MAIN[role], DARK_INK_FLOOR, 4.5, "lift");
const L_TINTED_INK = (role: "iris" | "love") =>
  adjustInkOklch(DAWN[role], LIGHT_INK_FLOOR, 4.5, "deepen", LIGHT_OWN_TINT);
const D_TINTED_INK = (role: "iris" | "love") =>
  adjustInkOklch(MAIN[role], DARK_INK_FLOOR, 4.5, "lift", DARK_OWN_TINT);

describe("ink tokens are hue-true OKLCH adjustments clearing 4.5:1 on the darkest floor", () => {
  it.each([
    [":root", "muted-foreground", L_INK("subtle")],
    [":root", "primary", L_TINTED_INK("iris")],
    [":root", "sidebar-primary", L_TINTED_INK("iris")],
    [":root", "destructive", L_TINTED_INK("love")],
    [":root", "primary-hover", shiftL(L_TINTED_INK("iris"), -0.04)],
    [":root", "destructive-hover", shiftL(L_TINTED_INK("love"), -0.04)],
    [".dark", "muted-foreground", D_INK("subtle")],
    [".dark", "primary", D_TINTED_INK("iris")],
    [".dark", "destructive", D_TINTED_INK("love")],
    [".dark", "primary-hover", shiftL(D_TINTED_INK("iris"), 0.04)],
    [".dark", "destructive-hover", shiftL(D_TINTED_INK("love"), 0.04)],
    // The dark well on the surface is the lightest dark control background, so the outline lifts against it.
    [".dark", "input", adjustInkOklch(MAIN.muted, blendOver(MAIN.text, 0.05, MAIN.surface), 3, "lift")],
  ])("%s --%s equals its recipe", (sel, token, expected) => {
    expect(tokenValue(sel === ":root" ? readRootBlock() : readDarkBlock(), token)).toBe(expected);
  });
});

describe("light theme re-pointed and new tokens match their canonical or recipe value", () => {
  const block = readRootBlock();

  it.each([
    ["input", "#797593"], // canonical subtle
    ["destructive-foreground", "#faf4ed"], // canonical base
    ["sidebar-accent", blendOver(DAWN.iris, 0.12, DAWN.surface)], // iris 12% over surface
    ["secondary", "rgba(87,82,121,0.07)"], // text 7% hover wash
    ["muted", "rgba(87,82,121,0.07)"],
    ["accent", "rgba(87,82,121,0.07)"],
    ["wash", "rgba(87,82,121,0.07)"],
    ["wash-strong", "rgba(87,82,121,0.12)"],
    ["well", "rgba(87,82,121,0.04)"],
    ["backdrop", "rgba(25,23,36,0.22)"],
    ["elevation-sheet", "0 1px 2px rgba(87,82,121,0.05), 0 10px 30px -14px rgba(87,82,121,0.18)"],
    ["elevation-overlay", "0 1px 3px rgba(87,82,121,0.08), 0 18px 48px -16px rgba(87,82,121,0.32)"],
    ["elevation-lift", "0 6px 16px -8px rgba(121,117,147,0.7)"],
  ])("--%s equals %s", (token, expected) => {
    expect(tokenValue(block, token)).toBe(expected);
  });
});

describe("light theme neutral tokens match canonical Rose Pine Dawn", () => {
  const block = readRootBlock();

  // The tiers every contrast floor is built on: a change here is a palette change, recorded in
  // docs/decisions/2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md.
  it.each([
    ["background", "#faf4ed"], // base
    ["card", "#fffaf3"], // surface
    ["popover", "#f2e9e1"], // overlay
    ["sidebar", "#fffaf3"], // surface
    ["foreground", "#575279"], // text
    ["card-foreground", "#575279"], // text
    ["chart-reference", "#575279"], // text
  ])("--%s equals canonical Dawn %s", (token, canonical) => {
    expect(tokenValue(block, token)).toBe(canonical);
  });
});

// The :root pins above exist because a hand-edited hex can drift from canonical
// Rose Pine with nothing catching it. The .dark block had no equivalent guard;
// these blocks close that gap the same way, against Rose Pine's "main" variant.
describe("dark theme accent tokens match canonical Rose Pine main", () => {
  const block = readDarkBlock();

  it.each([
    ["primary", "#c4a7e7"], // iris
    ["ring", "#c4a7e7"], // iris
    ["sidebar-primary", "#c4a7e7"], // iris
    ["sidebar-ring", "#c4a7e7"], // iris
    ["primary-foreground", "#191724"], // base
    ["sidebar-primary-foreground", "#191724"], // base
    ["destructive-foreground", "#191724"], // base
    ["chart-1", "#9ccfd8"], // foam
    ["chart-2", "#c4a7e7"], // iris
    ["chart-3", "#ebbcba"], // rose
    ["chart-5", "#f6c177"], // gold
    ["status-success", "#9ccfd8"], // foam
    ["status-error", "#eb6f92"], // love
    ["status-info", "#31748f"], // pine
    ["status-warning", "#f6c177"], // gold
    ["status-accent", "#908caa"], // subtle: paused takes neutral's colour, its glyph tells it apart
    ["status-neutral", "#908caa"], // subtle
    ["emphasis", "#c4a7e7"], // iris
  ])("--%s equals canonical main %s", (token, canonical) => {
    expect(tokenValue(block, token)).toBe(canonical);
  });
});

describe("dark theme neutral tokens match canonical Rose Pine main", () => {
  const block = readDarkBlock();

  it.each([
    ["background", "#191724"], // base
    ["card", "#1f1d2e"], // surface
    ["popover", "#26233a"], // overlay
    ["sidebar", "#1f1d2e"], // surface
    ["foreground", "#e0def4"], // text
  ])("--%s equals canonical main %s", (token, canonical) => {
    expect(tokenValue(block, token)).toBe(canonical);
  });
});

describe("dark theme re-pointed and new tokens match their canonical or recipe value", () => {
  const block = readDarkBlock();

  it.each([
    ["sidebar-accent", blendOver(MAIN.iris, 0.15, MAIN.surface)], // iris 15% over surface
    ["secondary", "rgba(224,222,244,0.07)"], // text 7% hover wash
    ["muted", "rgba(224,222,244,0.07)"],
    ["accent", "rgba(224,222,244,0.07)"],
    ["wash", "rgba(224,222,244,0.07)"],
    ["wash-strong", "rgba(224,222,244,0.12)"],
    ["well", "rgba(224,222,244,0.05)"],
    ["backdrop", "rgba(0,0,0,0.45)"],
    ["elevation-sheet", "none"],
    ["elevation-overlay", "0 1px 3px rgba(0,0,0,0.3), 0 18px 48px -16px rgba(0,0,0,0.6)"],
    ["chart-4", "#377a95"], // pine lifted to 3:1 on the well over the sheet
    ["chart-reference", "#74708c"], // muted, the same lift
    ["elevation-lift", "0 0 0 1px rgba(224,222,244,0.12), 0 6px 16px -8px rgba(0,0,0,0.6)"],
  ])("--%s equals %s", (token, expected) => {
    expect(tokenValue(block, token)).toBe(expected);
  });
});

// Floors sit just under the light theme's measured ratios (1.105 and 1.070); dark clears both.
const WASH_ON_POPOVER_MIN = 1.1;
const WASH_STRONG_ON_WASH_MIN = 1.07;

describe("a hover wash stays visible on the overlay tier", () => {
  it.each([[":root"], [".dark"]] as const)("%s: a wash on the popover clears its contrast floor against the popover", (sel) => {
    const t = readThemeTokens(sel);
    for (const token of ["wash", "accent"]) {
      expect(contrastRatio(compositeOver(t[token], t["popover"]), t["popover"])).toBeGreaterThanOrEqual(WASH_ON_POPOVER_MIN);
    }
  });

  it.each([[":root"], [".dark"]] as const)("%s: the strong wash clears its contrast floor against the wash", (sel) => {
    const t = readThemeTokens(sel);
    const wash = compositeOver(t["wash"], t["popover"]);
    expect(contrastRatio(compositeOver(t["wash-strong"], t["popover"]), wash)).toBeGreaterThanOrEqual(WASH_STRONG_ON_WASH_MIN);
  });
});

describe("destructive is a deepened ink that keeps status-error's hue", () => {
  it.each([[":root"], [".dark"]] as const)("%s: --destructive and --status-error differ by under 1° of OKLCH hue", (sel) => {
    const t = readThemeTokens(sel);
    const d = Math.abs(hexToOklch(t["destructive"]).H - hexToOklch(t["status-error"]).H) % 360;
    expect(Math.min(d, 360 - d)).toBeLessThan(1);
  });
});
