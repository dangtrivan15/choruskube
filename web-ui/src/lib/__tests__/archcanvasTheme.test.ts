import { afterEach, describe, expect, it } from "vitest";
import { readArchCanvasPalette } from "@/lib/archcanvasTheme";

describe("readArchCanvasPalette", () => {
  let root: HTMLElement;

  afterEach(() => {
    root?.remove();
  });

  function rootWith(tokens: Record<string, string>): HTMLElement {
    root = document.createElement("div");
    for (const [name, value] of Object.entries(tokens)) root.style.setProperty(name, value);
    document.body.appendChild(root);
    return root;
  }

  it("reads the host's shadcn tokens under the box's palette names", () => {
    const palette = readArchCanvasPalette(
      rootWith({
        "--background": "#faf4ed",
        "--card-foreground": "#575279",
        "--muted": "rgba(87,82,121,0.07)",
        "--destructive-foreground": "#faf4ed",
        "--ring": "#6d5784",
        "--status-success": "#286983",
        "--status-warning": "#ea9d34",
        "--status-info": "#56949f",
      }),
    );

    expect(palette).toEqual({
      background: "#faf4ed",
      cardForeground: "#575279",
      muted: "rgba(87,82,121,0.07)",
      destructiveForeground: "#faf4ed",
      ring: "#6d5784",
      success: "#286983",
      warning: "#ea9d34",
      info: "#56949f",
    });
  });

  it("leaves out a token the host does not set, so the box's own colour stays", () => {
    const palette = readArchCanvasPalette(rootWith({ "--foreground": "#575279" }));

    expect(palette).toEqual({ foreground: "#575279" });
    expect(palette).not.toHaveProperty("background");
  });

  it("never sets namespace hues, which the host has no tokens for", () => {
    const palette = readArchCanvasPalette(rootWith({ "--primary": "#6d5784" }));

    expect(palette).not.toHaveProperty("namespaces");
  });
});
