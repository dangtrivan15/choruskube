/**
 * The contrast gate: recomputes every text/control ink-background pair from
 * index.css on each test run, so a palette edit that drops a pair below WCAG
 * AA is caught here instead of at eyeball review. See
 * docs/decisions/2026-09-26---01-aa-contrast-text-and-controls.md and
 * docs/decisions/2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import {
  readThemeTokens,
  parseCssColor,
  contrastRatio,
  blendOver,
  compositeOver,
  toHex,
  DAWN,
  TEXT_CONTRAST_MIN,
  NON_TEXT_CONTRAST_MIN,
} from "./helpers/colorMetrics";

const CSS_PATH = path.resolve(__dirname, "../../index.css");
const rawCss = readFileSync(CSS_PATH, "utf-8");

// ---------------------------------------------------------------------------
// Flat-tier guard. The background model below has only the opaque tiers and
// the translucent washes over them; a gradient or glass layer under text would
// put an unmodelled floor beneath every pair.
// ---------------------------------------------------------------------------
describe("index.css paints only flat tiers", () => {
  it("has no light body background, no radial gradient and no glass token", () => {
    expect(rawCss).not.toMatch(/html:not\(\.dark\)\s+body/);
    expect(rawCss).not.toContain("radial-gradient(");
    expect(rawCss).not.toContain("surface-glass");
  });
});

describe("focus-visible base layer applies outline-ring at full opacity", () => {
  it("index.css declares outline-ring, not an alphaed outline-ring/NN", () => {
    expect(rawCss).toContain("outline-ring;");
    expect(rawCss).not.toContain("outline-ring/");
  });
});

describe("a translucent ink token cannot be measured silently", () => {
  it("parseHex/contrastRatio throw on an rgba() ink instead of computing a wrong ratio", () => {
    // The pre-fix light --input value — proves a translucent ink/control token
    // fails loudly rather than being measured against the wrong math.
    expect(() => contrastRatio("rgba(87,82,121,0.12)", "#faf4ed")).toThrow();
  });

  it("parseCssColor throws on a non-hex, non-rgb() value", () => {
    expect(() => parseCssColor("oklab(0.6 0.03 0.02)")).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Background model
// ---------------------------------------------------------------------------

interface PairCase {
  ink: string;
  bg: string;
  inkHex: string;
  bgHex: string;
  min: number;
}

function buildBackgrounds(t: Record<string, string>) {
  const base = t["background"], surface = t["card"], overlay = t["popover"], sidebar = t["sidebar"];
  return {
    base, surface, overlay, sidebar,
    sidebarAccent: t["sidebar-accent"],
    washOnBase: compositeOver(t["wash"], base),
    washOnSurface: compositeOver(t["wash"], surface),
    washOnOverlay: compositeOver(t["wash"], overlay),         // the darkest light floor
    washStrongOnOverlay: compositeOver(t["wash-strong"], overlay),
    wellOnSurface: compositeOver(t["well"], surface),
  };
}
const TEXT_BG_IDS = ["base", "surface", "overlay", "sidebar", "washOnBase", "washOnSurface", "washOnOverlay", "wellOnSurface"] as const;
const CONTROL_BG_IDS = ["base", "surface", "overlay", "wellOnSurface"] as const;

type Backgrounds = ReturnType<typeof buildBackgrounds>;

/** `token` painted at `opacity` of its own alpha over `bgHex` — what a Tailwind `bg-<token>/<n>` renders. */
function fillOver(token: string, opacity: number, bgHex: string): string {
  const { rgb, alpha } = parseCssColor(token);
  return blendOver(toHex(rgb), alpha * opacity, bgHex);
}

// Dark mode alone fills entries and outline buttons (`dark:bg-muted/50`, `dark:hover:bg-muted/70`,
// `dark:bg-input/30`, `dark:hover:bg-input/50` in components/ui); light leaves them transparent.
function buildDarkFills(t: Record<string, string>, bg: Backgrounds) {
  return {
    entryFillBase: fillOver(t["muted"], 0.5, bg.base),
    entryFillSurface: fillOver(t["muted"], 0.5, bg.surface),
    entryHoverSurface: fillOver(t["muted"], 0.7, bg.surface),
    outlineFillBase: fillOver(t["input"], 0.3, bg.base),
    outlineFillSurface: fillOver(t["input"], 0.3, bg.surface),
    outlineHoverBase: fillOver(t["input"], 0.5, bg.base),
    outlineHoverSurface: fillOver(t["input"], 0.5, bg.surface),
  };
}

function buildRegistry(tokens: Record<string, string>, bg: Backgrounds): PairCase[] {
  const cases: PairCase[] = [];
  const push = (ink: string, bgName: string, inkHex: string, bgHex: string, min: number) =>
    cases.push({ ink, bg: bgName, inkHex, bgHex, min });

  for (const inkName of ["foreground", "muted-foreground", "primary", "destructive"]) {
    for (const bgId of TEXT_BG_IDS) {
      push(inkName, bgId, tokens[inkName], bg[bgId], TEXT_CONTRAST_MIN);
    }
  }
  push("foreground", "washStrongOnOverlay", tokens["foreground"], bg.washStrongOnOverlay, TEXT_CONTRAST_MIN);
  push("card-foreground", "surface", tokens["card-foreground"], bg.surface, TEXT_CONTRAST_MIN);
  push("popover-foreground", "overlay", tokens["popover-foreground"], bg.overlay, TEXT_CONTRAST_MIN);
  for (const inkName of ["secondary-foreground", "accent-foreground"]) {
    push(inkName, "washOnOverlay", tokens[inkName], bg.washOnOverlay, TEXT_CONTRAST_MIN);
  }
  // A nav item rests on the sidebar and is hovered or selected on --sidebar-accent.
  for (const inkName of ["sidebar-foreground", "sidebar-accent-foreground"]) {
    for (const bgId of ["sidebar", "sidebarAccent"] as const) {
      push(inkName, bgId, tokens[inkName], bg[bgId], TEXT_CONTRAST_MIN);
    }
  }
  for (const [inkName, fill] of [
    ["primary-foreground", "primary"],
    ["primary-foreground", "primary-hover"],
    ["destructive-foreground", "destructive"],
    ["destructive-foreground", "destructive-hover"],
    ["sidebar-primary-foreground", "sidebar-primary"],
  ] as const) {
    push(inkName, `${fill}(fill)`, tokens[inkName], tokens[fill], TEXT_CONTRAST_MIN);
  }

  for (const inkName of ["primary", "destructive"]) {
    for (const bgId of ["base", "surface", "wellOnSurface", "overlay"] as const) {
      push(inkName, `tint10(${inkName},${bgId})`, tokens[inkName], blendOver(tokens[inkName], 0.1, bg[bgId]), TEXT_CONTRAST_MIN);
    }
  }
  for (const bgId of CONTROL_BG_IDS) {
    for (const inkName of ["ring", "input", "destructive"]) {
      push(inkName, bgId, tokens[inkName], bg[bgId], NON_TEXT_CONTRAST_MIN);
    }
  }
  return cases;
}

function buildDarkFillRegistry(tokens: Record<string, string>, bg: Backgrounds): PairCase[] {
  const fills = buildDarkFills(tokens, bg);
  const cases: PairCase[] = [];
  for (const inkName of ["muted-foreground", "foreground"]) {
    for (const bgId of ["entryFillBase", "entryFillSurface", "entryHoverSurface"] as const) {
      cases.push({ ink: inkName, bg: bgId, inkHex: tokens[inkName], bgHex: fills[bgId], min: TEXT_CONTRAST_MIN });
    }
  }
  for (const bgId of ["outlineFillBase", "outlineFillSurface", "outlineHoverBase", "outlineHoverSurface"] as const) {
    cases.push({
      ink: "foreground(outline-button)",
      bg: bgId,
      inkHex: tokens["foreground"],
      bgHex: fills[bgId],
      min: TEXT_CONTRAST_MIN,
    });
  }
  return cases;
}

const THEMES = [
  {
    theme: "light" as const,
    selector: ":root" as const,
    build: (tokens: Record<string, string>) => buildRegistry(tokens, buildBackgrounds(tokens)),
  },
  {
    theme: "dark" as const,
    selector: ".dark" as const,
    build: (tokens: Record<string, string>) => {
      const bg = buildBackgrounds(tokens);
      return [...buildRegistry(tokens, bg), ...buildDarkFillRegistry(tokens, bg)];
    },
  },
];

describe.each(THEMES)("text/control contrast registry — $theme", ({ theme, selector, build }) => {
  const tokens = readThemeTokens(selector);
  const registry = build(tokens);

  it("the registry is non-empty", () => {
    expect(registry.length).toBeGreaterThan(0);
  });

  it.each(registry.map((c): [string, PairCase] => [`--${c.ink} on ${c.bg}`, c]))(
    "%s clears its AA floor",
    (_label, c) => {
      const ratio = contrastRatio(c.inkHex, c.bgHex);
      expect(
        ratio,
        `${theme}: --${c.ink} on ${c.bg} = ${ratio.toFixed(2)} < ${c.min}`,
      ).toBeGreaterThanOrEqual(c.min);
    },
  );
});

describe("the registry catches a regressed ink", () => {
  it("reverting light --muted-foreground to canonical subtle fails its pair on base", () => {
    const reverted = { ...readThemeTokens(":root"), "muted-foreground": DAWN.subtle };
    const failing = buildRegistry(reverted, buildBackgrounds(reverted))
      .filter((c) => contrastRatio(c.inkHex, c.bgHex) < c.min)
      .map((c) => `--${c.ink} on ${c.bg}`);
    expect(failing).toContain("--muted-foreground on base");
  });
});
