import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";

function Harness() {
  const [on, setOn] = useState(false);
  return (
    <>
      <Checkbox id="c" checked={on} onChange={(e) => setOn(e.target.checked)} />
      <label htmlFor="c">Agree</label>
    </>
  );
}

describe("Checkbox", () => {
  it("toggles through its label", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Agree"));
    expect(screen.getByLabelText("Agree")).toBeChecked();
    await user.click(screen.getByText("Agree"));
    expect(screen.getByLabelText("Agree")).not.toBeChecked();
  });

  it("keeps role=switch", () => {
    render(<Checkbox id="s" role="switch" aria-label="Flag" defaultChecked />);
    expect(screen.getByRole("switch", { name: "Flag" })).toBeChecked();
  });

  it("puts className on the wrapper, hides the glyph, and has no transition", () => {
    const { container } = render(<Checkbox className="mr-1" aria-label="x" />);
    const wrap = container.querySelector('[data-slot="checkbox"]');
    expect(wrap).toHaveClass("mr-1");
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("input")?.className).not.toMatch(/transition|focus-visible:/);
  });
});
