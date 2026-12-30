import type { Palette } from "@archcanvas/react";

type PaletteColour = Exclude<keyof Palette, "namespaces">;

// The box's palette is named after the same shadcn roles as the host's tokens.
const TOKEN_FOR: Record<PaletteColour, string> = {
  background: "--background",
  foreground: "--foreground",
  card: "--card",
  cardForeground: "--card-foreground",
  popover: "--popover",
  popoverForeground: "--popover-foreground",
  muted: "--muted",
  mutedForeground: "--muted-foreground",
  border: "--border",
  input: "--input",
  ring: "--ring",
  primary: "--primary",
  primaryForeground: "--primary-foreground",
  secondary: "--secondary",
  secondaryForeground: "--secondary-foreground",
  accent: "--accent",
  accentForeground: "--accent-foreground",
  destructive: "--destructive",
  destructiveForeground: "--destructive-foreground",
  success: "--status-success",
  warning: "--status-warning",
  info: "--status-info",
};

function pixelProbe(): CanvasRenderingContext2D | null {
  try {
    return document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  } catch {
    return null;
  }
}

function paint(probe: CanvasRenderingContext2D, under: string, colour: string): Uint8ClampedArray {
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = under;
  probe.fillRect(0, 0, 1, 1);
  probe.fillStyle = colour;
  probe.fillRect(0, 0, 1, 1);
  return probe.getImageData(0, 0, 1, 1).data;
}

/**
 * A translucent token (the host's muted, accent and border washes) as the solid colour it shows over
 * the page background: the box measures text contrast on its surfaces and warns on a wash. An opaque
 * colour, or any colour without a canvas to paint it on, is returned as written.
 */
function overBackground(colour: string, background: string, probe: CanvasRenderingContext2D | null): string {
  if (!probe || !background) return colour;
  const onBlack = paint(probe, "black", colour);
  const onWhite = paint(probe, "white", colour);
  if (onBlack.every((v, i) => v === onWhite[i])) return colour;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  const [r, g, b] = paint(probe, background, colour);
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

/** The host's current colours for the ArchCanvas box; a token the host leaves unset keeps the box's own. */
export function readArchCanvasPalette(root: HTMLElement = document.documentElement): Palette {
  const style = getComputedStyle(root);
  const probe = pixelProbe();
  const background = style.getPropertyValue(TOKEN_FOR.background).trim();
  const palette: Palette = {};
  for (const [key, token] of Object.entries(TOKEN_FOR) as [PaletteColour, string][]) {
    const value = style.getPropertyValue(token).trim();
    if (value) palette[key] = overBackground(value, background, probe);
  }
  return palette;
}
