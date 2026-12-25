import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import PageShell from "../PageShell";

describe("PageShell", () => {
  it("renders children", () => {
    render(
      <PageShell>
        <p>Hello world</p>
      </PageShell>,
    );
    expect(screen.getByText("Hello world")).toBeInTheDocument();
  });

  it('applies space-y-4 by default (normal spacing)', () => {
    const { container } = render(
      <PageShell>
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveClass("space-y-4");
  });

  it('applies space-y-4 for spacing="normal"', () => {
    const { container } = render(
      <PageShell spacing="normal">
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveClass("space-y-4");
  });

  it('applies space-y-6 for spacing="relaxed"', () => {
    const { container } = render(
      <PageShell spacing="relaxed">
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveClass("space-y-6");
  });

  it("pads the page inside the sheet", () => {
    const { container } = render(
      <PageShell>
        <p>Content</p>
      </PageShell>,
    );
    const root = container.firstChild as HTMLElement;
    expect(root).toHaveClass("p-4", "md:p-6", "min-w-0");
    expect(root).toHaveAttribute("data-slot", "page-shell");
  });

  it("fill is a full-height flex column with no vertical spacing", () => {
    const { container } = render(
      <PageShell fill>
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveClass("flex", "h-full", "flex-col");
    expect(container.firstChild).not.toHaveClass("space-y-4");
  });

  it('width="narrow" caps the measure', () => {
    const { container } = render(
      <PageShell width="narrow">
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveClass("max-w-3xl");
  });

  it("forwards data-page-enter to its root", () => {
    const { container } = render(
      <PageShell data-page-enter="done">
        <p>Content</p>
      </PageShell>,
    );
    expect(container.firstChild).toHaveAttribute("data-page-enter", "done");
  });
});
