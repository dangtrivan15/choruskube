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
  DAWN,
  resolveTint,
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
    // A dialog footer is a wash on the overlay, so a hovered outline button in it stacks two washes.
    washStrongOnFooter: compositeOver(t["wash-strong"], compositeOver(t["wash"], overlay)),
    wellOnSurface: compositeOver(t["well"], surface),
    wellOnOverlay: compositeOver(t["well"], overlay),
    // The active nav item: iris at 12% over the overlay (hover menu) or base (rail, drawer).
    navSelectedOnOverlay: blendOver(t["ring"], 0.12, overlay),
    navSelectedOnBase: blendOver(t["ring"], 0.12, base),
  };
}
const TEXT_BG_IDS = ["base", "surface", "overlay", "sidebar", "washOnBase", "washOnSurface", "washOnOverlay", "wellOnSurface", "wellOnOverlay"] as const;
const CONTROL_BG_IDS = ["base", "surface", "overlay", "wellOnSurface"] as const;

type Backgrounds = ReturnType<typeof buildBackgrounds>;

function buildRegistry(
  tokens: Record<string, string>,
  bg: Backgrounds,
  selector: ":root" | ".dark" = ":root",
): PairCase[] {
  const cases: PairCase[] = [];
  const push = (ink: string, bgName: string, inkHex: string, bgHex: string, min: number) =>
    cases.push({ ink, bg: bgName, inkHex, bgHex, min });

  for (const inkName of ["foreground", "muted-foreground", "primary", "destructive"]) {
    for (const bgId of TEXT_BG_IDS) {
      push(inkName, bgId, tokens[inkName], bg[bgId], TEXT_CONTRAST_MIN);
    }
  }
  push("foreground", "washStrongOnOverlay", tokens["foreground"], bg.washStrongOnOverlay, TEXT_CONTRAST_MIN);
  push("foreground", "washStrongOnFooter", tokens["foreground"], bg.washStrongOnFooter, TEXT_CONTRAST_MIN);
  push("card-foreground", "surface", tokens["card-foreground"], bg.surface, TEXT_CONTRAST_MIN);
  push("popover-foreground", "overlay", tokens["popover-foreground"], bg.overlay, TEXT_CONTRAST_MIN);
  for (const inkName of ["secondary-foreground", "accent-foreground"]) {
    push(inkName, "washOnOverlay", tokens[inkName], bg.washOnOverlay, TEXT_CONTRAST_MIN);
  }
  // The active nav item's label and hint are foreground: muted-foreground is 4.25:1 on the
  // selected tint in dark. The 2px iris bar is a relieved mark (2.82:1, below 3:1): weight,
  // tint and aria-current also mark the item.
  for (const bgId of ["navSelectedOnOverlay", "navSelectedOnBase"] as const) {
    push("foreground", bgId, tokens["foreground"], bg[bgId], TEXT_CONTRAST_MIN);
  }
  // The shadcn sidebar tokens stay defined for downstream builds; core's nav no longer paints with them.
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
  // The run page's attention banner: primary ink on the error and warning callout tints.
  for (const status of ["error", "warning"] as const) {
    push("primary", `tint-status-${status}`, tokens["primary"], resolveTint(selector, `status-${status}`, "tint"), TEXT_CONTRAST_MIN);
  }
  for (const bgId of CONTROL_BG_IDS) {
    for (const inkName of ["ring", "input", "destructive"]) {
      push(inkName, bgId, tokens[inkName], bg[bgId], NON_TEXT_CONTRAST_MIN);
    }
  }
  return cases;
}

const THEMES = [
  { theme: "light" as const, selector: ":root" as const },
  { theme: "dark" as const, selector: ".dark" as const },
];

describe.each(THEMES)("text/control contrast registry — $theme", ({ theme, selector }) => {
  const tokens = readThemeTokens(selector);
  const registry = buildRegistry(tokens, buildBackgrounds(tokens), selector);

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
