import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RoadmapPanelShortcuts, { type PanelShortcut } from "@/components/roadmap/RoadmapPanelShortcuts";

function items(n: number, extra: Partial<PanelShortcut> = {}): PanelShortcut[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `s${i}`,
    level: "story" as const,
    title: `Story ${i}`,
    onSelect: vi.fn(),
    ...extra,
  }));
}

function renderShortcuts(list: PanelShortcut[], limit?: number) {
  return render(
    <RoadmapPanelShortcuts title="Blocked" items={list} limit={limit} data-testid="shortcuts" itemTestId="shortcut-item" />,
  );
}

describe("RoadmapPanelShortcuts", () => {
  it("makes each item a button that selects it, naming its level and title", async () => {
    const list = [{ id: "s1", level: "story" as const, title: "Dark theme toggle", onSelect: vi.fn() }];
    const { container } = renderShortcuts(list);
    const button = screen.getByTestId("shortcut-item");
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("data-item-id", "s1");
    expect(button.querySelector("svg.lucide-book-open")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: "Blocked" })).toBeInTheDocument();
    await userEvent.setup().click(button);
    expect(list[0].onSelect).toHaveBeenCalledTimes(1);
    expect(container.querySelector("section")).toHaveAttribute("data-testid", "shortcuts");
  });

  it("past the limit lists the first ones and says how many more", () => {
    renderShortcuts(items(12));
    expect(screen.getAllByTestId("shortcut-item")).toHaveLength(10);
    expect(screen.getByTestId("shortcuts-more")).toHaveTextContent("and 2 more");
  });

  it("honours a smaller limit", () => {
    renderShortcuts(items(5), 3);
    expect(screen.getAllByTestId("shortcut-item")).toHaveLength(3);
    expect(screen.getByTestId("shortcuts-more")).toHaveTextContent("and 2 more");
  });

  it("renders nothing when there is nothing to list", () => {
    const { container } = renderShortcuts([]);
    expect(container).toBeEmptyDOMElement();
  });

  it("names where the item sits, with a space between title and context", () => {
    renderShortcuts([
      { id: "s1", level: "story", title: "Dark theme toggle", context: "Dark mode", onSelect: vi.fn() },
    ]);
    expect(screen.getByTestId("shortcut-item").textContent).toBe("Dark theme toggle Dark mode");
  });
});
