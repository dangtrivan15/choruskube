import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ListState, InlineLoading, TableErrorRow, listStatus } from "../ListState";

const empty = { title: "Nothing", "data-testid": "empty" };

describe("listStatus", () => {
  it.each([
    [{ isLoading: true, isError: true, data: undefined }, true, "loading"],
    [{ isLoading: false, isError: true, data: undefined }, true, "error"],
    [{ isLoading: false, isError: true, data: [1] }, false, "ready"],
    [{ isLoading: false, isError: false, data: [] }, true, "empty"],
    [{ isLoading: false, isError: false, data: [1] }, false, "ready"],
  ] as const)("%j empty=%s -> %s", (q, isEmpty, want) => {
    expect(listStatus(q, isEmpty)).toBe(want);
  });
});

describe("ListState", () => {
  it("ready renders children only", () => {
    render(<ListState status="ready" empty={empty}><p>rows</p></ListState>);
    expect(screen.getByText("rows")).toBeInTheDocument();
    expect(screen.queryByTestId("empty")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("empty renders the EmptyState", () => {
    render(<ListState status="empty" empty={empty}><p>rows</p></ListState>);
    expect(screen.getByTestId("empty")).toHaveTextContent("Nothing");
    expect(screen.queryByText("rows")).toBeNull();
  });

  it("error renders the default and a custom message", () => {
    const { rerender } = render(<ListState status="error" empty={empty} errorTestId="err" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load.");
    expect(screen.getByTestId("err")).toBeInTheDocument();
    rerender(<ListState status="error" empty={empty} error="Nope" />);
    expect(screen.getByRole("alert")).toHaveTextContent("Nope");
  });

  it("retry shows only with onRetry and calls it", async () => {
    const onRetry = vi.fn();
    const { rerender } = render(<ListState status="error" empty={empty} />);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    rerender(<ListState status="error" empty={empty} onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("loading renders three skeletons by default or a custom node", () => {
    const { container, rerender } = render(<ListState status="loading" empty={empty} />);
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
    rerender(<ListState status="loading" empty={empty} loading={<i data-testid="custom" />} />);
    expect(screen.getByTestId("custom")).toBeInTheDocument();
    expect(container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(0);
  });
});

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("Retry feedback", () => {
  it("reads Retrying… and is disabled while the returned promise is pending", async () => {
    const retry = deferred();
    const onRetry = vi.fn(() => retry.promise);
    render(<ListState status="error" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Retrying…" }));
    expect(onRetry).toHaveBeenCalledOnce();
    retry.resolve();
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("reads Retry again once the returned promise rejects", async () => {
    const retry = deferred();
    render(<ListState status="error" onRetry={() => retry.promise} />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    retry.reject(new Error("still down"));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("stays on Retry when onRetry returns nothing", async () => {
    const onRetry = vi.fn();
    render(<ListState status="error" onRetry={onRetry} />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });

  it("is the same in a table error row", async () => {
    const retry = deferred();
    render(
      <table>
        <tbody>
          <TableErrorRow colSpan={3} message="Failed to load runs." onRetry={() => retry.promise} />
        </tbody>
      </table>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load runs.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByRole("button", { name: "Retrying…" })).toBeDisabled();
    retry.resolve();
    expect(await screen.findByRole("button", { name: "Retry" })).toBeEnabled();
  });
});

describe("TableErrorRow", () => {
  it("aligns its callout left and lets a long message wrap inside the centred, nowrap cell", () => {
    render(
      <table>
        <tbody>
          <TableErrorRow colSpan={3} message="Failed to load runs: a long message" />
        </tbody>
      </table>,
    );
    expect(screen.getByRole("alert").parentElement).toHaveClass("text-left", "whitespace-normal");
  });
});

describe("ListState without an empty state", () => {
  it("renders nothing when empty and no empty prop is given", () => {
    const { container } = render(<ListState status="empty" />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("InlineLoading", () => {
  it("is a status with its label", () => {
    render(<InlineLoading label="Loading logs..." data-testid="il" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading logs...");
    expect(screen.getByTestId("il")).toBeInTheDocument();
  });

  it("merges a className", () => {
    render(<InlineLoading label="Loading logs..." className="justify-center" />);
    expect(screen.getByRole("status")).toHaveClass("flex", "justify-center");
  });
});
