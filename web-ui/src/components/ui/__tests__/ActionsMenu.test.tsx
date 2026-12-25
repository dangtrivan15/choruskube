import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Pencil, Trash2 } from "lucide-react";
import { ActionsMenu, type ActionsMenuItem } from "../ActionsMenu";

const onEdit = vi.fn();
const onDelete = vi.fn();

function items(): ActionsMenuItem[] {
  return [
    { label: "Edit…", icon: Pencil, onSelect: onEdit, "data-testid": "epic-edit-button" },
    { label: "Delete…", icon: Trash2, onSelect: onDelete, "data-testid": "epic-delete-button", destructive: true },
  ];
}

describe("ActionsMenu", () => {
  beforeEach(() => {
    onEdit.mockReset();
    onDelete.mockReset();
  });

  it("renders nothing when no action applies", () => {
    const { container } = render(
      <ActionsMenu aria-label="Epic actions" data-testid="epic-actions-menu-trigger" items={[]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("the trigger is named, and each action is a menu item", async () => {
    const user = userEvent.setup();
    render(<ActionsMenu aria-label="Epic actions" data-testid="epic-actions-menu-trigger" items={items()} />);

    const trigger = screen.getByRole("button", { name: "Epic actions" });
    expect(trigger).toHaveAttribute("data-testid", "epic-actions-menu-trigger");
    await user.click(trigger);

    const menuItems = await screen.findAllByRole("menuitem");
    expect(menuItems.map((item) => item.textContent)).toEqual(["Edit…", "Delete…"]);
    expect(menuItems.map((item) => item.getAttribute("data-testid"))).toEqual([
      "epic-edit-button",
      "epic-delete-button",
    ]);
    expect(screen.getByTestId("epic-delete-button")).toHaveAttribute("data-variant", "destructive");
    expect(screen.getByTestId("epic-edit-button")).toHaveAttribute("data-variant", "default");
  });

  it("choosing an action runs it and closes the menu", async () => {
    const user = userEvent.setup();
    render(<ActionsMenu aria-label="Epic actions" data-testid="epic-actions-menu-trigger" items={items()} />);

    await user.click(screen.getByRole("button", { name: "Epic actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Edit…" }));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("the popup sizes to its longest item, not to the trigger", async () => {
    const user = userEvent.setup();
    render(<ActionsMenu aria-label="Epic actions" data-testid="epic-actions-menu-trigger" items={items()} />);

    await user.click(screen.getByRole("button", { name: "Epic actions" }));

    const menu = await screen.findByRole("menu");
    expect(menu).toHaveClass("w-max", "min-w-40");
    expect(menu).not.toHaveClass("w-(--anchor-width)");
    expect(menu).not.toHaveClass("min-w-32");
  });

  it("the trigger meets the touch size on a phone", () => {
    render(<ActionsMenu aria-label="Epic actions" data-testid="epic-actions-menu-trigger" items={items()} />);
    expect(screen.getByTestId("epic-actions-menu-trigger").className).toContain("max-md:size-11");
  });
});
