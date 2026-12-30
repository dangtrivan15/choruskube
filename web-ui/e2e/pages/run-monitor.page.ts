import { type Page, type Locator, expect } from "@playwright/test";

/**
 * Page object for the Run Monitor page (/runs/:id).
 */
export class RunMonitorPage {
  readonly page: Page;

  // Header
  readonly runTitle: Locator;
  readonly runStatus: Locator;
  readonly pauseButton: Locator;
  readonly resumeButton: Locator;
  /** The "Cancel run…" item in the ⋯ menu, present only while the menu is open. */
  readonly cancelButton: Locator;
  readonly cancelConfirmButton: Locator;
  readonly retryButton: Locator;
  readonly reviewButton: Locator;
  /** The meta line's button for the facts the line leaves out. */
  readonly detailsButton: Locator;
  readonly detailsPopover: Locator;
  /** In Details, present only when the Autopilot started this run, absent when a person did. */
  readonly autopilotLink: Locator;

  // DAG
  readonly dagContainer: Locator;
  readonly dagNodes: Locator;

  // Run summary (the header on tablet/desktop, mobile bar + sheets on phone)
  readonly runSummary: Locator;
  readonly roadmapBreadcrumb: Locator;
  readonly mobileBar: Locator;
  readonly runInfoOpenButton: Locator;
  readonly runInfoSheet: Locator;
  readonly attentionButton: Locator;
  readonly attentionBanner: Locator;
  /** Details' "Request" button, which opens the feature request dialog; open Details first. */
  readonly requestButton: Locator;
  readonly actionsMenuTrigger: Locator;

  // Sidebar / node panel
  readonly nodeDetailEmpty: Locator;
  /** The floating panel on the docked tier, whether it shows a node or the empty state. */
  readonly nodePanel: Locator;
  /** The "Details" pill that reopens a hidden panel. */
  readonly detailPanelOpen: Locator;

  // Detail panel
  readonly detailPanel: Locator;
  readonly detailPanelClose: Locator;
  readonly detailNodeLabel: Locator;
  readonly detailStatus: Locator;
  readonly detailNodeError: Locator;
  /** The phone/tablet bottom sheet wrapping the node detail panel. */
  readonly nodeSheet: Locator;

  // Human gate elements (in detail panel)
  readonly gateFeedbackInput: Locator;
  readonly gateApproveButton: Locator;
  readonly gateRejectButton: Locator;
  /** Names the decisions that stay disabled until feedback is typed. */
  readonly gateFeedbackHint: Locator;
  readonly gateRereviewButton: Locator;
  readonly gateRedraftButton: Locator;
  /** Pre-approval callout on a merge-configured gate, listing the PRs approval will merge. */
  readonly mergeNotice: Locator;
  /** Merged/Open/Closed badge on a pull-request link — one per PR shown. */
  readonly pullRequestStates: Locator;

  /** The Approve Plan gate's list of Tasks that approval deletes. */
  readonly gateStoryTaskDeletions: Locator;
  /** The Approve Plan gate's warning that approval ends the run blocked. */
  readonly gateStoryTaskBlockers: Locator;
  /** The Approve Plan gate's Architecture changes section (ArchitectureChanges.tsx). */
  readonly architectureChanges: Locator;
  /** The section's inline slot holding the ArchCanvas box; the box's shadow root is open. */
  readonly architectureBox: Locator;
  readonly architectureRepoPicker: Locator;
  readonly architectureDialog: Locator;

  // Story run
  /** The run summary's "Tasks N of M merged" chip; clicking it opens the checklist. */
  readonly storyTasksChip: Locator;
  readonly storyTaskRows: Locator;
  /** The DAG's End node. */
  readonly endNode: Locator;

  // Execution logs
  readonly executionLogs: Locator;

  // Artifact list
  readonly artifactList: Locator;
  readonly artifactListItems: Locator;
  readonly artifactBrowserItems: Locator;
  /** Shown by ArtifactBrowser.tsx in place of the file list once the run's artifacts expired. */
  readonly artifactsExpired: Locator;

  // Artifact viewer dialog (ArtifactViewerDialog.tsx)
  readonly artifactViewerDialog: Locator;
  readonly artifactViewerContent: Locator;
  readonly artifactFileSwitcher: Locator;

  constructor(page: Page) {
    this.page = page;

    this.runTitle = page.getByTestId("run-header-title");
    this.runStatus = page.getByTestId("run-header-status");
    this.detailsButton = page.getByTestId("run-summary-details");
    this.detailsPopover = page.getByTestId("run-details-popover");
    this.autopilotLink = this.detailsPopover.getByRole("link", { name: "Autopilot" });
    this.pauseButton = page.getByTestId("run-pause-button");
    this.resumeButton = page.getByTestId("run-resume-button");
    this.cancelButton = page.getByTestId("run-cancel-button");
    this.cancelConfirmButton = page.getByTestId("run-cancel-confirm-button");
    this.retryButton = page.getByTestId("run-retry-button");
    this.reviewButton = page.getByTestId("run-review-button");

    this.dagContainer = page.getByTestId("run-dag-container");
    this.dagNodes = page.getByTestId("dag-node");

    this.runSummary = page.getByTestId("run-summary");
    this.roadmapBreadcrumb = page.getByTestId("roadmap-breadcrumb");
    this.mobileBar = page.getByTestId("run-summary-mobile-bar");
    this.runInfoOpenButton = page.getByTestId("run-info-open-button");
    this.runInfoSheet = page.getByTestId("run-info-sheet");
    this.attentionButton = page.getByTestId("run-attention-button");
    this.attentionBanner = page.getByTestId("run-attention-banner");
    this.requestButton = page.getByTestId("run-summary-prompt");
    this.actionsMenuTrigger = page.getByTestId("run-actions-menu-trigger");

    this.nodeDetailEmpty = page.getByTestId("node-detail-empty");
    this.nodePanel = page.getByTestId("run-node-panel");
    this.detailPanelOpen = page.getByTestId("detail-panel-open-button");

    this.detailPanel = page.getByTestId("detail-panel");
    this.detailPanelClose = page.getByTestId("detail-panel-close-button");
    this.detailNodeLabel = page.getByTestId("detail-node-label");
    this.detailStatus = page.getByTestId("detail-node-status");
    this.detailNodeError = page.getByTestId("detail-node-error");
    this.nodeSheet = page.getByTestId("mobile-detail-overlay");

    this.gateFeedbackInput = page.getByTestId("gate-feedback-input");
    this.gateApproveButton = page.getByTestId("gate-approve-button");
    this.gateStoryTaskDeletions = page.getByTestId("gate-story-task-deletions");
    this.gateStoryTaskBlockers = page.getByTestId("gate-story-task-blockers");
    this.architectureChanges = page.getByTestId("architecture-changes");
    this.architectureBox = page.getByTestId("architecture-changes-box");
    this.architectureRepoPicker = page.getByTestId("architecture-repo-picker");
    this.architectureDialog = page.getByTestId("architecture-changes-dialog");
    this.storyTasksChip = page.getByTestId("run-summary-story-tasks");
    this.storyTaskRows = page.getByTestId("story-task-row");
    this.endNode = page.locator('[data-testid="dag-node"][data-end="true"]');
    this.gateRejectButton = page.getByTestId("gate-reject-button");
    this.gateFeedbackHint = page.getByTestId("gate-feedback-hint");
    // v23 spec gate actions — see DecisionButtons.tsx for the mapping
    this.gateRereviewButton = page.getByTestId("gate-rereview-button");
    this.gateRedraftButton = page.getByTestId("gate-redraft-button");
    this.mergeNotice = page.getByTestId("merge-on-approval-notice");
    this.pullRequestStates = page.getByTestId("pull-request-state");

    this.executionLogs = page.getByTestId("execution-logs");

    this.artifactList = page.getByTestId("artifact-list");
    this.artifactListItems = page.getByTestId("artifact-list-items").locator("li");
    // Note: artifactListItems is backed by ArtifactList.tsx, reachable only from
    // gate/approval surfaces (human-gates.spec.ts). A normal script node's artifacts
    // render via ArtifactBrowser.tsx instead, which is why artifactBrowserItems exists
    // as a separate locator rather than reusing artifactListItems.
    this.artifactBrowserItems = page.getByTestId("artifact-browser-items").locator("li");
    this.artifactsExpired = page.getByTestId("artifacts-expired");

    this.artifactViewerDialog = page.getByTestId("artifact-viewer-dialog");
    this.artifactViewerContent = page.getByTestId("artifact-viewer-content");
    this.artifactFileSwitcher = page.getByTestId("artifact-file-switcher");
  }

  /** One edge of the DAG by declared kind and condition. */
  dagEdge(kind: string, condition: string): Locator {
    return this.page.locator(
      `[data-testid="dag-edge"][data-edge-kind="${kind}"][data-condition="${condition}"]`,
    );
  }

  async goto(runId: string) {
    await this.page.goto(`/runs/${runId}`);
    await expect(this.runTitle).toBeVisible({ timeout: 15_000 });
  }

  async waitForStatus(status: string | RegExp) {
    if (typeof status === "string") {
      await expect(this.runStatus).toContainText(status, { timeout: 30_000 });
    } else {
      await expect(this.runStatus).toContainText(status, { timeout: 30_000 });
    }
  }

  async selectNode(nodeLabel: string) {
    // Match against the raw `data-label` (the snake_case template slug) so
    // tests don't depend on display-time label formatting (prefix-stripping,
    // title-casing, etc).
    const node = this.page.locator(`[data-testid="dag-node"][data-label="${nodeLabel}"]`);
    await node.click();
    await expect(this.detailPanel).toBeVisible();
    // On desktop, auto-focus may already have a (different) node's panel open before
    // this click, so visibility alone doesn't prove the click selected this node —
    // the label must match too. Works for the docked panel and the sheet alike:
    // `detail-node-label` shows the formatted label and carries the raw one in `data-label`.
    await expect(this.detailNodeLabel).toHaveAttribute("data-label", nodeLabel);
  }

  async openDetails() {
    await this.detailsButton.click();
    await expect(this.detailsPopover).toBeVisible();
  }

  /** Opens the request dialog through Details, which the dialog's opening closes. */
  async openRequest() {
    await this.openDetails();
    await this.requestButton.click();
    await expect(this.detailsPopover).toBeHidden();
  }

  /** Shows the docked panel's empty state, whose Story Tasks list stays after the meta chip goes. */
  async showStoryTasks() {
    if (await this.detailPanelClose.isVisible()) await this.detailPanelClose.click();
    await expect(this.detailPanelOpen).toBeVisible();
    await this.detailPanelOpen.click();
    await expect(this.nodeDetailEmpty).toBeVisible();
  }

  /** Waits for the DAG's initial viewport computation (fit/zoom) to have applied. */
  async waitForViewportReady() {
    await expect(
      this.page.locator('[data-testid="run-dag-container"][data-viewport-ready="true"]'),
    ).toBeVisible();
  }

  async expectNodeStatus(nodeLabel: string, status: string) {
    const node = this.page.locator(`[data-testid="dag-node"][data-label="${nodeLabel}"]`);
    await expect(node).toContainText(status);
  }

  /**
   * Computed text color of a DAG node's status **icon** — the resolved hex of
   * whichever `text-status-*` token `statusColorTokens()` (src/lib/statusColors.ts)
   * assigned this status, read straight from the rendered DOM rather than the
   * source map so a real browser's CSS cascade is what's asserted on. The
   * status *word* is uniform ink now (see `nodeStatusLabelColor`) — the tone
   * lives on this icon mark instead.
   */
  async nodeStatusColor(nodeLabel: string): Promise<string> {
    const node = this.page.locator(`[data-testid="dag-node"][data-label="${nodeLabel}"]`);
    return node.getByTestId("dag-node-status-icon").evaluate((el) => getComputedStyle(el).color);
  }

  /** Computed text color of a DAG node's status *word* — expected to resolve to `var(--foreground)` for every status. */
  async nodeStatusLabelColor(nodeLabel: string): Promise<string> {
    const node = this.page.locator(`[data-testid="dag-node"][data-label="${nodeLabel}"]`);
    return node.locator("span.capitalize").evaluate((el) => getComputedStyle(el).color);
  }

  /** A log row in the execution log panel for a given severity level. */
  logRow(level: string): Locator {
    return this.executionLogs.locator(`[data-testid="log-row"][data-level="${level}"]`);
  }

  /**
   * Computed text color of a severity row's **glyph** — the resolved hex of
   * whichever `text-status-*` token `logLevelStyle()` (src/lib/logLevelStyles.ts)
   * assigned this level, read from the rendered DOM so a real browser's CSS
   * cascade is what's asserted on. Mirrors `nodeStatusColor`. The level *word*
   * is uniform ink now (see `logSeverityLabelColor`) — the tone lives on this
   * glyph mark instead.
   */
  async logSeverityColor(level: string): Promise<string> {
    return this.logRow(level).first().locator("svg").evaluate((el) => getComputedStyle(el).color);
  }

  /** Computed text color of a severity row's *word* — expected to resolve to `var(--foreground)` for every level. */
  async logSeverityLabelColor(level: string): Promise<string> {
    return this.logRow(level).first().getByTestId("log-level").evaluate((el) => getComputedStyle(el).color);
  }

  /**
   * A severity row's icon glyph — the SVG's markup, independent of color — so
   * a test can assert the three levels use pairwise-distinct icon *shapes*,
   * not just distinct colors.
   */
  async logSeverityGlyph(level: string): Promise<string> {
    return this.logRow(level).first().locator("svg").evaluate((el) => el.innerHTML);
  }

  async approveGate(feedback?: string) {
    if (feedback) {
      await this.gateFeedbackInput.fill(feedback);
    }
    await this.gateApproveButton.click();
  }

  async rejectGate(feedback: string) {
    await this.gateFeedbackInput.fill(feedback);
    await this.gateRejectButton.click();
  }

  /** Opens the ⋯ menu and returns it. Lifecycle actions live behind it on every tier. */
  async openActionsMenu(): Promise<Locator> {
    await this.actionsMenuTrigger.click();
    const menu = this.page.getByRole("menu");
    await expect(menu).toBeVisible();
    return menu;
  }

  /** Cancels through the ⋯ menu and its confirm. */
  async cancelRun() {
    await this.openActionsMenu();
    await this.cancelButton.click();
    await this.cancelConfirmButton.click();
  }
}
