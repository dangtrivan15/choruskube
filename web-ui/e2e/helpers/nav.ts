import { expect, type Locator, type Page } from "@playwright/test";

const WIDE_MIN_WIDTH = 768;

function isWide(page: Page): boolean {
  return page.viewportSize()!.width >= WIDE_MIN_WIDTH;
}

/** The base gutter under the sheet: it hovers nothing. */
async function moveToNeutralSpot(page: Page): Promise<void> {
  const { width, height } = page.viewportSize()!;
  await page.mouse.move(width / 2, height - 3);
}

/**
 * Opens the navigation menu and returns it: hovers ☰ on a wide viewport (from a neutral pointer, so
 * the hover always enters), clicks it on a phone (the drawer). A click on an item closes the menu by
 * route change; otherwise end each use with `closeNavMenu`, so no spec clicks content under an open
 * overlay.
 */
export async function openNavMenu(page: Page): Promise<Locator> {
  if (isWide(page)) {
    await moveToNeutralSpot(page);
    await page.getByTestId("frame-menu-button").hover();
    const nav = page.getByTestId("app-nav");
    await expect(nav).toBeVisible();
    return nav;
  }
  await page.getByTestId("mobile-menu-button").click();
  const nav = page.getByRole("dialog", { name: "Navigation" }).getByTestId("app-nav");
  await expect(nav).toBeVisible();
  return nav;
}

/** Escape closes the hover menu; a phone's drawer closes the same way. The pointer then leaves ☰. */
export async function closeNavMenu(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  if (isWide(page)) {
    await moveToNeutralSpot(page);
  }
  await expect(page.getByTestId("app-nav")).toBeHidden();
}
