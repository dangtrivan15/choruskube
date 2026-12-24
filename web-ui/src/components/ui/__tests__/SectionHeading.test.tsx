import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Label } from "../label";
import { SectionHeading, sectionHeadingVariants } from "../SectionHeading";

describe("SectionHeading", () => {
  it("renders the caller's level with the section-label recipe", () => {
    render(<SectionHeading as="h4">Logs</SectionHeading>);
    const h = screen.getByRole("heading", { level: 4, name: "Logs" });
    expect(h).toHaveAttribute("data-slot", "section-heading");
    for (const c of ["text-[11px]", "font-semibold", "uppercase", "tracking-[0.04em]", "text-muted-foreground", "leading-4"])
      expect(h.className).toContain(c);
  });

  it("title variant is text-base font-semibold and keeps the ink", () => {
    render(
      <SectionHeading as="h3" variant="title">
        Stories
      </SectionHeading>,
    );
    const cls = screen.getByRole("heading", { level: 3 }).className;
    expect(cls).toContain("text-base");
    expect(cls).toContain("font-semibold");
    expect(cls).not.toContain("uppercase");
  });

  it("actions sit in a row that wraps", () => {
    render(
      <SectionHeading as="h3" variant="title" actions={<button>New</button>}>
        Stories
      </SectionHeading>,
    );
    expect(screen.getByRole("heading", { name: "Stories" }).parentElement).toHaveAttribute(
      "data-slot",
      "section-heading-row",
    );
    expect(screen.getByRole("button", { name: "New" }).parentElement!.className).toContain("flex-wrap");
  });

  it("a collapsible heading wraps one toggle that reports its state", async () => {
    const onChange = vi.fn();
    render(
      <SectionHeading as="h4" expanded onExpandedChange={onChange}>
        Artifacts
      </SectionHeading>,
    );
    const button = screen.getByRole("button", { name: "Artifacts" });
    expect(screen.getByRole("heading", { level: 4 })).toContainElement(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(button);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("Enter and Space toggle it, and nothing animates", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SectionHeading as="h4" expanded={false} onExpandedChange={onChange}>
        Logs
      </SectionHeading>,
    );
    await user.tab();
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onChange.mock.calls).toEqual([[true], [true]]);
    expect(screen.getByRole("button").className).not.toMatch(/transition|pressable|animate/);
  });

  it("the toggle inherits the heading's uppercase", () => {
    render(
      <SectionHeading as="h4" expanded onExpandedChange={() => {}}>
        Logs
      </SectionHeading>,
    );
    expect(screen.getByRole("button").className).toContain("[text-transform:inherit]");
  });

  it("Label's eyebrow is the section label", () => {
    render(<Label variant="eyebrow">X</Label>);
    for (const c of sectionHeadingVariants().split(" ")) expect(screen.getByText("X").className).toContain(c);
  });
});
