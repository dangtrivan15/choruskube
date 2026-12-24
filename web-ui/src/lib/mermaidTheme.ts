import type { MermaidConfig } from "mermaid";

export const DIFF_CLASSES = ["added", "removed", "changed"] as const;
type DiffClass = (typeof DIFF_CLASSES)[number];

export interface MermaidThemeTokens {
  background: string;
  foreground: string;
  card: string;
  muted: string;
  mutedForeground: string;
  input: string;
  success: string;
  error: string;
  warning: string;
}

const TOKEN_PROPERTIES: Record<keyof MermaidThemeTokens, string> = {
  background: "--background",
  foreground: "--foreground",
  card: "--card",
  // --muted is a translucent wash; mermaid's cluster and note fills need an opaque tone.
  muted: "--popover",
  mutedForeground: "--muted-foreground",
  // --border is an 8%-alpha divider (about 1.1:1 on light); --input is the outline token
  // docs/decisions/2026-09-26---01-aa-contrast-text-and-controls.md raised to AA contrast.
  input: "--input",
  success: "--status-success",
  error: "--status-error",
  warning: "--status-warning",
};

const DIFF_TOKEN: Record<DiffClass, keyof MermaidThemeTokens> = {
  added: "success",
  removed: "error",
  changed: "warning",
};

// Mermaid's color library throws on any other format (oklch, color(), lab), and on a 5- or
// 7-digit hex.
const HEX = "#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})";
const MERMAID_COLOR = new RegExp(`^(?:${HEX}|rgba?\\([^()]*\\))$`, "i");
const HEX_COLOR = new RegExp(`^${HEX}$`, "i");

function colorProbe(): CanvasRenderingContext2D | null {
  try {
    return document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  } catch {
    return null;
  }
}

/** One CSS color in a format mermaid parses, or "" when it is not a color at all.
 *  A canvas keeps a wide-gamut color (oklch, color()) as written, so that one is painted
 *  and read back as sRGB pixels. */
function normalizeColor(value: string, probe: CanvasRenderingContext2D | null): string {
  if (!value) return "";
  if (!probe) return MERMAID_COLOR.test(value) ? value : "";
  // fillStyle ignores a value it cannot parse, so an invalid one reads back as the sentinel.
  probe.fillStyle = "black";
  probe.fillStyle = value;
  const first = probe.fillStyle;
  probe.fillStyle = "white";
  probe.fillStyle = value;
  if (typeof first !== "string" || probe.fillStyle !== first) return "";
  if (MERMAID_COLOR.test(first)) return first;
  probe.clearRect(0, 0, 1, 1);
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}${a === 255 ? "" : hex(a)}`;
}

export function readMermaidThemeTokens(root?: HTMLElement): MermaidThemeTokens {
  const style = getComputedStyle(root ?? document.documentElement);
  const probe = colorProbe();
  const read = (key: keyof MermaidThemeTokens) =>
    normalizeColor(style.getPropertyValue(TOKEN_PROPERTIES[key]).trim(), probe);
  return Object.fromEntries(
    (Object.keys(TOKEN_PROPERTIES) as (keyof MermaidThemeTokens)[]).map((k) => [k, read(k)]),
  ) as unknown as MermaidThemeTokens;
}

export function mermaidThemeConfig(
  tokens: MermaidThemeTokens,
  dark: boolean,
): Pick<MermaidConfig, "theme" | "themeVariables" | "themeCSS"> {
  const candidates: Record<string, string> = {
    background: tokens.background,
    primaryColor: tokens.card,
    mainBkg: tokens.card,
    primaryTextColor: tokens.foreground,
    textColor: tokens.foreground,
    primaryBorderColor: tokens.input,
    nodeBorder: tokens.input,
    lineColor: tokens.mutedForeground,
    clusterBkg: tokens.muted,
    noteBkgColor: tokens.muted,
    actorBkg: tokens.card,
    actorBorder: tokens.input,
    actorTextColor: tokens.foreground,
    signalColor: tokens.foreground,
    noteTextColor: tokens.foreground,
  };
  const themeVariables = {
    ...Object.fromEntries(Object.entries(candidates).filter(([, v]) => v)),
    // Mermaid derives its secondary fills (ER attribute rows among them) light unless told.
    darkMode: dark,
  };

  // Mermaid puts a classDef class on the node's <g> but not on edge paths; edges are
  // colored by withDiffStrokes instead.
  const themeCSS = DIFF_CLASSES.filter((c) => tokens[DIFF_TOKEN[c]])
    .map((c) => {
      const stroke = tokens[DIFF_TOKEN[c]];
      return `.node.${c} rect, .node.${c} circle, .node.${c} ellipse, .node.${c} polygon, .node.${c} path { stroke: ${stroke} !important; }`;
    })
    .join("\n");

  return { theme: "base", themeVariables, themeCSS };
}

/** Edges carry no class name in the SVG, only their classDef's compiled styles, so the theme
 *  color has to ride in as a later classDef line (the last `stroke` wins). */
export function withDiffStrokes(source: string, tokens: MermaidThemeTokens): string {
  // A classDef line splits its styles on commas and rejects parentheses: only hex survives it.
  // Its class list is comma-separated too (`classDef base,added ...`).
  const extra = DIFF_CLASSES.filter((c) => {
    const stroke = tokens[DIFF_TOKEN[c]];
    return HEX_COLOR.test(stroke) && new RegExp(`^\\s*classDef\\s+(?:[^\\s,]+,)*${c}\\b`, "m").test(source);
  }).map((c) => `classDef ${c} stroke:${tokens[DIFF_TOKEN[c]]}`);
  return extra.length ? `${source}\n${extra.join("\n")}` : source;
}
