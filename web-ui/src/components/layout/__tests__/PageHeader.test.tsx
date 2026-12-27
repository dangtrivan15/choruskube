import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import PageHeader from "../PageHeader";

describe("PageHeader", () => {
  it("renders title text in an h1 element", () => {
    render(<PageHeader title="My Page" />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("My Page");
  });

  it("forwards data-testid to the h1", () => {
    render(<PageHeader title="Test" data-testid="custom-heading" />);
    const heading = screen.getByTestId("custom-heading");
    expect(heading.tagName).toBe("H1");
  });

  it("renders children in the actions container", () => {
    render(
      <PageHeader title="Page">
        <button>Action</button>
      </PageHeader>
    );
    expect(screen.getByRole("button", { name: "Action" })).toBeInTheDocument();
  });

  it("does not render empty wrapper div when no children", () => {
    const { container } = render(<PageHeader title="Solo" />);
    // The outer div should only contain the h1, no second child div
    const outerDiv = container.firstElementChild!;
    expect(outerDiv.children).toHaveLength(1);
  });

  it("the title is the page title type and wraps", () => {
    render(<PageHeader title="T" data-testid="t" />);
    const h1 = screen.getByTestId("t");
    expect(h1).toHaveClass("text-[19px]", "font-[650]", "tracking-[-0.01em]", "break-words");
  });

  it("with no actions the title can shrink below its longest word", () => {
    render(<PageHeader title="T" data-testid="t" />);
    expect(screen.getByTestId("t")).toHaveClass("min-w-0");
  });

  it("beside actions a title keeps its longest word, so a short one never splits", () => {
    render(
      <PageHeader title="T" data-testid="t">
        <button>Action</button>
      </PageHeader>,
    );
    const h1 = screen.getByTestId("t");
    expect(h1).not.toHaveClass("min-w-0");
    expect(h1).not.toHaveClass("wrap-anywhere");
  });

  it("a yielding title shrinks beside the actions and breaks only a word that cannot fit, and the actions keep one row", () => {
    const { container } = render(
      <PageHeader title="T" data-testid="t" titleYields>
        <button>Action</button>
      </PageHeader>,
    );
    expect(screen.getByTestId("t")).toHaveClass("min-w-0", "wrap-anywhere");
    const row = container.querySelector('[data-slot="page-header-row"]')!;
    expect(row.children[1]).toHaveClass("md:shrink-0");
  });

  it("an actions slot whose children render nothing takes no room", () => {
    function Nothing() {
      return null;
    }
    const { container } = render(
      <PageHeader title="T">
        <Nothing />
      </PageHeader>,
    );
    const row = container.querySelector('[data-slot="page-header-row"]')!;
    expect(row.children[1]).toHaveClass("empty:hidden");
  });

  it("actions top-align beside the title", () => {
    const { container } = render(
      <PageHeader title="T">
        <button>Go</button>
      </PageHeader>,
    );
    const row = container.firstElementChild!;
    expect(row).toHaveClass("md:items-start");
    expect(row).not.toHaveClass("md:items-center");
  });

  it("breadcrumb renders above the title row and meta below it", () => {
    const { container } = render(
      <PageHeader title="T" breadcrumb={<a href="/x">Back</a>} meta={<span>Fact</span>} />,
    );
    const crumb = container.querySelector('[data-slot="page-header-breadcrumb"]')!;
    const row = container.querySelector('[data-slot="page-header-row"]')!;
    const meta = container.querySelector('[data-slot="page-header-meta"]')!;
    expect(container.firstElementChild).toHaveAttribute("data-slot", "page-header");
    expect(crumb).toHaveTextContent("Back");
    expect(meta).toHaveTextContent("Fact");
    expect(crumb.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(row.compareDocumentPosition(meta) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("without breadcrumb or meta the root is the title row", () => {
    const { container } = render(<PageHeader title="T" />);
    expect(container.firstElementChild).toHaveAttribute("data-slot", "page-header-row");
    expect(container.querySelector('[data-slot="page-header"]')).toBeNull();
  });

  it("a toolbar renders on its own row under the title", () => {
    const { container } = render(<PageHeader title="T" toolbar={<button>Filter</button>} />);
    const root = container.firstElementChild!;
    const row = container.querySelector('[data-slot="page-header-row"]')!;
    const toolbar = container.querySelector('[data-slot="page-header-toolbar"]')!;
    expect(root).toHaveAttribute("data-slot", "page-header");
    expect(toolbar).toHaveTextContent("Filter");
    expect(row.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("enterIndex rises the header from its root", () => {
    const { container, rerender } = render(<PageHeader title="T" enterIndex={0} />);
    const row = container.firstElementChild as HTMLElement;
    expect(row).toHaveClass("motion-enter");
    expect(row.style.getPropertyValue("--enter-i")).toBe("0");
    rerender(<PageHeader title="T" enterIndex={2} toolbar={<span>x</span>} />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper).toHaveAttribute("data-slot", "page-header");
    expect(wrapper).toHaveClass("motion-enter");
    expect(wrapper.style.getPropertyValue("--enter-i")).toBe("2");
    expect(container.querySelector('[data-slot="page-header-row"]')).not.toHaveClass("motion-enter");
  });

  it("without enterIndex the header does not rise", () => {
    const { container } = render(<PageHeader title="T" toolbar={<span>x</span>} />);
    expect(container.firstElementChild).not.toHaveClass("motion-enter");
    expect(container.querySelector(".motion-enter")).toBeNull();
  });

  it("a description is a muted sentence under the title", () => {
    const { container } = render(<PageHeader title="T" description="It may have been deleted." />);
    const p = container.querySelector('[data-slot="page-header-description"]')!;
    expect(p.tagName).toBe("P");
    expect(p).toHaveTextContent("It may have been deleted.");
    expect(p).toHaveClass("text-sm", "text-muted-foreground");
    expect(screen.getByRole("heading", { level: 1 }).compareDocumentPosition(p)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("a title with only a description takes the full header block", () => {
    const { container } = render(<PageHeader title="T" description="d" />);
    expect(container.querySelector('[data-slot="page-header"]')).not.toBeNull();
  });

  it("the page enter rise sits on the block of a title with only a description", () => {
    const { container } = render(<PageHeader title="T" description="d" enterIndex={0} />);
    const block = container.querySelector('[data-slot="page-header"]') as HTMLElement;
    expect(block).toHaveClass("motion-enter");
    expect(block.getAttribute("style")).toBeTruthy();
    expect(container.querySelector('[data-slot="page-header-row"]')).not.toHaveClass("motion-enter");
  });
});
