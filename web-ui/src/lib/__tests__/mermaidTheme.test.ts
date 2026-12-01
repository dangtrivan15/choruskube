import { afterEach, describe, expect, it, vi } from "vitest";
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
  input: "#000006",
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
  input: "",
  success: "",
  error: "",
  warning: "",
};

describe("mermaidThemeConfig", () => {
  it("maps each diff class to its status token", () => {
    const css = mermaidThemeConfig(TOKENS, false).themeCSS ?? "";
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
    const css = mermaidThemeConfig(TOKENS, false).themeCSS ?? "";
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
    const config = mermaidThemeConfig(TOKENS, false);
    expect(config.theme).toBe("base");
    expect(config.themeVariables).toMatchObject({
      background: TOKENS.background,
      primaryColor: TOKENS.card,
      mainBkg: TOKENS.card,
      primaryTextColor: TOKENS.foreground,
      textColor: TOKENS.foreground,
      primaryBorderColor: TOKENS.input,
      nodeBorder: TOKENS.input,
      lineColor: TOKENS.mutedForeground,
      clusterBkg: TOKENS.muted,
      noteBkgColor: TOKENS.muted,
      actorBkg: TOKENS.card,
      actorBorder: TOKENS.input,
      actorTextColor: TOKENS.foreground,
      signalColor: TOKENS.foreground,
      noteTextColor: TOKENS.foreground,
    });
  });

  it("leaves out tokens it could not read", () => {
    const config = mermaidThemeConfig(EMPTY, false);
    expect(config.themeVariables).toEqual({ darkMode: false });
    expect(config.themeCSS).toBe("");
    expect(config.theme).toBe("base");
  });

  // Mermaid derives its secondary fills (ER attribute rows among them) light unless told the theme is dark.
  it("tells mermaid whether the theme is dark", () => {
    expect(mermaidThemeConfig(TOKENS, true).themeVariables?.darkMode).toBe(true);
    expect(mermaidThemeConfig(TOKENS, false).themeVariables?.darkMode).toBe(false);
  });
});

describe("readMermaidThemeTokens", () => {
  afterEach(() => {
    for (const p of ["--status-success", "--card", "--input"]) {
      document.documentElement.style.removeProperty(p);
    }
  });

  it("reads tokens from CSS custom properties", () => {
    document.documentElement.style.setProperty("--status-success", "#123456");
    expect(readMermaidThemeTokens().success).toBe("#123456");
    document.documentElement.style.removeProperty("--status-success");
    expect(readMermaidThemeTokens().success).toBe("");
  });

  it("reads node borders from --input", () => {
    document.documentElement.style.setProperty("--input", "#797593");
    expect(readMermaidThemeTokens().input).toBe("#797593");
  });

  // happy-dom has no 2D canvas, so only formats mermaid already parses survive.
  it("drops a token mermaid cannot parse when it cannot be normalized", () => {
    document.documentElement.style.setProperty("--card", "oklch(0.98 0.01 80)");
    document.documentElement.style.setProperty("--status-success", "rgba(255, 255, 255, 0.55)");
    const tokens = readMermaidThemeTokens();
    expect(tokens.card).toBe("");
    expect(tokens.success).toBe("rgba(255, 255, 255, 0.55)");
  });

  it("drops a hex token of a length no color has when it cannot be normalized", () => {
    for (const value of ["#12345", "#1234567"]) {
      document.documentElement.style.setProperty("--card", value);
      expect(readMermaidThemeTokens().card).toBe("");
    }
  });
});

describe("readMermaidThemeTokens with a canvas", () => {
  /** A 2D context whose fillStyle ignores a value `accepts` rejects, as a browser ignores one it
   *  cannot parse, and whose one pixel reads back as `pixel`. */
  function stubCanvas(pixel: number[], accepts: (value: string) => boolean) {
    let fill = "#000000";
    const context = {
      get fillStyle() {
        return fill;
      },
      set fillStyle(value: string) {
        if (value === "black") fill = "#000000";
        else if (value === "white") fill = "#ffffff";
        else if (accepts(value)) fill = value;
      },
      clearRect: vi.fn(),
      fillRect: vi.fn(),
      getImageData: vi.fn(() => ({ data: Uint8ClampedArray.from(pixel) })),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as CanvasRenderingContext2D,
    );
    return context;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    for (const p of ["--card", "--input"]) {
      document.documentElement.style.removeProperty(p);
    }
  });

  it("paints a wide-gamut token and reads it back as hex", () => {
    const context = stubCanvas([86, 148, 159, 255], (v) => v.startsWith("oklch("));
    document.documentElement.style.setProperty("--card", "oklch(0.7 0.1 200)");
    expect(readMermaidThemeTokens().card).toBe("#56949f");
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 1, 1);
  });

  it("keeps a translucent pixel's alpha as a fourth hex pair", () => {
    stubCanvas([1, 2, 3, 128], (v) => v.startsWith("color("));
    document.documentElement.style.setProperty("--card", "color(display-p3 0 0 0 / 0.5)");
    expect(readMermaidThemeTokens().card).toBe("#01020380");
  });

  it("drops a value the canvas does not take as a color", () => {
    stubCanvas([0, 0, 0, 255], () => false);
    document.documentElement.style.setProperty("--card", "not-a-color");
    expect(readMermaidThemeTokens().card).toBe("");
  });

  it("passes a value mermaid parses through without painting it", () => {
    const context = stubCanvas([0, 0, 0, 255], () => true);
    document.documentElement.style.setProperty("--input", "#797593");
    expect(readMermaidThemeTokens().input).toBe("#797593");
    expect(context.getImageData).not.toHaveBeenCalled();
  });

  it("keeps only mermaid's own formats when getContext throws", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
      throw new Error("no canvas");
    });
    document.documentElement.style.setProperty("--card", "oklch(0.7 0.1 200)");
    document.documentElement.style.setProperty("--input", "#797593");
    const tokens = readMermaidThemeTokens();
    expect(tokens.card).toBe("");
    expect(tokens.input).toBe("#797593");
  });
});

describe("withDiffStrokes", () => {
  const SRC = "flowchart LR\n  a --> b\n  class a added\n  classDef added stroke-width:3px";

  it("appends the token stroke for each diff class the source declares", () => {
    const out = withDiffStrokes(SRC, TOKENS);
    expect(out).toContain(`classDef added stroke:${TOKENS.success}`);
    expect(out).not.toContain("classDef removed");
  });

  // One classDef line may define several classes; an edge of any of them is colored only by the
  // appended line.
  it("appends the token stroke for a diff class named in a multi-name classDef", () => {
    const src = "flowchart LR\n  a e1@==> b\n  class e1 added\n  classDef base,added stroke-width:3px";
    expect(withDiffStrokes(src, TOKENS)).toContain(`classDef added stroke:${TOKENS.success}`);
  });

  // A classDef value is split on commas and ends at a space, so anything but hex corrupts the line.
  it("appends nothing for a status token that is not hex", () => {
    for (const success of ["rgba(1, 2, 3, 0.5)", "oklch(0.7 0.1 200)", "not-a-color"]) {
      expect(withDiffStrokes(SRC, { ...TOKENS, success })).toBe(SRC);
    }
  });

  it("appends nothing for a hex token of a length no color has", () => {
    for (const success of ["#12", "#12345", "#1234567", "#123456789"]) {
      expect(withDiffStrokes(SRC, { ...TOKENS, success })).toBe(SRC);
    }
  });

  it("appends a hex token of every length a color has", () => {
    for (const success of ["#abc", "#abcd", "#aabbcc", "#aabbccdd"]) {
      expect(withDiffStrokes(SRC, { ...TOKENS, success })).toContain(`classDef added stroke:${success}`);
    }
  });

  it("leaves a source with no diff classDef untouched", () => {
    const src = "sequenceDiagram\n  A->>B: hi";
    expect(withDiffStrokes(src, TOKENS)).toBe(src);
  });
});
