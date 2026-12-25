import { describe, it, expect, beforeEach } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import NotFoundPage from "@/pages/NotFoundPage";

function renderAt(path: string) {
  return renderWithProviders(<NotFoundPage />, { initialEntries: [path] });
}

describe("NotFoundPage", () => {
  beforeEach(() => {
    fireEvent.pointerDown(document);
  });

  it("titles the page Page not found, as its only heading", () => {
    renderAt("/nowhere?x=1");
    expect(screen.getAllByRole("heading")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Page not found");
    expect(screen.getByTestId("not-found-heading")).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("names the path it could not find, as one sentence", () => {
    renderAt("/nowhere?x=1");
    expect(screen.getByTestId("not-found-path").textContent).toBe("There is no page at /nowhere.");
  });

  it("offers the way back to Runs", () => {
    renderAt("/nowhere");
    expect(screen.getByRole("link", { name: "Go to Runs" })).toHaveAttribute("href", "/runs");
    expect(screen.getByTestId("not-found-runs-link")).toBeInTheDocument();
  });

  it("only one element reads not found (guard for the strict end-to-end lookup)", () => {
    renderAt("/nowhere");
    expect(screen.getAllByText(/not found/i)).toHaveLength(1);
  });

  it("rises after its header", () => {
    renderAt("/nowhere");
    const link = screen.getByTestId("not-found-runs-link");
    const p = link.closest("p")!;
    expect(p).toHaveClass("motion-enter");
    expect(p.style.getPropertyValue("--enter-i")).toBe("1");
    expect(document.querySelector("[data-slot=page-shell]")).toHaveAttribute("data-page-enter", "rise");
  });
});
