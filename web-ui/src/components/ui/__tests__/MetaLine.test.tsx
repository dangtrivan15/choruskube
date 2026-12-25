import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MetaLine } from "../MetaLine";

function Counter() {
  const [n, setN] = useState(0);
  return <button onClick={() => setN(n + 1)}>count {n}</button>;
}

describe("MetaLine", () => {
  it("a fact keeps its state when an earlier fact appears", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <MetaLine>
        {false}
        <Counter />
      </MetaLine>,
    );
    await user.click(screen.getByRole("button"));

    rerender(
      <MetaLine>
        <span>Held</span>
        <Counter />
      </MetaLine>,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button")).toHaveTextContent("count 1");
  });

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
    expect(list).toHaveClass(
      "text-xs",
      "text-muted-foreground",
      "flex-wrap",
      "min-w-0",
    );
    expect(list.className).not.toMatch(/\bborder\b/);
  });

  it("passes data-testid and aria-label", () => {
    render(
      <MetaLine data-testid="meta" aria-label="Run facts">
        <span>One</span>
      </MetaLine>,
    );
    expect(screen.getByTestId("meta")).toHaveAttribute(
      "aria-label",
      "Run facts",
    );
  });

  it("a dot sits outside its fact, so a wrapped line can start without one", () => {
    const { container } = render(
      <MetaLine>
        <span>One</span>
        <span>Two</span>
      </MetaLine>,
    );
    const dot = container.querySelector('[data-slot="meta-line-dot"]');
    expect(dot).toHaveClass("absolute", "right-full", "pointer-events-none");
    const items = screen.getAllByRole("listitem");
    expect(items[1]).toHaveClass("relative");
    expect(items[1].className).not.toMatch(/\bgap-2\b/);
    expect(items[0].querySelector('[data-slot="meta-line-dot"]')).toBeNull();
  });

  it("the list pads a ring's reach and clips only its left edge", () => {
    render(
      <MetaLine>
        <span>One</span>
      </MetaLine>,
    );
    expect(screen.getByRole("list")).toHaveClass(
      "pl-1",
      "-ml-1",
      "gap-x-5",
      "[clip-path:inset(-100vmax_-100vmax_-100vmax_0)]",
    );
  });
});
