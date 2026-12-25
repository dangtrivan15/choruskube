import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ListRow } from "../ListRow";

describe("ListRow", () => {
  it("is a div row by default", () => {
    render(<ListRow data-testid="row">x</ListRow>);
    const row = screen.getByTestId("row");
    expect(row.tagName).toBe("DIV");
    expect(row).toHaveAttribute("data-slot", "list-row");
  });

  it("can render as the anchor itself, with the same classes", () => {
    render(
      <>
        <ListRow data-testid="div">x</ListRow>
        <ListRow data-testid="a" render={<a href="/x" />}>
          y
        </ListRow>
      </>,
    );
    const a = screen.getByTestId("a");
    expect(a.tagName).toBe("A");
    expect(a.className).toBe(screen.getByTestId("div").className);
  });

  it("has a hover wash and no divider, resting tone or lift", () => {
    render(<ListRow data-testid="row">x</ListRow>);
    const cls = screen.getByTestId("row").className;
    expect(cls).toContain("hover:bg-wash");
    expect(cls).toContain("rounded-lg");
    expect(cls).not.toMatch(/border-b|pressable|hover-lift/);
  });

  it("the wash switches instantly, so a keyboard scroll under a resting pointer never animates", () => {
    render(<ListRow data-testid="row">x</ListRow>);
    expect(screen.getByTestId("row").className).not.toMatch(/\btransition/);
  });
});
