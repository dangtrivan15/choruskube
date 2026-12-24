import { type Page, type Locator, expect } from "@playwright/test";
import { openNavMenu, closeNavMenu } from "../helpers/nav";

/**
 * Page object for the global layout: the top bar's navigation menu, theme toggle, etc.
 */
export class NavigationPage {
  readonly page: Page;

  // Navigation menu links: they exist only while the menu is open (see `openNavMenu`)
  readonly runsLink: Locator;
  readonly approvalsLink: Locator;
  readonly roadmapLink: Locator;
  readonly analyticsLink: Locator;
  readonly approvalsBadge: Locator;
  readonly approvalsChip: Locator;

  constructor(page: Page) {
    this.page = page;

    this.runsLink = page.getByTestId("nav-runs");
    this.approvalsLink = page.getByTestId("nav-approvals");
    this.roadmapLink = page.getByTestId("nav-roadmap");
    this.analyticsLink = page.getByTestId("nav-analytics");
    this.approvalsBadge = page.getByTestId("nav-approvals-badge");
    this.approvalsChip = page.getByTestId("approvals-chip");
  }

  async goto(path: string) {
    await this.page.goto(path);
  }

  async navigateToRuns() {
    await openNavMenu(this.page);
    await this.runsLink.click();
    await this.page.waitForURL("**/runs");
    // The destination has rendered, so the route-change close has settled before the next open.
    await expect(this.page.getByTestId("run-list-heading")).toBeVisible();
  }

  async navigateToApprovals() {
    await openNavMenu(this.page);
    await this.approvalsLink.click();
    await this.page.waitForURL("**/approvals");
    // The destination has rendered, so the route-change close has settled before the next open.
    await expect(this.page.getByTestId("approvals-heading")).toBeVisible();
  }

  async navigateToRoadmap() {
    await openNavMenu(this.page);
    await this.roadmapLink.click();
    await this.page.waitForURL("**/roadmap");
    // The destination has rendered, so the route-change close has settled before the next open.
    await expect(this.page.getByTestId("roadmap-heading")).toBeVisible();
  }

  async navigateToAnalytics() {
    await openNavMenu(this.page);
    await this.analyticsLink.click();
    await this.page.waitForURL("**/analytics");
    // The destination has rendered, so the route-change close has settled before the next open.
    await expect(this.page.getByRole("heading", { level: 1, name: "Analytics" })).toBeVisible();
  }

  async expectActiveLink(name: string) {
    await openNavMenu(this.page);
    await expect(this.page.getByTestId(`nav-${name}`)).toHaveAttribute("aria-current", "page");
    await closeNavMenu(this.page);
  }
}
