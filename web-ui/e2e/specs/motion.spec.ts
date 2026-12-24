// Reduced motion collapses the scale and shift tokens but keeps the transitions, so an overlay must
// still open, close and unmount under both, even when a close interrupts its open. See
// docs/decisions/2026-12-24---01-palette-e-flat-tiers-and-lively-motion.md.
import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures";

const scaleDialog = (page: Page) =>
  page.evaluate(() => Number(getComputedStyle(document.documentElement).getPropertyValue("--scale-dialog")));

// Opens the dialog only; nothing is submitted, so no resource is created.
async function openNewRepoDialog(page: Page) {
  await page.goto("/git-repos");
  await page.getByRole("tab", { name: /^repositories$/i }).click();
  await page.getByRole("button", { name: /^new repo$/i }).click();
  return page.locator('[data-slot="dialog-content"]');
}

test.describe("overlay motion", () => {
  test("reduced motion: tokens collapse and a dialog still opens and closes", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const dialog = await openNewRepoDialog(page);
    expect(await scaleDialog(page)).toBe(1);
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("full motion: the dialog token is the Lively scale and the dialog settles open", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const dialog = await openNewRepoDialog(page);
    expect(await scaleDialog(page)).toBe(0.9);
    await expect(dialog).toBeVisible();
    await expect(dialog).not.toHaveAttribute("data-starting-style");
  });
});

// A select aligned over its trigger opens without motion, so the interrupted exit is driven through a
// menu: the run actions menu, which renders on the phone tier only.
test.describe("menu motion", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a menu toggled twice quickly settles closed with no exit style left behind", async ({
    page,
    runMonitorPage,
    completedRun,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await runMonitorPage.goto(completedRun.id);
    await runMonitorPage.actionsMenuTrigger.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await runMonitorPage.actionsMenuTrigger.click();
    await expect(page.getByRole("menu")).toHaveCount(0, { timeout: 1000 });
    await expect(page.locator("[data-ending-style]")).toHaveCount(0);
  });
});

// The lift moves the card with `translate`, not `transform`; reduced motion zeroes the shift but the
// shadow still fades in. No resource is created.
test.describe("hover lift", () => {
  test("a docs card lifts under full motion and holds still under reduced motion", async ({ page, docsPage }) => {
    const card = docsPage.docListItems.first();
    const translate = () => card.evaluate((el) => getComputedStyle(el).translate);
    const shadowOpacity = () => card.evaluate((el) => getComputedStyle(el, "::after").opacity);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await docsPage.goto();
    await card.hover();
    await expect.poll(translate).toBe("0px -2px");
    await expect.poll(shadowOpacity).toBe("1");

    await page.mouse.move(0, 0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await card.hover();
    await expect.poll(translate).toMatch(/^(none|0px( 0px)?)$/);
    await expect.poll(shadowOpacity).toBe("1");
  });
});
