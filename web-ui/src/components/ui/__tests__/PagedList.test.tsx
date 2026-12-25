import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PagedList, type PagedListProps } from "../PagedList";

function setup(overrides: Partial<PagedListProps> = {}) {
  const props: PagedListProps = {
    "data-testid": "list",
    status: "ready",
    error: "Failed to load things.",
    onRetry: vi.fn(),
    empty: { title: "Nothing here", "data-testid": "list-empty" },
    page: { number: 0, totalPages: 1 },
    onPageChange: vi.fn(),
    children: <div>row</div>,
    ...overrides,
  };
  render(<PagedList {...props} />);
  return props;
}

describe("PagedList", () => {
  it("rows sit in a scroll region padded for the last row's rise", () => {
    setup();
    const region = screen.getByTestId("list");
    expect(region).toHaveAttribute("data-slot", "paged-list");
    for (const cls of ["mt-4", "flex-1", "overflow-y-auto", "pb-2.5"]) expect(region).toHaveClass(cls);
    expect(region).toHaveTextContent("row");
  });

  it("merges a className onto the region", () => {
    setup({ className: "space-y-4" });
    expect(screen.getByTestId("list")).toHaveClass("space-y-4", "pb-2.5");
  });

  it("loading, error with Retry, and empty come from ListState", async () => {
    const { unmount } = render(
      <PagedList
        data-testid="l"
        status="loading"
        error="x"
        onRetry={vi.fn()}
        empty={{ title: "Nothing here" }}
        loading={<p>custom loading</p>}
        page={undefined}
        onPageChange={vi.fn()}
      >
        r
      </PagedList>,
    );
    expect(screen.getByText("custom loading")).toBeInTheDocument();
    unmount();

    const onRetry = vi.fn();
    const { unmount: u2 } = render(
      <PagedList data-testid="l" status="error" error="Failed to load things." onRetry={onRetry} empty={{ title: "Nothing here" }} page={undefined} onPageChange={vi.fn()}>
        r
      </PagedList>,
    );
    expect(screen.getByText("Failed to load things.")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    u2();

    setup({ status: "empty" });
    expect(screen.getByText("Nothing here")).toBeInTheDocument();
  });

  it("pagination sits under the region only when there is more than one page", () => {
    const { container } = render(
      <PagedList data-testid="one" status="ready" error="x" onRetry={vi.fn()} empty={{ title: "e" }} page={{ number: 0, totalPages: 1 }} onPageChange={vi.fn()}>
        r
      </PagedList>,
    );
    expect(screen.queryByText(/Page 1 of/)).not.toBeInTheDocument();
    expect(container.querySelector(".p-2")).toBeNull();
  });

  it("shows the pager at several pages and reports the chosen page", async () => {
    const props = setup({ page: { number: 0, totalPages: 3 } });
    expect(screen.getByText("Page 1 of 3")).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole("button", { name: "Next page" }));
    expect(props.onPageChange).toHaveBeenCalledWith(1);
  });

  it("a list that shrinks under its page moves back to its last page", () => {
    const props = setup({ page: { number: 2, totalPages: 2 } });
    expect(props.onPageChange).toHaveBeenCalledWith(1);
  });
});
