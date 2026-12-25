import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import { DocsPager } from "@/components/docs/DocsPager";
import type { DocsIndexEntry } from "@/lib/types";

const doc = (slug: string, order: number): DocsIndexEntry => ({ slug, title: `${slug}-title`, order });

describe("DocsPager", () => {
  it("links the docs before and after in the index's order, not the list's", () => {
    renderWithProviders(<DocsPager docs={[doc("a", 3), doc("b", 2), doc("c", 1)]} slug="b" />);
    const prev = screen.getByTestId("docs-pager-prev");
    const next = screen.getByTestId("docs-pager-next");
    expect(prev).toHaveAttribute("href", "/docs/c");
    expect(prev).toHaveTextContent("Previous c-title");
    expect(next).toHaveAttribute("href", "/docs/a");
    expect(screen.getByRole("navigation", { name: "Previous and next documentation" })).toBe(
      screen.getByTestId("docs-pager"),
    );
  });

  it("the first doc has no previous and the last no next", () => {
    const docs = [doc("b", 2), doc("a", 1), doc("c", 3)];
    const first = renderWithProviders(<DocsPager docs={docs} slug="a" />);
    expect(screen.queryByTestId("docs-pager-prev")).not.toBeInTheDocument();
    expect(screen.getByTestId("docs-pager-next")).toHaveAttribute("href", "/docs/b");
    first.unmount();

    renderWithProviders(<DocsPager docs={docs} slug="c" />);
    expect(screen.getByTestId("docs-pager-prev")).toHaveAttribute("href", "/docs/b");
    expect(screen.queryByTestId("docs-pager-next")).not.toBeInTheDocument();
  });

  it("renders nothing for a slug the index does not hold, or a single doc", () => {
    const missing = renderWithProviders(<DocsPager docs={[doc("a", 1), doc("b", 2)]} slug="zzz" />);
    expect(screen.queryByTestId("docs-pager")).not.toBeInTheDocument();
    missing.unmount();

    renderWithProviders(<DocsPager docs={[doc("a", 1)]} slug="a" />);
    expect(screen.queryByTestId("docs-pager")).not.toBeInTheDocument();
  });

  it("each link reads as its direction then its title, as one sentence", () => {
    renderWithProviders(<DocsPager docs={[doc("a", 1), doc("b", 2), doc("c", 3)]} slug="b" />);
    expect(screen.getByTestId("docs-pager-prev").textContent).toBe("Previous a-title");
    expect(screen.getByTestId("docs-pager-next").textContent).toBe("Next c-title");
  });
});
