import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MetaLine } from "../MetaLine";

describe("MetaLine", () => {
  it("each fact is a list item, and the dots between them are hidden from assistive tech", () => {
    const { container } = render(
      <MetaLine>
        <span>One</span>
        <span>Two</span>
        <span>Three</span>
      </MetaLine>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  });

  it("false, null and undefined facts leave no stray dot", () => {
    const { container } = render(
      <MetaLine>
        {false}
        <span>One</span>
        {null}
        {undefined}
        <span>Two</span>
        {false}
      </MetaLine>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
  });

  it("no fact renders nothing", () => {
    const { container } = render(
      <MetaLine>
        {false}
        {null}
      </MetaLine>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("12px muted ink that wraps", () => {
    render(
      <MetaLine>
        <span>One</span>
      </MetaLine>,
    );
    const list = screen.getByRole("list");
    expect(list).toHaveClass("text-xs", "text-muted-foreground", "flex-wrap", "min-w-0");
    expect(list.className).not.toMatch(/\bborder\b/);
  });

  it("passes data-testid and aria-label", () => {
    render(
      <MetaLine data-testid="meta" aria-label="Run facts">
        <span>One</span>
      </MetaLine>,
    );
    expect(screen.getByTestId("meta")).toHaveAttribute("aria-label", "Run facts");
  });
});
