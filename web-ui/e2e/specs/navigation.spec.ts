import { test, expect } from "../fixtures";
import { openNavMenu, closeNavMenu } from "../helpers/nav";

test.describe("Navigation", () => {
  test("default route redirects to /runs", async ({ page }) => {
    await page.goto("/");
    await page.waitForURL("**/runs");
    expect(page.url()).toContain("/runs");
  });

  test("navigation menu links navigate to correct pages", async ({ navigationPage }) => {
    await navigationPage.goto("/runs");

    // Navigate to Approvals
    await navigationPage.navigateToApprovals();
    await expect(navigationPage.page).toHaveURL(/\/approvals/);

    // Navigate to Roadmap
    await navigationPage.navigateToRoadmap();
    await expect(navigationPage.page).toHaveURL(/\/roadmap/);

    // Navigate to Analytics
    await navigationPage.navigateToAnalytics();
    await expect(navigationPage.page).toHaveURL(/\/analytics/);

    // Navigate back to Runs
    await navigationPage.navigateToRuns();
    await expect(navigationPage.page).toHaveURL(/\/runs/);
  });

  test("active nav link is highlighted", async ({ navigationPage }) => {
    await navigationPage.goto("/runs");
    await navigationPage.expectActiveLink("runs");
  });

  test("unknown route shows 404 page", async ({ page }) => {
    await page.goto("/nonexistent-page");
    await expect(page.getByText(/not found/i)).toBeVisible();
  });

  test("an unknown route names the path it could not find and links back to Runs", async ({ page }) => {
    await page.goto("/nonexistent-page");
    await expect(page.getByTestId("not-found-path")).toContainText("/nonexistent-page");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Page not found");

    const runsLink = page.getByTestId("not-found-runs-link");
    await expect(runsLink).toHaveText("Go to Runs");
    await runsLink.click();
    await expect(page).toHaveURL(/\/runs$/);
  });

  test("the navigation menu lists Runs and Approvals", async ({ navigationPage }) => {
    await navigationPage.goto("/runs");

    await openNavMenu(navigationPage.page);
    await expect(navigationPage.runsLink).toBeVisible();
    await expect(navigationPage.approvalsLink).toBeVisible();
    await closeNavMenu(navigationPage.page);
  });
});
