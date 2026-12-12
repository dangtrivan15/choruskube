import { test, expect } from "../fixtures";
import { clickOption, ENTER_RETRY_ANNOTATION } from "../helpers/select";

/**
 * clickOption presses Enter again when an option's first Enter commits nothing, and records that
 * it did, so a regression where a first Enter never commits leaves a trace in every report instead
 * of passing quietly on the retry. A stand-in listbox drops as many Enters as `drops` says.
 */
function listbox(drops: number): string {
  return `
    <button role="combobox" id="trigger">Pick</button>
    <div role="listbox" id="list">
      <div role="option" tabindex="-1" aria-selected="false" data-drops="${drops}">Alpha</div>
    </div>
    <script>
      const option = document.querySelector('[role="option"]');
      option.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        const drops = Number(option.dataset.drops);
        if (drops > 0) {
          option.dataset.drops = String(drops - 1);
          return;
        }
        option.setAttribute("aria-selected", "true");
        document.getElementById("list").remove();
        document.getElementById("trigger").focus();
      });
    </script>`;
}

const retries = () => test.info().annotations.filter((a) => a.type === ENTER_RETRY_ANNOTATION);

test.describe("clickOption", () => {
  test("an option its first Enter commits records no retry", async ({ page }) => {
    await page.setContent(listbox(0));
    await clickOption(page.getByRole("option", { name: "Alpha" }));
    expect(retries()).toEqual([]);
  });

  test("an option whose first Enter is dropped is pressed again, and the retry is recorded", async ({ page }) => {
    await page.setContent(listbox(1));
    await clickOption(page.getByRole("option", { name: "Alpha" }));
    expect(retries().map((a) => a.description)).toEqual([expect.stringContaining("committed on Enter 2")]);
  });
});
