import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import ArtifactRow from "../ArtifactRow";

describe("ArtifactRow", () => {
  it("is a list-row button with the file's name and size that opens it", async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    renderWithProviders(<ArtifactRow label="plan.md" size={1024} onOpen={onOpen} />);

    const row = screen.getByRole("button");
    expect(row).toHaveAttribute("data-slot", "list-row");
    expect(row.className).not.toContain("hover-lift");
    expect(row).toHaveTextContent("plan.md");
    expect(row).toHaveTextContent("1.0 KB");

    await user.click(row);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("a hovered row's size switches to foreground ink", () => {
    renderWithProviders(<ArtifactRow label="plan.md" size={1024} onOpen={vi.fn()} />);
    const row = screen.getByRole("button");
    expect(row).toHaveClass("group");
    expect(screen.getByText("1.0 KB")).toHaveClass("text-muted-foreground", "group-hover:text-foreground");
  });
});
