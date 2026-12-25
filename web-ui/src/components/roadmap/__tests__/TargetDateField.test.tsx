import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import TargetDateField from "../TargetDateField";

const onChange = vi.fn();

describe("TargetDateField", () => {
  beforeEach(() => {
    onChange.mockReset();
  });

  it("read-only shows the date as plain text, not an outlined chip", () => {
    render(<TargetDateField value="2026-08-13" readOnly testId="d" />);

    const value = screen.getByTestId("d");
    expect(value).toHaveTextContent("Aug 13, 2026");
    const tokens = value.className.split(/\s+/);
    expect(tokens).not.toContain("border");
    expect(tokens).not.toContain("rounded-full");
    expect(tokens).not.toContain("text-muted-foreground");
    expect(value.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("read-only with no date says so, muted", () => {
    render(<TargetDateField value={null} readOnly testId="d" />);

    const value = screen.getByTestId("d");
    expect(value).toHaveTextContent("No target date");
    expect(value).toHaveClass("text-muted-foreground");
  });

  it("editable is a date input that reports null when cleared", () => {
    render(<TargetDateField value="2026-08-13" onChange={onChange} testId="d" id="target" />);

    const input = screen.getByTestId("d");
    expect(input.tagName).toBe("INPUT");
    expect(input).toHaveAttribute("type", "date");
    expect(input).toHaveAttribute("id", "target");
    expect(input).toHaveValue("2026-08-13");
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
