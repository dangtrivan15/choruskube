import { type Page, type Locator, expect } from "@playwright/test";

/**
 * Page object for the Approvals page (/approvals).
 */
export class ApprovalsPage {
  readonly page: Page;

  // Page elements
  readonly heading: Locator;
  readonly pendingBadge: Locator;
  readonly gateCards: Locator;
  readonly emptyState: Locator;
  readonly artifactList: Locator;
  readonly artifactListItems: Locator;

  constructor(page: Page) {
    this.page = page;

    this.heading = page.getByTestId("approvals-heading");
    this.pendingBadge = page.getByTestId("approvals-chip");
    this.gateCards = page.getByTestId("gate-card");
    this.emptyState = page.getByText("No pending approvals");
    this.artifactList = page.getByTestId("artifact-list");
    this.artifactListItems = page.getByTestId("artifact-list-items").locator("li");
  }

  async goto() {
    await this.page.goto("/approvals");
    await expect(this.heading).toBeVisible();
  }

  /** The gate card whose node label (`data-node-label`) or visible run name matches. */
  cardFor(labelOrRunName: string): Locator {
    return this.gateCards
      .filter({ hasText: labelOrRunName })
      .or(this.gateCards.and(this.page.locator(`[data-node-label="${labelOrRunName}"]`)));
  }

  async waitForGateCards() {
    await expect(
      this.gateCards.first().or(this.emptyState),
    ).toBeVisible({ timeout: 15_000 });
  }

  async approveGate(nodeLabel: string, feedback?: string) {
    const card = this.cardFor(nodeLabel);
    if (feedback) {
      await card.getByTestId("gate-card-feedback").fill(feedback);
    }
    await card.getByTestId("gate-card-approve-button").click();
  }

  async rejectGate(nodeLabel: string, feedback: string) {
    const card = this.cardFor(nodeLabel);
    await card.getByTestId("gate-card-feedback").fill(feedback);
    await card.getByTestId("gate-card-reject-button").click();
  }

  /**
   * v23 spec gate: re-run the upstream reviewer with typed guidance.
   * Requires feedback per the same policy as legacy reject.
   */
  async rereviewGate(nodeLabel: string, feedback: string) {
    const card = this.cardFor(nodeLabel);
    await card.getByTestId("gate-card-feedback").fill(feedback);
    await card.getByTestId("gate-card-rereview-button").click();
  }

  /**
   * v23 spec gate: send back for full re-author. Requires feedback.
   */
  async redraftGate(nodeLabel: string, feedback: string) {
    const card = this.cardFor(nodeLabel);
    await card.getByTestId("gate-card-feedback").fill(feedback);
    await card.getByTestId("gate-card-redraft-button").click();
  }

  async expectGateVisible(nodeLabel: string) {
    await expect(this.cardFor(nodeLabel)).toBeVisible();
  }
}
