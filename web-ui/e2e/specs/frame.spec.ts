// The frame: a top bar over one sheet, with a navigation menu that hovers open, pins into a rail on
// wide screens and is a drawer on phones. Every test reads the shared shell only; none creates data.
import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures";
import { moveToNeutralSpot, openNavMenu } from "../helpers/nav";

/** Past the menu's 150ms close delay (mirrors the app's close delay), so a close that was going to happen has happened. */
const PAST_CLOSE_DELAY_MS = 350;

/** These tests assume unpinned, so they store it rather than ride on the app default. */
const storeUnpinned = (page: Page) =>
  // Init scripts re-run on every load, so write only a missing key: a reload keeps a stored pin.
  page.addInitScript(() => {
    try {
      if (localStorage.getItem("nav-pinned") === null) localStorage.setItem("nav-pinned", "false");
    } catch {
      // Blocked storage: the app falls back to its default.
    }
  });

test.describe("The frame", () => {
  test("hovering ☰ opens the menu, travel into it keeps it, and a click navigates and the route change closes it", async ({
    page,
  }) => {
    await storeUnpinned(page);
    await page.goto("/runs");
    const nav = await openNavMenu(page);

    await page.getByTestId("nav-approvals").hover();
    await expect(nav).toBeVisible();

    await page.getByTestId("nav-approvals").click();
    await expect(page).toHaveURL(/\/approvals$/);
    await expect(nav).toBeHidden();
  });

  test("Escape closes the menu at once and hands focus back to ☰", async ({ page }) => {
    await storeUnpinned(page);
    await page.goto("/runs");
    const nav = await openNavMenu(page);

    await page.getByTestId("nav-runs").focus();
    await moveToNeutralSpot(page);
    await page.waitForTimeout(PAST_CLOSE_DELAY_MS);
    await expect(nav).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(nav).toBeHidden();
    await expect(nav).toHaveAttribute("data-instant", "");
    await expect(page.getByTestId("frame-menu-button")).toBeFocused();
  });

  test("a keyboard pin docks the rail without motion, survives a reload, and shifts the sheet", async ({
    page,
  }) => {
    await storeUnpinned(page);
    await page.goto("/runs");
    const toggle = page.getByTestId("frame-menu-button");
    const nav = page.getByTestId("app-nav");

    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(nav).toHaveAttribute("data-variant", "rail");
    await expect(nav).toBeVisible();

    const railBox = (await nav.boundingBox())!;
    const mainBox = (await page.locator("main").boundingBox())!;
    expect(mainBox.x).toBeGreaterThanOrEqual(railBox.x + railBox.width);

    await page.reload();
    await expect(page.getByTestId("app-nav")).toHaveAttribute("data-variant", "rail");

    await toggle.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("app-nav")).toHaveAttribute("data-variant", "overlay");
    await expect(page.getByTestId("app-nav")).toBeHidden();
  });

  test("the page sits on one sheet inset 8px", async ({ page }) => {
    await storeUnpinned(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/runs");

    const main = page.locator("main");
    await expect(main).toBeVisible();
    const box = (await main.boundingBox())!;
    expect(box.x).toBeCloseTo(8, 0);
    expect(1280 - (box.x + box.width)).toBeCloseTo(8, 0);
    expect(720 - (box.y + box.height)).toBeCloseTo(8, 0);
    expect(await main.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe("14px");
  });

  test("reduced motion: the menu still opens and closes without sliding", async ({ page }) => {
    await storeUnpinned(page);
    const nav = page.getByTestId("app-nav");
    const translateOf = () => nav.evaluate((el) => getComputedStyle(el).translate);

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/runs");
    await expect(nav).toBeHidden();
    await expect.poll(translateOf).toMatch(/^-14px( 0px)?$/);

    await page.emulateMedia({ reducedMotion: "reduce" });
    await openNavMenu(page);

    await page.keyboard.press("Escape");
    await expect(nav).toBeHidden();
    await expect.poll(translateOf).toMatch(/^(none|0px( 0px)?)$/);
  });

  const PATHS = [
    "/runs",
    "/approvals",
    "/roadmap",
    "/roadmap/board",
    "/roadmap/board/stories",
    "/roadmap/board/tasks",
    "/roadmap/stories",
    "/roadmap/tasks",
    "/roadmap/milestones",
    "/roadmap/timeline",
    "/analytics",
    "/git-repos",
    "/docs",
    "/autopilot",
    "/nowhere",
  ];
  for (const path of PATHS) {
    test(`${path} has exactly one h1`, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
    });
  }

  test("a run's page has exactly one h1", async ({ page, completedRun }) => {
    await page.goto(`/runs/${completedRun.id}`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });

    test("☰ opens the drawer with the nav and the org, and a stored pin is ignored", async ({
      page,
    }) => {
      await page.addInitScript(() => localStorage.setItem("nav-pinned", "true"));
      await page.goto("/runs");
      await expect(page.getByTestId("mobile-menu-button")).toBeVisible();
      await expect(page.getByTestId("app-nav")).toHaveCount(0);

      const nav = await openNavMenu(page);
      await expect(nav).toBeVisible();
      await expect(page.getByTestId("sidebar-active-org")).toBeVisible();

      await page.getByTestId("nav-approvals").click();
      await expect(page).toHaveURL(/\/approvals$/);
      await expect(page.getByRole("dialog", { name: "Navigation" })).toBeHidden();

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
    });
  });
});
