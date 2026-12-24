import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  SegmentedControl,
  ToggleChip,
  segmentedTrackClass,
  segmentVariants,
  toggleChipVariants,
} from "@/components/ui/SegmentedControl";

const OPTIONS = [
  { value: "all", label: "All" },
  { value: "a", label: "Alpha" },
  { value: "b", label: "Beta" },
] as const;

describe("SegmentedControl", () => {
  it("renders a named group whose options are buttons, pressed only on value", () => {
    render(<SegmentedControl aria-label="Pick" value="a" onValueChange={vi.fn()} options={OPTIONS} />);
    expect(screen.getByRole("group", { name: "Pick" })).toBeInTheDocument();
    expect(screen.getAllByRole("button")).toHaveLength(3);
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Beta" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "false");
  });

  it("calls onValueChange with the clicked inactive option", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(<SegmentedControl aria-label="Pick" value="a" onValueChange={onValueChange} options={OPTIONS} />);
    await user.click(screen.getByRole("button", { name: "Beta" }));
    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("keeps its value when the pressed option is clicked again", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(<SegmentedControl aria-label="Pick" value="a" onValueChange={onValueChange} options={OPTIONS} />);
    await user.click(screen.getByRole("button", { name: "Alpha" }));
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute("aria-pressed", "true");
  });

  it("presses nothing for a value that is not an option, and All still selects", async () => {
    const onValueChange = vi.fn();
    const user = userEvent.setup();
    render(<SegmentedControl aria-label="Pick" value={"gone" as string} onValueChange={onValueChange} options={OPTIONS} />);
    for (const b of screen.getAllByRole("button")) expect(b).toHaveAttribute("aria-pressed", "false");
    await user.click(screen.getByRole("button", { name: "All" }));
    expect(onValueChange).toHaveBeenCalledWith("all");
  });

  it("has no pressed option when value is undefined", () => {
    render(<SegmentedControl aria-label="Pick" value={undefined} onValueChange={vi.fn()} options={OPTIONS} />);
    for (const b of screen.getAllByRole("button")) expect(b).toHaveAttribute("aria-pressed", "false");
  });

  it("draws no ring or outline of its own, and keeps room for the global outline", () => {
    expect(segmentedTrackClass).toContain("p-1");
    expect(segmentedTrackClass).toContain("overflow-x-auto");
    expect(segmentedTrackClass).toContain("max-w-full");
    expect(segmentVariants({ active: true })).toContain("h-6");
    for (const cls of [
      segmentedTrackClass,
      segmentVariants({ active: true }),
      segmentVariants({ active: false }),
      toggleChipVariants({ pressed: true }),
      toggleChipVariants({ pressed: false }),
    ]) {
      expect(cls).not.toMatch(/outline-none|focus-visible:/);
    }
  });

  it("swaps state colour instantly: whole-token pressable-toggle, never pressable", () => {
    for (const cls of [
      segmentVariants({ active: true }),
      segmentVariants({ active: false }),
      toggleChipVariants({ pressed: true }),
      toggleChipVariants({ pressed: false }),
    ]) {
      const tokens = cls.split(/\s+/);
      expect(tokens).toContain("pressable-toggle");
      expect(tokens).not.toContain("pressable");
    }
  });
});

describe("ToggleChip", () => {
  it("styles the disabled chip like a disabled Button", () => {
    expect(toggleChipVariants({ pressed: false })).toContain("disabled:opacity-50");
    expect(toggleChipVariants({ pressed: true })).toContain("disabled:cursor-not-allowed");
    expect(toggleChipVariants({ pressed: false })).not.toContain("pointer-events-none");
    for (const pressed of [true, false]) {
      const hovers = toggleChipVariants({ pressed })
        .split(" ")
        .filter((cls) => cls.includes("hover:"));
      expect(hovers.length).toBeGreaterThan(0);
      hovers.forEach((cls) => expect(cls).toMatch(/^not-disabled:hover:/));
    }
  });

  it("mirrors pressed in aria-pressed and reports the flipped state on click", async () => {
    const onPressedChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ToggleChip pressed={false} onPressedChange={onPressedChange}>
        Ready
      </ToggleChip>,
    );
    const btn = screen.getByRole("button", { name: "Ready" });
    expect(btn).toHaveAttribute("aria-pressed", "false");
    await user.click(btn);
    expect(onPressedChange.mock.calls[0][0]).toBe(true);
  });

  it("reports false when clicked while pressed", async () => {
    const onPressedChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ToggleChip pressed onPressedChange={onPressedChange}>
        Ready
      </ToggleChip>,
    );
    expect(screen.getByRole("button")).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button"));
    expect(onPressedChange.mock.calls[0][0]).toBe(false);
  });

  it("blocks the call when disabled", async () => {
    const onPressedChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ToggleChip pressed={false} disabled onPressedChange={onPressedChange}>
        Ready
      </ToggleChip>,
    );
    await user.click(screen.getByRole("button"));
    expect(onPressedChange).not.toHaveBeenCalled();
  });
});
