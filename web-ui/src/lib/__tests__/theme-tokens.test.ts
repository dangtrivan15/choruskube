import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

/**
 * Anti-drift guard over index.css's light `:root` neutrals: pins them to the
 * canonical Rose Pine Dawn values (docs/decisions/2026-08-29---01-original-rose-pine-dawn-light-theme.md)
 * and asserts `:root` never falls out of parity with `.dark`.
 */
const cssPath = path.resolve(__dirname, "../../index.css");
const css = fs.readFileSync(cssPath, "utf-8");

function block(selector: string): string {
  const re = new RegExp(`${selector}\\s*{([^}]*)}`);
  const match = css.match(re);
  if (!match) {
    throw new Error(`Could not find ${selector} block in index.css`);
  }
  return match[1];
}

function tokenValue(cssBlock: string, token: string): string {
  const match = cssBlock.match(new RegExp(`--${token}:\\s*([^;]+);`));
  if (!match) {
    throw new Error(`Token --${token} not found`);
  }
  return match[1].trim();
}

function tokenNames(cssBlock: string): string[] {
  return Array.from(cssBlock.matchAll(/--([a-z0-9-]+):/g)).map((m) => m[1]);
}

interface CssRule {
  selector: string;
  body: string;
}

/** Flat rules only: a selector of attribute selectors and pseudo-classes, as every toast rule is. */
function rulesOf(source: string): CssRule[] {
  const uncommented = source.replace(/\/\*[\s\S]*?\*\//g, "");
  return Array.from(uncommented.matchAll(/([^{}]+)\{([^{}]*)\}/g)).map((m) => ({ selector: m[1].trim(), body: m[2] }));
}

const DEFAULT_TOAST_SELECTOR = ":root [data-sonner-toaster] [data-sonner-toast]";
const toastRules = () => rulesOf(css).filter((r) => r.selector.startsWith(":root [data-sonner-toaster]"));
const sonnerRules = () =>
  rulesOf(fs.readFileSync(path.resolve(__dirname, "../../../node_modules/sonner/dist/styles.css"), "utf-8"));

/** The class-column of a selector's specificity: its attribute selectors plus pseudo-classes. */
function specificity(selector: string): number {
  return (selector.match(/\[[^\]]*\]|(?<!:):(?!:)[a-z-]+/g) ?? []).length;
}

describe("light :root neutrals equal canonical Rose Pine Dawn", () => {
  const root = block(":root");

  it.each([
    ["background", "#faf4ed"],
    ["foreground", "#575279"],
    ["card-foreground", "#575279"],
    ["popover", "#f2e9e1"],
    ["popover-foreground", "#575279"],
    ["secondary", "rgba(87,82,121,0.07)"],
    ["secondary-foreground", "#575279"],
    ["muted", "rgba(87,82,121,0.07)"],
    ["accent", "rgba(87,82,121,0.07)"],
    ["accent-foreground", "#575279"],
    ["sidebar", "#fffaf3"],
    ["sidebar-foreground", "#575279"],
    ["sidebar-accent", "#f2ebea"],
    ["sidebar-accent-foreground", "#575279"],
    ["input", "#797593"],
  ])("--%s equals canonical Dawn %s", (token, canonical) => {
    expect(tokenValue(root, token)).toBe(canonical);
  });

  it.each([
    ["border", "rgba(87,82,121,0.08)"],
    ["sidebar-border", "rgba(87,82,121,0.08)"],
  ])("--%s equals the corrected ink-alpha value %s", (token, canonical) => {
    expect(tokenValue(root, token)).toBe(canonical);
  });

  it("no drifted lilac literal remains in the light :root block", () => {
    for (const drifted of ["#3e3859", "#fafaf7", "#f1eef5", "#e6dfee", "62,56,89", "62, 56, 89"]) {
      expect(root).not.toContain(drifted);
    }
  });
});

describe(":root / .dark token parity", () => {
  it("every token defined in .dark is also defined in :root", () => {
    const root = block(":root");
    const dark = block("\\.dark");
    const rootNames = new Set(tokenNames(root));
    for (const name of tokenNames(dark)) {
      expect(rootNames.has(name)).toBe(true);
    }
  });

  // Not a blanket reverse-parity check: `--radius` is a non-themed constant
  // that legitimately lives only in `:root`, so only the *color* tokens
  // (anything with a hex or rgba() value) are required to appear in both.
  it("every color token defined in :root is also defined in .dark", () => {
    const root = block(":root");
    const dark = block("\\.dark");
    const darkNames = new Set(tokenNames(dark));
    const colorTokenNames = tokenNames(root).filter((name) => {
      const value = tokenValue(root, name);
      return value.startsWith("#") || value.startsWith("rgba(");
    });
    expect(colorTokenNames.length).toBeGreaterThan(0);
    for (const name of colorTokenNames) {
      expect(darkNames.has(name)).toBe(true);
    }
  });
});

describe("toast bridge maps each rich-color type to its matching status token", () => {
  const TYPES: [string, string][] = [
    ["success", "success"],
    ["info", "info"],
    ["warning", "warning"],
    ["error", "error"],
  ];

  it.each(TYPES)("--%s-bg references --status-%s, --%s-border is transparent, --%s-text is the popover foreground", (type, token) => {
    const bgMatch = css.match(new RegExp(`--${type}-bg:\\s*([^;]+);`));
    const borderMatch = css.match(new RegExp(`--${type}-border:\\s*([^;]+);`));
    const textMatch = css.match(new RegExp(`--${type}-text:\\s*([^;]+);`));
    expect(bgMatch?.[1]).toContain(`--status-${token}`);
    expect(borderMatch?.[1].trim()).toBe("transparent");
    expect(textMatch?.[1].trim()).toBe("var(--popover-foreground)");
  });

  it("the default toast is the popover tier, borderless, with the overlay shadow and spring transform", () => {
    expect(css).toMatch(/--normal-bg:\s*var\(--popover\)/);
    expect(css).toMatch(/--normal-border:\s*transparent/);
    expect(css).toMatch(/--normal-text:\s*var\(--popover-foreground\)/);
    const rule = css.match(/:root \[data-sonner-toaster\] \[data-sonner-toast\]\s*\{([^}]*)\}/);
    expect(rule?.[1]).toContain("box-shadow: var(--elevation-overlay)");
    expect(rule?.[1]).toContain("transform var(--dur-toast-in) var(--ease-spring-toast)");
  });

  it("a toast being swiped is untransitioned, outranking the default toast rule", () => {
    const rule = toastRules().find((r) => r.selector.includes("[data-swiping='true']"));
    expect(rule?.body).toMatch(/transition:\s*none/);
    expect(specificity(rule!.selector)).toBeGreaterThan(specificity(DEFAULT_TOAST_SELECTOR));
  });

  it("a removed toast exits over --dur-toast-out with ease-out, keeping sonner's height and shadow timings", () => {
    const rule = toastRules().find((r) => r.selector.includes("[data-removed='true']"));
    expect(rule?.body).toContain("transform var(--dur-toast-out) var(--ease-out)");
    expect(rule?.body).toContain("opacity var(--dur-toast-out) var(--ease-out)");
    expect(rule?.body).toContain("height 400ms ease");
    expect(rule?.body).toContain("box-shadow 200ms ease");
  });

  // Sonner appends its sheet after ours at runtime, so a tie loses: only a strictly higher rank wins.
  it("the removed rule outranks every sonner rule that times a removed toast", () => {
    const ours = toastRules().find((r) => r.selector.includes("[data-removed='true']"))!;
    const theirs = sonnerRules().filter((r) => r.selector.includes("[data-removed='true']") && /transition:/.test(r.body));
    expect(theirs.length).toBeGreaterThan(0);
    for (const r of theirs) expect(specificity(ours.selector)).toBeGreaterThan(specificity(r.selector));
  });

  it.each(TYPES)("has an icon rule using var(--status-%s)", (type, token) => {
    const re = new RegExp(`\\[data-type='${type}'\\][^{]*\\{[^}]*color:\\s*var\\(--status-${token}\\)`);
    expect(css).toMatch(re);
  });

  it("the bridge block sits outside every @layer", () => {
    const selectorIndex = css.indexOf(":root [data-sonner-toaster][data-sonner-theme]");
    expect(selectorIndex).toBeGreaterThan(-1);
    const before = css.slice(0, selectorIndex);
    let depth = 0;
    for (const ch of before) {
      if (ch === "{") depth += 1;
      if (ch === "}") depth -= 1;
    }
    expect(depth).toBe(0);
  });
});

describe("--status-* tokens are pairwise-distinct within a theme", () => {
  const STATUS_TOKENS = ["status-success", "status-error", "status-info", "status-warning", "status-neutral"];
  const THEMES = [
    [":root", ":root"],
    [".dark", "\\.dark"],
  ];

  // Paused/held is told apart from pending by its pause glyph and status word, not by
  // colour: giving accent its own hue would share iris with the action colour.
  it.each(THEMES)("--status-accent equals --status-neutral within %s", (_label, selector) => {
    const cssBlock = block(selector);
    expect(tokenValue(cssBlock, "status-accent")).toBe(tokenValue(cssBlock, "status-neutral"));
  });

  it.each(THEMES)("the other five --status-* hexes are pairwise-unequal within %s", (_label, selector) => {
    const cssBlock = block(selector);
    const values = STATUS_TOKENS.map((token) => tokenValue(cssBlock, token));
    expect(new Set(values).size).toBe(values.length);
  });
});
