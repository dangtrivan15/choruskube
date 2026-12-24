import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Lock } from "lucide-react";
import { Pill } from "../Pill";
import { PILL_TONE_CLASSES } from "@/lib/pillTones";

describe("PILL_TONE_CLASSES", () => {
  it.each(Object.entries(PILL_TONE_CLASSES))("%s names one token across tint, mark and dot", (_tone, c) => {
    expect(c.tint).toMatch(/^bg-tint-/);
    expect(c.mark).toMatch(/^text-/);
    expect(c.dot).toMatch(/^before:bg-/);
    const token = c.tint.replace(/^bg-tint-/, "");
    expect(c.mark).toBe(`text-${token}`);
    expect(c.dot).toBe(`before:bg-${token}`);
  });
});

describe("Pill", () => {
  it("tints the root, keeps words foreground and puts the tone on the icon and dot", () => {
    render(<Pill tone="warning" icon={Lock} dot data-testid="p">Blocked</Pill>);
    const root = screen.getByTestId("p");
    expect(root).toHaveClass("bg-tint-status-warning", "text-foreground", "before:bg-status-warning", "h-5", "text-xs");
    expect(root.className).not.toMatch(/\btext-status-|border-(status|chart)-/);
    const svg = root.querySelector("svg");
    expect(svg).toHaveClass("text-status-warning");
    expect(svg).toHaveAttribute("aria-hidden", "true");
  });

  it("draws no dot unless asked", () => {
    render(<Pill tone="warning" data-testid="p">Blocked</Pill>);
    expect(screen.getByTestId("p").className).not.toContain("before:bg-");
  });

  it("compact uses the 11px size", () => {
    render(<Pill tone="neutral" size="compact" data-testid="p">Stalled</Pill>);
    const root = screen.getByTestId("p");
    expect(root).toHaveClass("h-4", "text-[11px]");
    expect(root.className).not.toContain("text-[10px]");
  });
});
