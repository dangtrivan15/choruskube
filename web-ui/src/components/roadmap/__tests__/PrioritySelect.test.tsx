import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PrioritySelect from "../PrioritySelect";

describe("PrioritySelect", () => {
  it.each([
    ["low", "Low"],
    ["medium", "Medium"],
    ["high", "High"],
  ] as const)("names %s by its label on the trigger, not its key", (value, label) => {
    render(<PrioritySelect value={value} onChange={() => {}} testId="p" />);
    expect(screen.getByTestId("p").querySelector('[data-slot="select-value"]')!.textContent).toBe(label);
  });

  it("the badge display shows the value as its pill, carrying the badge test id", () => {
    render(<PrioritySelect value="high" onChange={() => {}} testId="p" display="badge" badgeTestId="b" />);

    const trigger = screen.getByTestId("p");
    const badge = screen.getByTestId("b");
    expect(trigger).toContainElement(badge);
    expect(badge).toHaveTextContent("High");
  });

  it("the label display keeps the word", () => {
    render(<PrioritySelect value="high" onChange={() => {}} testId="p" badgeTestId="b" />);

    expect(screen.queryByTestId("b")).toBeNull();
    expect(screen.queryByTestId("priority-badge-high")).toBeNull();
    expect(screen.getByTestId("p").querySelector('[data-slot="select-value"]')!.textContent).toBe("High");
  });

  it("the popup lists every level once", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<PrioritySelect value="medium" onChange={() => {}} testId="p" />);

    await user.click(screen.getByTestId("p"));

    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["High", "Medium", "Low"]);
    expect(options.map((o) => o.getAttribute("data-testid"))).toEqual([
      "priority-option-high",
      "priority-option-medium",
      "priority-option-low",
    ]);
  });
});
