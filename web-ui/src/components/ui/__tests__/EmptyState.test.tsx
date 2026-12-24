import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import EmptyState from "../EmptyState";

describe("EmptyState", () => {
  it("renders title text", () => {
    render(<EmptyState title="Nothing here" />);
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("renders icon when provided", () => {
    render(
      <EmptyState
        title="Empty"
        icon={<svg data-testid="test-icon" />}
      />
    );
    expect(screen.getByTestId("test-icon")).toBeInTheDocument();
  });

  it("renders description when provided", () => {
    render(
      <EmptyState title="Empty" description="Try adding something." />
    );
    expect(screen.getByText("Try adding something.")).toBeInTheDocument();
  });

  it("renders action slot when provided", () => {
    render(
      <EmptyState title="Empty" action={<button>Add Item</button>} />
    );
    expect(screen.getByRole("button", { name: "Add Item" })).toBeInTheDocument();
  });

  it("does not render icon wrapper when icon is not provided", () => {
    const { container } = render(<EmptyState title="Bare" />);
    const outerDiv = container.firstElementChild!;
    // Should only have the title paragraph, no icon or description wrappers
    expect(outerDiv.children).toHaveLength(1);
  });

  it("does not render description when not provided", () => {
    render(<EmptyState title="Title Only" />);
    expect(screen.queryByText(/./)).toHaveTextContent("Title Only");
  });

  it("does not render action wrapper when not provided", () => {
    const { container } = render(<EmptyState title="No Action" description="Some desc" />);
    const outerDiv = container.firstElementChild!;
    // Should have title + description = 2 children
    expect(outerDiv.children).toHaveLength(2);
  });

  it("block variant is the default and keeps flex centring", () => {
    const { container } = render(<EmptyState title="T" />);
    const root = container.firstElementChild!;
    for (const c of ["flex", "flex-col", "items-center", "justify-center", "rounded-lg", "bg-well", "px-6", "py-8", "text-center"]) {
      expect(root).toHaveClass(c);
    }
  });

  it("compact variant", () => {
    const { container } = render(<EmptyState variant="compact" title="T" description="D" />);
    const root = container.firstElementChild!;
    for (const c of ["rounded-md", "bg-well", "p-4", "text-center", "text-xs", "text-muted-foreground"]) {
      expect(root).toHaveClass(c);
    }
    expect(screen.getByText("D")).toHaveClass("mt-1");
  });

  it("inline variant is a paragraph carrying the test id", () => {
    render(<EmptyState variant="inline" title="T" description="D" data-testid="x" />);
    const root = screen.getByTestId("x");
    expect(root.tagName).toBe("P");
    expect(root).toHaveClass("text-sm", "text-muted-foreground");
    expect(screen.getByText("D").tagName).toBe("SPAN");
  });

  it("passes data-testid through on block and compact", () => {
    render(<EmptyState title="T" data-testid="a" />);
    render(<EmptyState variant="compact" title="T" data-testid="b" />);
    expect(screen.getByTestId("a")).toBeInTheDocument();
    expect(screen.getByTestId("b")).toBeInTheDocument();
  });

  it("merges className onto the root of every variant", () => {
    for (const variant of ["block", "compact", "inline"] as const) {
      const { container, unmount } = render(<EmptyState variant={variant} title="T" className="extra" />);
      expect(container.firstElementChild).toHaveClass("extra");
      unmount();
    }
  });

  it("renders a ReactNode title", () => {
    render(<EmptyState title={<b data-testid="rich">Rich</b>} />);
    expect(screen.getByTestId("rich")).toBeInTheDocument();
  });
});
