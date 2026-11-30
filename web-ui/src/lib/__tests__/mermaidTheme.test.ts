import { afterEach, describe, expect, it } from "vitest";
import {
  DIFF_CLASSES,
  mermaidThemeConfig,
  readMermaidThemeTokens,
  withDiffStrokes,
  type MermaidThemeTokens,
} from "../mermaidTheme";

const TOKENS: MermaidThemeTokens = {
  background: "#000001",
  foreground: "#000002",
  card: "#000003",
  muted: "#000004",
  mutedForeground: "#000005",
  border: "#000006",
  success: "#000007",
  error: "#000008",
  warning: "#000009",
};

const EMPTY: MermaidThemeTokens = {
  background: "",
  foreground: "",
  card: "",
  muted: "",
  mutedForeground: "",
  border: "",
  success: "",
  error: "",
  warning: "",
};

describe("mermaidThemeConfig", () => {
  it("maps each diff class to its status token", () => {
    const css = mermaidThemeConfig(TOKENS).themeCSS ?? "";
    for (const [name, token] of [
      ["added", TOKENS.success],
      ["removed", TOKENS.error],
      ["changed", TOKENS.warning],
    ]) {
      const block = css.split("}").find((b) => b.includes(`.${name}`));
      expect(block).toBeDefined();
      expect(block).toContain(`stroke: ${token} !important`);
    }
  });

  it("scopes every diff rule to a diff class", () => {
    const css = mermaidThemeConfig(TOKENS).themeCSS ?? "";
    const selectors = css
      .split("}")
      .map((b) => b.split("{")[0].trim())
      .filter(Boolean)
      .flatMap((s) => s.split(","));
    expect(selectors.length).toBeGreaterThan(0);
    for (const selector of selectors) {
      expect(DIFF_CLASSES.some((c) => selector.includes(`.${c}`))).toBe(true);
    }
  });

  it("maps the base palette to themeVariables", () => {
    const config = mermaidThemeConfig(TOKENS);
    expect(config.theme).toBe("base");
    expect(config.themeVariables).toMatchObject({
      background: TOKENS.background,
      primaryColor: TOKENS.card,
      mainBkg: TOKENS.card,
      primaryTextColor: TOKENS.foreground,
      textColor: TOKENS.foreground,
      primaryBorderColor: TOKENS.border,
      nodeBorder: TOKENS.border,
      lineColor: TOKENS.mutedForeground,
      clusterBkg: TOKENS.muted,
      noteBkgColor: TOKENS.muted,
      actorBkg: TOKENS.card,
      actorBorder: TOKENS.border,
      actorTextColor: TOKENS.foreground,
      signalColor: TOKENS.foreground,
      noteTextColor: TOKENS.foreground,
    });
  });

  it("leaves out tokens it could not read", () => {
    const config = mermaidThemeConfig(EMPTY);
    expect(config.themeVariables).toEqual({});
    expect(config.themeCSS).toBe("");
    expect(config.theme).toBe("base");
  });
});

describe("readMermaidThemeTokens", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--status-success");
  });

  it("reads tokens from CSS custom properties", () => {
    document.documentElement.style.setProperty("--status-success", "#123456");
    expect(readMermaidThemeTokens().success).toBe("#123456");
    document.documentElement.style.removeProperty("--status-success");
    expect(readMermaidThemeTokens().success).toBe("");
  });
});

describe("withDiffStrokes", () => {
  const SRC = "flowchart LR\n  a --> b\n  class a added\n  classDef added stroke-width:3px";

  it("appends the token stroke for each diff class the source declares", () => {
    const out = withDiffStrokes(SRC, TOKENS);
    expect(out).toContain(`classDef added stroke:${TOKENS.success}`);
    expect(out).not.toContain("classDef removed");
  });

  it("leaves a source with no diff classDef untouched", () => {
    const src = "sequenceDiagram\n  A->>B: hi";
    expect(withDiffStrokes(src, TOKENS)).toBe(src);
  });
});
