import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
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
});
