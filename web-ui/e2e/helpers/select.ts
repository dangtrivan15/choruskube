import { expect, test, type Locator } from "@playwright/test";

// A dropped Enter needs the list to re-render inside one keystroke; three in a row is a real fault.
const ENTER_ATTEMPTS = 3;

/** The test annotation clickOption records when an option needed more than one Enter. */
export const ENTER_RETRY_ANNOTATION = "select-enter-retry";

/**
 * Selects an option by focusing it and pressing Enter, never a click: in a long list the popup's
 * scroll arrows overlay the edge options and take the pointer. The pointer is parked off the popup
 * first, or a row scrolling under it takes the highlight and Enter commits that row instead.
 *
 * Base UI commits an item only if it was highlighted in the render its key handler closed over. An
 * open list that re-renders, as the org-wide Epic list does on every other worker's roadmap event,
 * can leave the item unhighlighted when its Enter lands, and that Enter then does nothing. Its
 * keydown highlights the item again, so Enter is pressed until it commits.
 */
export async function clickOption(option: Locator): Promise<void> {
  await option.page().mouse.move(0, 0);
  for (let attempt = 1; ; attempt++) {
    // A retry finds the option still open, so it never needs to wait for one.
    await option.press("Enter", attempt === 1 ? undefined : { timeout: 5_000 });
    // Read without waiting: a committed option is selected, or already gone with its popup.
    const selected = await option.evaluateAll((els) => els.map((el) => el.getAttribute("aria-selected")));
    if (selected.length === 0 || selected.includes("true")) {
      // Rare under churn; on every run it would mean a first Enter that never commits.
      if (attempt > 1) {
        test.info().annotations.push({
          type: ENTER_RETRY_ANNOTATION,
          description: `${option} committed on Enter ${attempt}`,
        });
      }
      break;
    }
    if (attempt === ENTER_ATTEMPTS) {
      throw new Error(`clickOption: ${ENTER_ATTEMPTS} Enter presses left the option unselected`);
    }
  }
  // The popup's focus return to its trigger is async; a fill right after must not race it,
  // so wait for focus to land on the trigger, not merely leave the listbox.
  await expect(option).toBeHidden();
  await expect(option.page().getByRole("listbox")).toHaveCount(0);
  await option.page().waitForFunction(
    () => document.activeElement?.getAttribute("role") === "combobox",
  );
}
