// Verifies that the Analytics page does not introduce horizontal scroll
// on a mobile viewport. The bug being guarded: the Templates and
// Bottlenecks sections live in a `lg:grid-cols-2` grid, and CSS grid items
// default to `min-width: auto`, which let the table's intrinsic width and
// Recharts' reported width inflate the grid track and push <main> sideways.
// Fix is `min-w-0` on each section — see AnalyticsSection.tsx.
//
// Pattern mirrors `pull-request-links.spec.ts`: 375 × 812 viewport,
// scrollWidth ≤ innerWidth + 1 px tolerance for sub-pixel rounding.
//
// The usage tests: core serves no usage endpoint, so its real 404 must show nothing;
// a build that serves usage is stood in for by a mocked response.
import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures";
import type { UsageSummaryResponse } from "../../src/lib/types";

test.describe("Analytics page — mobile viewport", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("does not introduce horizontal scroll on the page", async ({ page }) => {
    await page.goto("/analytics");
    await page.waitForLoadState("networkidle");
    await expect(
      page.getByRole("heading", { name: "Analytics" }),
    ).toBeVisible();

    // Assert no page-level horizontal overflow caused by the Bottlenecks/Templates sections.
    const overflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.innerWidth + 1);
  });

  test("the period options and the run numbers fit the phone", async ({ analyticsPage, page }) => {
    await analyticsPage.goto();
    await page.waitForLoadState("networkidle");

    await expect(analyticsPage.periodTrack).toBeVisible();
    expect(await analyticsPage.periodTrack.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

    await expect(analyticsPage.overview).toBeVisible();
    await expect(analyticsPage.overview.getByTestId("analytics-stat-runs").locator("dd")).toHaveText(/^\d+$/);

    const rights = await page
      .locator('[data-testid^="analytics-stat-"]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().right));
    expect(rights.length).toBeGreaterThanOrEqual(6);
    for (const right of rights) expect(right).toBeLessThanOrEqual(375.5);

    // <main> scrolls on its own, so the document alone cannot see a section pushing past it.
    const overflow = await page.evaluate(() => {
      const main = document.querySelector("main")!;
      return {
        document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        main: main.scrollWidth - main.clientWidth,
      };
    });
    expect(overflow.document).toBeLessThanOrEqual(1);
    expect(overflow.main).toBeLessThanOrEqual(1);
  });
});

const USAGE_URL = /\/organizations\/[^/]+\/usage/;

function usageAt(monthlyRuns: number, monthlyExecutions: number): UsageSummaryResponse {
  return {
    organizationId: "system",
    concurrentRuns: { current: 1, limit: 10 },
    repos: { current: 1, limit: 10 },
    monthlyRuns: { current: monthlyRuns, limit: 100, periodStart: "2026-01-01" },
    monthlyNodeExecutions: { current: monthlyExecutions, limit: 100, periodStart: "2026-01-01" },
  };
}

async function serveUsage(page: Page, body: UsageSummaryResponse): Promise<void> {
  await page.route(USAGE_URL, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }),
  );
}

test.describe("Analytics page — usage", () => {
  test("a build that serves no usage shows no usage section and no usage error", async ({
    analyticsPage,
    page,
  }) => {
    const usage = page.waitForResponse((r) => USAGE_URL.test(r.url()));
    await analyticsPage.goto();

    expect((await usage).status()).toBe(404);
    await expect(analyticsPage.usageSection).toHaveCount(0);
    await expect(page.getByText("Failed to load usage data.")).toHaveCount(0);
  });

  test("a quota near its limit is named above the run numbers, and usage comes last", async ({
    analyticsPage,
    page,
  }) => {
    await serveUsage(page, usageAt(85, 95));
    await analyticsPage.goto();

    await expect(analyticsPage.usageAttention).toContainText("Monthly Runs at 85%");
    await expect(analyticsPage.usageAttention).toContainText("Monthly Executions at 95%");
    await expect(analyticsPage.overview).toBeVisible();
    await expect(analyticsPage.usageSection).toBeVisible();

    const attention = (await analyticsPage.usageAttention.boundingBox())!;
    const overview = (await analyticsPage.overview.boundingBox())!;
    expect(attention.y + attention.height).toBeLessThan(overview.y);

    const usage = (await analyticsPage.usageSection.boundingBox())!;
    const nodes = (await analyticsPage.section("analytics-nodes").boundingBox())!;
    expect(usage.y).toBeGreaterThan(nodes.y);
  });

  test("usage under its limits raises nothing at the top", async ({ analyticsPage, page }) => {
    await serveUsage(page, usageAt(10, 10));
    await analyticsPage.goto();

    // The meter renders from the same response the callout reads, so the callout has had its chance.
    await expect(analyticsPage.usageSection.getByTestId("quota-monthly-runs")).toBeVisible();
    await expect(analyticsPage.usageAttention).toHaveCount(0);
    await expect(analyticsPage.usageSection).toBeVisible();
  });
});
