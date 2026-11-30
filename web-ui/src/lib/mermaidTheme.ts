import type { MermaidConfig } from "mermaid";

export const DIFF_CLASSES = ["added", "removed", "changed"] as const;
type DiffClass = (typeof DIFF_CLASSES)[number];

export interface MermaidThemeTokens {
  background: string;
  foreground: string;
  card: string;
  muted: string;
  mutedForeground: string;
  border: string;
  success: string;
  error: string;
  warning: string;
}

const TOKEN_PROPERTIES: Record<keyof MermaidThemeTokens, string> = {
  background: "--background",
  foreground: "--foreground",
  card: "--card",
  muted: "--muted",
  mutedForeground: "--muted-foreground",
  border: "--border",
  success: "--status-success",
  error: "--status-error",
  warning: "--status-warning",
};

const DIFF_TOKEN: Record<DiffClass, keyof MermaidThemeTokens> = {
  added: "success",
  removed: "error",
  changed: "warning",
};

export function readMermaidThemeTokens(root?: HTMLElement): MermaidThemeTokens {
  const style = getComputedStyle(root ?? document.documentElement);
  const read = (key: keyof MermaidThemeTokens) =>
    style.getPropertyValue(TOKEN_PROPERTIES[key]).trim();
  return Object.fromEntries(
    (Object.keys(TOKEN_PROPERTIES) as (keyof MermaidThemeTokens)[]).map((k) => [k, read(k)]),
  ) as unknown as MermaidThemeTokens;
}

export function mermaidThemeConfig(
  tokens: MermaidThemeTokens,
): Pick<MermaidConfig, "theme" | "themeVariables" | "themeCSS"> {
  const candidates: Record<string, string> = {
    background: tokens.background,
    primaryColor: tokens.card,
    mainBkg: tokens.card,
    primaryTextColor: tokens.foreground,
    textColor: tokens.foreground,
    primaryBorderColor: tokens.border,
    nodeBorder: tokens.border,
    lineColor: tokens.mutedForeground,
    clusterBkg: tokens.muted,
    noteBkgColor: tokens.muted,
    actorBkg: tokens.card,
    actorBorder: tokens.border,
    actorTextColor: tokens.foreground,
    signalColor: tokens.foreground,
    noteTextColor: tokens.foreground,
  };
  const themeVariables = Object.fromEntries(Object.entries(candidates).filter(([, v]) => v));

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
  const extra = DIFF_CLASSES.filter((c) => {
    const stroke = tokens[DIFF_TOKEN[c]];
    return stroke && !stroke.includes(",") && new RegExp(`^\\s*classDef\\s+${c}\\b`, "m").test(source);
  }).map((c) => `classDef ${c} stroke:${tokens[DIFF_TOKEN[c]]}`);
  return extra.length ? `${source}\n${extra.join("\n")}` : source;
}
