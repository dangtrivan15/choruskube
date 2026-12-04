import { expect, type Locator } from "@playwright/test";

/**
 * Selects an option by focusing it and pressing Enter, never a click: in a long list the popup's
 * scroll arrows overlay the edge options and take the pointer. The pointer is parked off the popup
 * first, or a row scrolling under it takes the highlight and Enter commits that row instead.
 */
export async function clickOption(option: Locator): Promise<void> {
  await option.page().mouse.move(0, 0);
  await option.press("Enter");
  // The popup's focus return to its trigger is async; a fill right after must not race it,
  // so wait for focus to land on the trigger, not merely leave the listbox.
  await expect(option).toBeHidden();
  await expect(option.page().getByRole("listbox")).toHaveCount(0);
  await option.page().waitForFunction(
    () => document.activeElement?.getAttribute("role") === "combobox",
  );
}
