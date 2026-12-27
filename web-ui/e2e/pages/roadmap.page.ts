import { type Page, type Locator, expect } from "@playwright/test";
import { clickOption } from "../helpers/select";
import { RoadmapViewControls } from "./roadmap-view-controls.page";

/**
 * Page object for the Roadmap drill-down: Epic list (/roadmap) -> Epic detail
 * (Story list) -> Story detail (Task list) -> Task detail (/tasks/:id).
 */
export class RoadmapPage {
  readonly page: Page;

  // Epic list (/roadmap)
  readonly heading: Locator;
  readonly newEpicButton: Locator;
  readonly epicList: Locator;
  readonly epicItems: Locator;
  readonly readyToStartToggle: Locator;
  readonly priorityFilter: Locator;
  readonly milestoneFilter: Locator;
  readonly milestonesLink: Locator;
  readonly viewControls: RoadmapViewControls;
  readonly boardViewLink: Locator;
  readonly timelineViewLink: Locator;

  // Epic detail
  readonly epicDetailTitle: Locator;
  readonly epicDetailDescription: Locator;
  readonly epicDetailStage: Locator;
  readonly epicDetailPriorityBadge: Locator;
  readonly epicDetailPrioritySelect: Locator;
  readonly epicDetailMilestoneBadge: Locator;
  readonly epicDetailMilestoneSelect: Locator;
  readonly storyDetailPriorityBadge: Locator;
  readonly storyDetailPrioritySelect: Locator;
  readonly epicDetailTargetDate: Locator;
  readonly epicDetailTargetDateInput: Locator;
  readonly storyDetailTargetDate: Locator;
  readonly storyDetailTargetDateInput: Locator;
  readonly epicActionsMenuTrigger: Locator;
  readonly epicEditButton: Locator;
  readonly epicDeleteButton: Locator;
  readonly newStoryButton: Locator;
  readonly storyList: Locator;
  readonly storyItems: Locator;

  // Story detail
  readonly storyDetailTitle: Locator;
  readonly storyActionsMenuTrigger: Locator;
  readonly storyEditButton: Locator;
  readonly storyDeleteButton: Locator;
  readonly newTaskButton: Locator;
  readonly taskList: Locator;
  readonly taskItems: Locator;

  // Story detail — the Spec panel (StorySpecPanel.tsx)
  readonly storySpecPanel: Locator;
  readonly storySpecEmpty: Locator;
  readonly storyStartRunButton: Locator;
  readonly storyStartRunConfirm: Locator;
  readonly storyStartRunDialog: Locator;
  readonly storyStartRunRollOut: Locator;
  readonly storyRunLive: Locator;
  readonly storyRunLastBlocked: Locator;
  readonly storySpecVersionSelect: Locator;

  // Task detail
  readonly taskDetailTitle: Locator;
  readonly taskDetailStatus: Locator;
  readonly taskCompleteButton: Locator;
  readonly taskActionsMenuTrigger: Locator;
  readonly taskEditButton: Locator;
  readonly taskDeleteButton: Locator;
  readonly taskRunHistoryList: Locator;
  readonly taskCloseDeliveredButton: Locator;
  readonly taskRunsWithStory: Locator;
  readonly backToStoryLink: Locator;

  // Create Epic dialog
  readonly createDialogTitle: Locator;
  readonly createTitleInput: Locator;
  readonly createDescriptionInput: Locator;
  readonly createMotivationInput: Locator;
  readonly createSoftwareProjectSelect: Locator;
  readonly createMilestoneSelect: Locator;
  readonly createSubmitButton: Locator;

  // Edit Epic dialog
  readonly editTitleInput: Locator;
  readonly editDescriptionInput: Locator;
  readonly editMilestoneSelect: Locator;
  readonly editSaveButton: Locator;

  // Create Story dialog
  readonly createStoryTitleInput: Locator;
  readonly createStoryDescriptionInput: Locator;
  readonly createStorySubmitButton: Locator;

  // Edit Story dialog
  readonly editStoryTitleInput: Locator;
  readonly editStoryDescriptionInput: Locator;
  readonly editStorySaveButton: Locator;

  // Create Task dialog
  readonly createTaskTitleInput: Locator;
  readonly createTaskDescriptionInput: Locator;
  readonly createTaskSubmitButton: Locator;

  // Edit Task dialog
  readonly editTaskTitleInput: Locator;
  readonly editTaskDescriptionInput: Locator;
  readonly editTaskSaveButton: Locator;

  // Confirmation dialogs
  readonly deleteEpicConfirmButton: Locator;
  readonly deleteStoryConfirmButton: Locator;
  readonly deleteTaskConfirmButton: Locator;

  // Close as delivered dialog
  readonly closeDeliveredDialog: Locator;
  readonly closeDeliveredPullRequests: Locator;
  readonly closeDeliveredNote: Locator;
  readonly closeDeliveredSubmit: Locator;
  readonly closeDeliveredError: Locator;

  constructor(page: Page) {
    this.page = page;

    this.heading = page.getByTestId("roadmap-heading");
    this.newEpicButton = page.getByTestId("new-epic-button");
    this.epicList = page.getByTestId("epic-list");
    this.epicItems = page.getByTestId("epic-item");
    // Shared "Ready to start" toggle (RoadmapReadyToggle) — rendered on each of the Epic
    // list, Epic detail, and Story detail views this page object covers; only one is ever
    // mounted at a time since they're separate routes.
    this.readyToStartToggle = page.getByTestId("ready-to-start-toggle");
    // All/High/Medium/Low segmented filter (PriorityFilter) — rendered on the
    // Epic list and Epic detail (Story list) toolbars.
    this.priorityFilter = page.getByTestId("priority-filter");
    // All + one chip per org Milestone (RoadmapPage's inline MilestoneFilter) — Epic list
    // toolbar only.
    this.milestoneFilter = page.getByTestId("milestone-filter");
    // Toolbar link to the Milestone management page (/roadmap/milestones). A Milestone is a
    // fourth entity, not a hierarchy level, so it is a standalone link beside the view control
    // and has no nav entry either.
    this.milestonesLink = page.getByTestId("roadmap-milestones-link");
    // Shared Roadmap header control — this page is Epics x List.
    this.viewControls = new RoadmapViewControls(page);
    this.boardViewLink = this.viewControls.view("board");
    this.timelineViewLink = this.viewControls.view("timeline");

    this.epicDetailTitle = page.getByTestId("epic-detail-title");
    this.epicDetailDescription = page.getByTestId("epic-detail-description");
    this.epicDetailStage = page.getByTestId("epic-detail-stage");
    this.epicDetailPriorityBadge = page.getByTestId("epic-detail-priority-badge");
    this.epicDetailPrioritySelect = page.getByTestId("epic-detail-priority-select");
    this.epicDetailMilestoneBadge = page.getByTestId("epic-detail-milestone-badge");
    this.epicDetailMilestoneSelect = page.getByTestId("epic-detail-milestone-select");
    this.storyDetailPriorityBadge = page.getByTestId("story-detail-priority-badge");
    this.storyDetailPrioritySelect = page.getByTestId("story-detail-priority-select");
    this.epicDetailTargetDate = page.getByTestId("epic-detail-target-date");
    this.epicDetailTargetDateInput = page.getByTestId("epic-detail-target-date-input");
    this.storyDetailTargetDate = page.getByTestId("story-detail-target-date");
    this.storyDetailTargetDateInput = page.getByTestId("story-detail-target-date-input");
    this.epicActionsMenuTrigger = page.getByTestId("epic-actions-menu-trigger");
    this.epicEditButton = page.getByTestId("epic-edit-button");
    this.epicDeleteButton = page.getByTestId("epic-delete-button");
    this.newStoryButton = page.getByTestId("new-story-button");
    this.storyList = page.getByTestId("story-list");
    this.storyItems = page.getByTestId("story-item");

    this.storyDetailTitle = page.getByTestId("story-detail-title");
    this.storyActionsMenuTrigger = page.getByTestId("story-actions-menu-trigger");
    this.storyEditButton = page.getByTestId("story-edit-button");
    this.storyDeleteButton = page.getByTestId("story-delete-button");
    this.newTaskButton = page.getByTestId("new-task-button");
    this.taskList = page.getByTestId("task-list");
    this.taskItems = page.getByTestId("task-item");

    this.storySpecPanel = page.getByTestId("story-spec-panel");
    this.storySpecEmpty = page.getByTestId("story-spec-empty");
    this.storyStartRunButton = page.getByTestId("story-start-run-button");
    this.storyStartRunConfirm = page.getByTestId("story-start-run-confirm");
    this.storyStartRunDialog = page.getByTestId("story-start-run-dialog");
    this.storyStartRunRollOut = page.getByTestId("story-start-run-roll-out");
    this.storyRunLive = page.getByTestId("story-run-live-link");
    this.storyRunLastBlocked = page.getByTestId("story-run-last-blocked");
    this.storySpecVersionSelect = page.getByTestId("story-spec-version-select");

    this.taskDetailTitle = page.getByTestId("task-detail-title");
    this.taskDetailStatus = page.getByTestId("task-detail-status");
    this.taskCompleteButton = page.getByTestId("task-complete-button");
    this.taskActionsMenuTrigger = page.getByTestId("task-actions-menu-trigger");
    this.taskEditButton = page.getByTestId("task-edit-button");
    this.taskDeleteButton = page.getByTestId("task-delete-button");
    this.taskRunHistoryList = page.getByTestId("task-run-history-list");
    this.taskCloseDeliveredButton = page.getByTestId("task-close-delivered-button");
    this.taskRunsWithStory = page.getByTestId("task-runs-with-story");
    this.backToStoryLink = page.getByTestId("roadmap-breadcrumb-story");

    // Create Epic dialog
    //
    // Scoped to the dialog heading (role=heading), not getByText("New Epic"):
    // the roadmap empty state ("No epics yet. Click "New Epic" to create
    // one.") and the "New Epic" button both also contain that text, so a
    // plain text locator is a Playwright strict-mode violation once the
    // dialog is open (three matches instead of one).
    this.createDialogTitle = page.getByRole("heading", { name: "New Epic" });
    this.createTitleInput = page.getByTestId("create-epic-title");
    this.createDescriptionInput = page.getByTestId("create-epic-description");
    this.createMotivationInput = page.getByTestId("create-epic-motivation");
    this.createSoftwareProjectSelect = page.getByTestId(
      "create-epic-software-project-select",
    );
    this.createMilestoneSelect = page.getByTestId("create-epic-milestone-select");
    this.createSubmitButton = page.getByTestId("create-epic-submit");

    // Edit Epic dialog
    this.editTitleInput = page.getByTestId("edit-epic-title");
    this.editDescriptionInput = page.getByTestId("edit-epic-description");
    this.editMilestoneSelect = page.getByTestId("edit-epic-milestone-select");
    this.editSaveButton = page.getByTestId("edit-epic-save");

    // Create Story dialog
    this.createStoryTitleInput = page.getByTestId("create-story-title");
    this.createStoryDescriptionInput = page.getByTestId("create-story-description");
    this.createStorySubmitButton = page.getByTestId("create-story-submit");

    // Edit Story dialog
    this.editStoryTitleInput = page.getByTestId("edit-story-title");
    this.editStoryDescriptionInput = page.getByTestId("edit-story-description");
    this.editStorySaveButton = page.getByTestId("edit-story-save");

    // Create Task dialog
    this.createTaskTitleInput = page.getByTestId("create-task-title");
    this.createTaskDescriptionInput = page.getByTestId("create-task-description");
    this.createTaskSubmitButton = page.getByTestId("create-task-submit");

    // Edit Task dialog
    this.editTaskTitleInput = page.getByTestId("edit-task-title");
    this.editTaskDescriptionInput = page.getByTestId("edit-task-description");
    this.editTaskSaveButton = page.getByTestId("edit-task-save");

    // Confirmation dialogs
    this.deleteEpicConfirmButton = page.getByTestId("delete-epic-confirm");
    this.deleteStoryConfirmButton = page.getByTestId("delete-story-confirm");
    this.deleteTaskConfirmButton = page.getByTestId("delete-task-confirm");

    this.closeDeliveredDialog = page.getByTestId("task-close-delivered-dialog");
    this.closeDeliveredPullRequests = page.getByTestId("task-close-delivered-prs");
    this.closeDeliveredNote = page.getByTestId("task-close-delivered-note");
    this.closeDeliveredSubmit = page.getByTestId("task-close-delivered-submit");
    this.closeDeliveredError = page.getByTestId("task-close-delivered-error");
  }

  async goto() {
    await this.page.goto("/roadmap");
    await expect(this.heading).toBeVisible();
  }

  async openEpic(title: string) {
    const item = this.epicItems.filter({ hasText: title });
    await item.click();
    await expect(this.epicDetailTitle).toContainText(title);
  }

  async openStory(title: string) {
    const item = this.storyItems.filter({ hasText: title });
    await item.click();
    await expect(this.storyDetailTitle).toContainText(title);
  }

  async openTask(title: string) {
    const item = this.taskItems.filter({ hasText: title });
    await item.click();
    await expect(this.taskDetailTitle).toContainText(title);
  }

  async openEpicActions(): Promise<void> {
    await this.epicActionsMenuTrigger.click();
    await expect(this.page.getByRole("menu")).toBeVisible();
  }

  async openStoryActions(): Promise<void> {
    await this.storyActionsMenuTrigger.click();
    await expect(this.page.getByRole("menu")).toBeVisible();
  }

  async openTaskActions(): Promise<void> {
    await this.taskActionsMenuTrigger.click();
    await expect(this.page.getByRole("menu")).toBeVisible();
  }

  /** From an already-open Story detail page, edit its title/description and save. */
  async editStory(title: string, description: string) {
    await this.openStoryActions();
    await this.storyEditButton.click();
    // The dialog moves focus to its first field once it opens; a fill before that is redirected.
    await expect(this.editStoryTitleInput).toBeFocused();
    await this.editStoryTitleInput.fill(title);
    await this.editStoryDescriptionInput.fill(description);
    await this.editStorySaveButton.click();
  }

  /** From an already-open Task detail page, edit its title/description and save. */
  async editTask(title: string, description: string) {
    await this.openTaskActions();
    await this.taskEditButton.click();
    // The dialog moves focus to its first field once it opens; a fill before that is redirected.
    await expect(this.editTaskTitleInput).toBeFocused();
    await this.editTaskTitleInput.fill(title);
    await this.editTaskDescriptionInput.fill(description);
    await this.editTaskSaveButton.click();
  }

  /** The priority badge on the Epic row (Roadmap list) titled `title`. */
  epicItemPriorityBadge(title: string): Locator {
    return this.epicItems.filter({ hasText: title }).getByTestId("epic-priority-badge");
  }

  /**
   * Priority badge text ("High"/"Medium"/"Low") for every currently-rendered Epic row, in
   * DOM order — lets a sort assertion check tier placement without requiring exclusive
   * occupancy of a tier, which another spec's never-deleted fixture (or an unculled Epic
   * from an earlier failed attempt at the same test) can violate.
   */
  async epicPriorityTiers(): Promise<string[]> {
    return this.epicItems.getByTestId("epic-priority-badge").allInnerTexts();
  }

  /** The priority badge on the Story row (Epic detail page) titled `title`. */
  storyItemPriorityBadge(title: string): Locator {
    return this.storyItems.filter({ hasText: title }).getByTestId("story-item-priority-badge");
  }

  /** Filter the Epic/Story list by priority via the segmented control ("all" clears it). */
  async filterByPriority(level: "all" | "high" | "medium" | "low") {
    await this.priorityFilter.getByTestId(`priority-filter-${level}`).click();
  }

  /** The Milestone badge on the Epic row (Roadmap list) titled `title`, if present. */
  epicItemMilestoneBadge(title: string): Locator {
    return this.epicItems.filter({ hasText: title }).getByTestId("epic-milestone-badge");
  }

  /**
   * Filter the Epic list by Milestone via the segmented control (`MilestoneFilter`, cloned from
   * `PriorityFilter`'s pattern). Pass `"all"` to clear, or a Milestone's exact name otherwise —
   * unlike priority's fixed levels, chips are dynamic, so this locates by visible text.
   */
  async filterByMilestone(nameOrAll: "all" | string) {
    if (nameOrAll === "all") {
      await this.milestoneFilter.getByTestId("milestone-filter-all").click();
      return;
    }
    await this.milestoneFilter.getByRole("button", { name: nameOrAll, exact: true }).click();
  }

  /**
   * Selects a Milestone (or "None" to clear) in a `MilestoneSelect` dropdown by visible name.
   * `trigger` is the specific selector instance — Create/Edit Epic dialogs and the Epic detail
   * inline selector each render their own.
   */
  async selectMilestone(trigger: Locator, nameOrNone: "None" | string) {
    await trigger.click();
    await this.page.getByRole("option", { name: nameOrNone, exact: true }).click();
  }

  /**
   * Pick a sort option from a `SortDropdown` by its visible label (e.g.
   * "Priority (High→Low)"). Reached by the shared `sort-dropdown` test id rather than the
   * combobox role, which the Roadmap header's ticket-type Select also answers to — pass the
   * specific trigger locator when a view mounts more than one sort dropdown.
   */
  async selectSort(label: string | RegExp, trigger?: Locator) {
    await (trigger ?? this.page.getByTestId("sort-dropdown")).click();
    await this.page.getByRole("option", { name: label }).click();
  }

  /** Re-prioritize via the inline detail-page PrioritySelect (Base UI Select). */
  async setPriorityViaSelect(trigger: Locator, level: "high" | "medium" | "low") {
    await trigger.click();
    await this.page.getByTestId(`priority-option-${level}`).click();
  }

  /** Set the target date via the inline detail-page native date input (`"YYYY-MM-DD"`). */
  async fillTargetDate(input: Locator, date: string) {
    await input.fill(date);
    await input.blur();
  }

  /** Clear the target date via the inline detail-page native date input. */
  async clearTargetDate(input: Locator) {
    await input.fill("");
    await input.blur();
  }

  /** The readiness "Blocked" badge on the Story row (Epic detail page) titled `title`, if present. */
  storyItemReadinessBadge(title: string): Locator {
    return this.storyItems.filter({ hasText: title }).getByTestId("story-item-readiness-badge");
  }

  /** The readiness "Blocked" badge on the Task row (Story detail page) titled `title`, if present. */
  taskItemReadinessBadge(title: string): Locator {
    return this.taskItems.filter({ hasText: title }).getByTestId("task-item-readiness-badge");
  }

  async openCreateDialog() {
    await this.newEpicButton.click();
    await expect(this.createDialogTitle).toBeVisible();
    // The dialog moves focus to its first field on open, so a fill before then is redirected.
    await expect(this.createTitleInput).toBeFocused();
  }

  async createEpic(
    title: string,
    description: string,
    projectName: string,
    motivation?: string,
  ) {
    await this.openCreateDialog();

    await this.createTitleInput.fill(title);
    await this.createDescriptionInput.fill(description);

    if (motivation) {
      await this.createMotivationInput.fill(motivation);
    }

    await this.selectSoftwareProjectInCreateDialog(projectName);

    await this.createSubmitButton.click();
    await expect(this.createDialogTitle).not.toBeVisible();
  }

  /**
   * Selects a SoftwareProject (a single git_repo or a repo_group) in the
   * Create Epic dialog's grouped dropdown by visible name.
   *
   * Uses an exact match: option labels are `SoftwareProject.name` verbatim
   * (see SoftwareProjectSelect.tsx), and a substring/regex match is
   * ambiguous whenever one repo's full name is a prefix of another's (e.g.
   * "acme/widget" vs. "acme/widget-api"), which throws a Playwright
   * strict-mode violation.
   */
  async selectSoftwareProjectInCreateDialog(projectName: string) {
    await this.createSoftwareProjectSelect.click();
    await clickOption(this.page.getByRole("option", { name: projectName, exact: true }));
  }

  async createStory(epicTitle: string, title: string, description: string) {
    await this.goto();
    await this.openEpic(epicTitle);
    await this.newStoryButton.click();
    // The dialog moves focus to its first field once it opens; a fill before that is redirected.
    await expect(this.createStoryTitleInput).toBeFocused();
    await this.createStoryTitleInput.fill(title);
    await this.createStoryDescriptionInput.fill(description);
    await this.createStorySubmitButton.click();
  }

  async createTask(
    epicTitle: string,
    storyTitle: string,
    title: string,
    description: string,
  ) {
    await this.goto();
    await this.openEpic(epicTitle);
    await this.openStory(storyTitle);
    await this.newTaskButton.click();
    // The dialog moves focus to its first field once it opens; a fill before that is redirected.
    await expect(this.createTaskTitleInput).toBeFocused();
    await this.createTaskTitleInput.fill(title);
    await this.createTaskDescriptionInput.fill(description);
    await this.createTaskSubmitButton.click();
  }

  async deleteEpic(title: string) {
    await this.openEpic(title);
    await this.openEpicActions();
    await this.epicDeleteButton.click();
    await this.deleteEpicConfirmButton.click();
  }
}
