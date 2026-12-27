import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import EpicDetailPage from "@/pages/EpicDetailPage";
import { ApiError, RefusedPathError } from "@/lib/api";
import type { EpicResponse, StoryResponse } from "@/lib/types";

const mockUseEpic = vi.fn();
const mockUseStories = vi.fn();
const mockDeleteMutate = vi.fn();
const mockStageMutate = vi.fn();
const mockAssignMilestoneMutate = vi.fn();
const mockUseMilestones = vi.fn();

const allowed = { canRead: true, canOperate: true, canAdmin: true, platformAdmin: true };
let perms = { ...allowed };
let params = { epicId: "epic-1" };

vi.mock("@/hooks/usePermission", () => ({ usePermission: () => perms }));

vi.mock("@/hooks/useEpics", () => ({
  useEpic: (id: string) => mockUseEpic(id),
  useUpdateEpicStage: () => ({
    mutate: mockStageMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useDeleteEpic: () => ({
    mutate: mockDeleteMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateEpic: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateEpicPriority: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateEpicTargetDate: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

vi.mock("@/hooks/useMilestones", () => ({
  useMilestones: (...args: unknown[]) => mockUseMilestones(...args),
  useAssignEpicMilestone: () => ({
    mutate: mockAssignMilestoneMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

vi.mock("@/hooks/useStories", () => ({
  useStories: (epicId: string) => mockUseStories(epicId),
  useCreateStory: () => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

vi.mock("@/components/roadmap/EpicDependenciesSection", () => ({
  default: ({ epicId }: { epicId: string }) => (
    <div data-testid="epic-dependencies-section" data-epic-id={epicId} />
  ),
}));

vi.mock("@/hooks/useRoadmapSubscription", () => ({
  useRoadmapSubscription: vi.fn(),
}));

vi.mock("@/hooks/useSoftwareProjects", () => ({
  useSoftwareProjects: () => ({ data: [] }),
}));

vi.mock("react-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router")>();
  return {
    ...actual,
    useParams: () => params,
    useNavigate: () => vi.fn(),
  };
});

beforeEach(() => {
  // Input modality is module state: a key pressed in an earlier test would make this page enter "instant".
  fireEvent.pointerDown(document);
  perms = { ...allowed };
  params = { epicId: "epic-1" };
  mockUseEpic.mockReset();
  mockStageMutate.mockReset();
  mockUseStories.mockReset();
  mockDeleteMutate.mockReset();
  mockAssignMilestoneMutate.mockReset();
  mockUseMilestones.mockReset();
  mockUseMilestones.mockReturnValue({ data: { content: [] } });
});

function makeEpic(overrides: Partial<EpicResponse> = {}): EpicResponse {
  return {
    id: "epic-1",
    title: "Add dark mode",
    description: "Add a dark theme",
    motivation: null,
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    progress: { totalTasks: 2, doneTasks: 1, startedTasks: 1 },
    softwareProject: { id: "r1", type: "git_repo", name: "backend-api" },
    repos: [],
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readyItemCount: 0,
    milestone: null,
    ...overrides,
  };
}

function makeStory(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Dark theme toggle",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    // Consistent with the `progress` default below: one Task, not started and not blocked.
    readyTaskCount: 1,
    progress: { totalTasks: 1, doneTasks: 0, startedTasks: 0 },
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    ...overrides,
  };
}

describe("EpicDetailPage", () => {
  it("pads the page through a narrow PageShell", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const shell = screen.getByTestId("epic-detail-title").closest('[data-slot="page-shell"]');
    expect(shell).not.toBeNull();
    expect(shell).toHaveClass("max-w-3xl");
  });

  it("shows a loading skeleton while the epic is loading", () => {
    mockUseEpic.mockReturnValue({ data: undefined, isLoading: true });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: true });
    renderWithProviders(<EpicDetailPage />);
    expect(document.querySelectorAll('[data-slot="skeleton"]').length).toBeGreaterThan(0);
  });

  it("renders epic title, status, and progress", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-title")).toHaveTextContent("Add dark mode");
    expect(screen.getByTestId("epic-detail-title")).toHaveClass("min-w-0");
    expect(screen.getByTestId("epic-detail-stage")).toHaveTextContent("backlog");
    expect(screen.getByTestId("epic-detail-progress")).toHaveTextContent("1/2 tasks done");
  });

  it("Stories is an h2 section under the page's one h1, with a wrapping toolbar", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByRole("heading", { level: 2, name: "Stories" })).toBeInTheDocument();
    const h1s = screen.getAllByRole("heading", { level: 1 });
    expect(h1s).toHaveLength(1);
    expect(h1s[0]).toBe(screen.getByTestId("epic-detail-title"));
    // The toolbar wraps at phone width, or the page scrolls sideways.
    const row = screen.getByRole("heading", { name: "Stories" }).parentElement!;
    expect(row.lastElementChild!.className).toContain("flex-wrap");
  });

  it("the trail names the Roadmap above the title and links to it", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const crumb = document.querySelector('[data-slot="page-header-breadcrumb"]')!;
    const link = screen.getByTestId("roadmap-breadcrumb-roadmap");
    expect(link).toHaveAttribute("href", "/roadmap");
    expect(crumb).toContainElement(link);
    expect(link.closest("nav")).toHaveAttribute("aria-label", "Roadmap");
    expect(screen.queryByRole("link", { name: /Back to Roadmap/ })).not.toBeInTheDocument();
  });

  it("the meta line holds the Epic's state: level, stage, progress and created", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const meta = screen.getByTestId("epic-detail-meta");
    expect(document.querySelector('[data-slot="page-header-meta"]')).toContainElement(meta);
    const items = within(meta)
      .getAllByRole("listitem")
      .map((li) => li.textContent!.replace("·", "").trim());
    expect(items).toHaveLength(4);
    expect(items.slice(0, 3)).toEqual(["Epic", "backlog", "1/2 tasks done"]);
    expect(items[3]).toMatch(/^created /);
    expect(within(meta).queryByText("Medium")).not.toBeInTheDocument();
    expect(within(meta).queryByText(/target date/i)).not.toBeInTheDocument();
  });

  it("each field shows once: an operator's value is its control", () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ milestone: { id: "m1", name: "Q3 Launch" } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-priority-select")).toContainElement(
      screen.getByTestId("epic-detail-priority-badge"),
    );
    expect(within(screen.getByTestId("epic-detail-properties")).getAllByText("Medium")).toHaveLength(1);
    expect(screen.getByTestId("epic-detail-milestone-select")).toContainElement(
      screen.getByTestId("epic-detail-milestone-badge"),
    );
    expect(screen.getByTestId("epic-detail-milestone-badge")).toHaveTextContent("Q3 Launch");
    expect(screen.queryByTestId("epic-detail-target-date")).not.toBeInTheDocument();
    expect(screen.getByTestId("epic-detail-target-date-input")).toBeInTheDocument();
  });

  it("a viewer sees each field as its value, with no control", () => {
    perms.canOperate = false;
    perms.canAdmin = false;
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-priority-badge")).toHaveTextContent("Medium");
    expect(screen.queryByTestId("epic-detail-priority-select")).not.toBeInTheDocument();
    expect(screen.getByTestId("epic-detail-target-date")).toHaveTextContent("No target date");
    expect(screen.queryByTestId("epic-detail-target-date-input")).not.toBeInTheDocument();
    expect(screen.queryByTestId("epic-detail-milestone-select")).not.toBeInTheDocument();
    const props = screen.getByTestId("epic-detail-properties");
    expect(within(props).getByText("None")).toBeInTheDocument();
  });

  it("each field's label names its control", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByLabelText("Target date")).toBe(screen.getByTestId("epic-detail-target-date-input"));
  });

  it("the project and repositories sit in the field list without outlines", () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({
        repos: [
          { id: "g1", name: "api", url: "https://example.com/api" },
          { id: "g2", name: "web", url: "https://example.com/web" },
        ],
      }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const chip = screen.getByTestId("epic-software-project-chip");
    expect(screen.getByTestId("epic-detail-properties")).toContainElement(chip);
    expect(chip.className).not.toMatch(/\bborder\b/);
    const pills = screen.getAllByTestId("epic-repo-pill");
    expect(pills.map((a) => a.getAttribute("href"))).toEqual(["https://example.com/api", "https://example.com/web"]);
    for (const pill of pills) expect(pill.className).not.toMatch(/\bborder\b/);
  });

  it("Roll out is the title row's action once every Task is done", () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const row = document.querySelector('[data-slot="page-header-row"]')!;
    expect(row).toContainElement(screen.getByTestId("epic-detail-roll-out-button"));
  });

  it("renders the Epic's dependencies section for this Epic", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-dependencies-section")).toHaveAttribute("data-epic-id", "epic-1");
  });

  it("renders the Epic LevelBadge", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("level-badge-epic")).toHaveTextContent("Epic");
  });

  it("renders the formatted target date when set", () => {
    perms.canOperate = false;
    mockUseEpic.mockReturnValue({
      data: makeEpic({ targetDate: "2026-08-13" }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-target-date")).toHaveTextContent("Aug 13, 2026");
  });

  it("renders the empty state when no target date is set", () => {
    perms.canOperate = false;
    mockUseEpic.mockReturnValue({ data: makeEpic({ targetDate: null }), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-target-date")).toHaveTextContent("No target date");
  });

  it("offers the roll-out move once every descendant Task is done", async () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ stage: "backlog", progress: { totalTasks: 4, doneTasks: 4, startedTasks: 4 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);

    // The contradiction this replaces: the page used to read "done" while the board read
    // "Backlog", with no control anywhere to reconcile them.
    expect(screen.getByTestId("epic-detail-stage")).toHaveTextContent("backlog");
    expect(screen.getByTestId("epic-detail-progress")).toHaveTextContent("4/4 tasks done");
    await userEvent.click(screen.getByTestId("epic-detail-roll-out-button"));
    expect(mockStageMutate).toHaveBeenCalledWith({ id: "epic-1", stage: "rolled_out" });
  });

  it("does not offer the roll-out move while work is outstanding", () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ stage: "backlog", progress: { totalTasks: 4, doneTasks: 3, startedTasks: 4 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("epic-detail-roll-out-button")).not.toBeInTheDocument();
  });

  it("Edit and Delete sit in the Epic's actions menu while no Task has started", async () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("epic-edit-button")).not.toBeInTheDocument();
    await userEvent.setup({ pointerEventsCheck: 0 }).click(screen.getByTestId("epic-actions-menu-trigger"));
    expect(await screen.findByTestId("epic-edit-button")).toBeInTheDocument();
    expect(screen.getByTestId("epic-delete-button")).toBeInTheDocument();
  });

  it("once a Task has started the Epic offers no actions menu", () => {
    mockUseEpic.mockReturnValue({
      data: makeEpic({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 1 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("epic-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("a viewer is offered no actions menu", () => {
    perms.canAdmin = false;
    mockUseEpic.mockReturnValue({
      data: makeEpic({ progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("epic-actions-menu-trigger")).not.toBeInTheDocument();
  });

  it("renders the story list with links to each story's detail route", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory()], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const item = screen.getByTestId("story-item");
    expect(item).toHaveTextContent("Dark theme toggle");
    expect(item).toHaveAttribute("href", "/roadmap/epics/epic-1/stories/story-1");
    expect(item.tagName).toBe("A");
    expect(item).toHaveAttribute("data-slot", "list-row");
  });

  it("shows a Blocked badge on a Story row whose readiness is BLOCKED", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory({ readiness: "BLOCKED" })], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("story-item-readiness-badge")).toHaveTextContent("Blocked");
  });

  it("shows no readiness badge on a Story row whose readiness is READY", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory({ readiness: "READY" })], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("story-item-readiness-badge")).not.toBeInTheDocument();
  });

  it("shows no readiness badge on a Story row whose readiness is null", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory({ readiness: null })], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("story-item-readiness-badge")).not.toBeInTheDocument();
  });

  it("shows empty state when there are no stories", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByText(/No stories yet/)).toBeInTheDocument();
  });

  it("renders exactly one story-list-empty with the no-stories copy", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getAllByTestId("story-list-empty")).toHaveLength(1);
    expect(screen.getByTestId("story-list-empty")).toHaveTextContent("No stories yet.");
  });

  it("says the Stories failed to load instead of showing the empty copy", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch: vi.fn() });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByRole("alert")).toHaveTextContent("Failed to load stories.");
    expect(screen.queryByTestId("story-list-empty")).not.toBeInTheDocument();
  });

  it("renders exactly one story-list-empty with the filter copy when filtered to none", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({
      data: [makeStory({ readiness: "BLOCKED", readyTaskCount: 0 })],
      isLoading: false,
    });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("story-list-empty")).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByTestId("ready-to-start-toggle"));
    expect(screen.getAllByTestId("story-list-empty")).toHaveLength(1);
    expect(screen.getByTestId("story-list-empty")).toHaveTextContent("No stories are ready to start.");
  });

  // --- "Ready to start" filter (client-side, over already-fetched data) ---

  it("toggling the filter hides BLOCKED story rows without re-parameterizing useStories", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({
      data: [
        makeStory({ id: "story-ready", title: "Ready Story", readiness: "READY", readyTaskCount: 1 }),
        makeStory({
          id: "story-blocked",
          title: "Blocked Story",
          readiness: "BLOCKED",
          // A blocked Story cascades to its Tasks, so none of them are startable.
          readyTaskCount: 0,
        }),
      ],
      isLoading: false,
    });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByText("Blocked Story")).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.queryByText("Blocked Story")).not.toBeInTheDocument();
    expect(screen.getByText("Ready Story")).toBeInTheDocument();
    // The filter is purely local — useStories must never be called with anything but the
    // epicId, i.e. toggling never fires a new network request.
    mockUseStories.mock.calls.forEach((call) => expect(call).toEqual(["epic-1"]));
  });

  it("shows filter-specific empty-state copy when the filter yields zero results despite non-empty story data", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({
      data: [makeStory({ readiness: "BLOCKED", readyTaskCount: 0 })],
      isLoading: false,
    });
    renderWithProviders(<EpicDetailPage />);
    const user = userEvent.setup();

    expect(screen.queryByText(/No stories are ready to start/)).not.toBeInTheDocument();

    await user.click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.getByText(/No stories are ready to start/)).toBeInTheDocument();
  });

  it("hides a READY Story whose Tasks are all finished", async () => {
    // The reason this filter reads `readyTaskCount` rather than `readiness`: a Story with no
    // blockers stays READY after its work ships, so filtering on readiness alone would keep
    // offering a completed Story as somewhere to start.
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({
      data: [
        makeStory({
          id: "story-done",
          title: "Finished Story",
          readiness: "READY",
          readyTaskCount: 0,
          progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 },
        }),
      ],
      isLoading: false,
    });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByText("Finished Story")).toBeInTheDocument();

    await userEvent.setup().click(screen.getByTestId("ready-to-start-toggle"));

    expect(screen.queryByText("Finished Story")).not.toBeInTheDocument();
  });

  it("shows priority-specific empty-state copy when only the priority filter yields zero results", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory({ priority: "medium" })], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    expect(screen.queryByText(/No stories match the selected priority/)).not.toBeInTheDocument();

    await user.click(screen.getByTestId("priority-filter-high"));

    expect(screen.getByText(/No stories match the selected priority/)).toBeInTheDocument();
    expect(screen.queryByText(/No stories are ready to start/)).not.toBeInTheDocument();
  });

  it("shows combined-filter empty-state copy when both the ready-to-start and priority filters are active", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({
      data: [makeStory({ priority: "medium", readiness: "BLOCKED", readyTaskCount: 0 })],
      isLoading: false,
    });
    renderWithProviders(<EpicDetailPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByTestId("ready-to-start-toggle"));
    await user.click(screen.getByTestId("priority-filter-high"));

    expect(screen.getByText(/No stories match the current filters/)).toBeInTheDocument();
  });

  // --- Milestone badge & inline assignment ---

  it("renders the milestone badge when the epic has an assigned milestone", () => {
    mockUseMilestones.mockReturnValue({ data: { content: [] } });
    mockUseEpic.mockReturnValue({
      data: makeEpic({ milestone: { id: "m1", name: "Q3 Launch" } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-detail-milestone-badge")).toHaveTextContent("Q3 Launch");
  });

  it("renders no milestone badge when the epic is unassigned", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic({ milestone: null }), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.queryByTestId("epic-detail-milestone-badge")).not.toBeInTheDocument();
  });

  it("scopes the inline Milestone selector's options to the Epic's own software project", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    // makeEpic()'s softwareProject.id is "r1" (see fixture below).
    expect(mockUseMilestones).toHaveBeenCalledWith("r1");
  });

  it("issues an assign PATCH when a milestone is picked from the inline selector", async () => {
    mockUseMilestones.mockReturnValue({ data: { content: [{ id: "m1", name: "Q3 Launch" }] } });
    mockUseEpic.mockReturnValue({ data: makeEpic({ milestone: null }), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByTestId("epic-detail-milestone-select"));
    await user.click(screen.getByText("Q3 Launch"));

    expect(mockAssignMilestoneMutate).toHaveBeenCalledWith({ id: "epic-1", milestoneId: "m1" });
  });

  it("issues an assign PATCH with a null milestoneId when None is picked", async () => {
    mockUseMilestones.mockReturnValue({ data: { content: [{ id: "m1", name: "Q3 Launch" }] } });
    mockUseEpic.mockReturnValue({
      data: makeEpic({ milestone: { id: "m1", name: "Q3 Launch" } }),
      isLoading: false,
    });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.click(screen.getByTestId("epic-detail-milestone-select"));
    await user.click(screen.getByTestId("milestone-option-none"));

    expect(mockAssignMilestoneMutate).toHaveBeenCalledWith({ id: "epic-1", milestoneId: null });
  });

  // --- States, enter and route key ---

  it("a failed load says so with Retry under a heading, never an endless skeleton", async () => {
    const refetch = vi.fn();
    mockUseEpic.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("x"),
      refetch,
    });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByRole("heading", { level: 1, name: "Epic" })).toBeInTheDocument();
    expect(screen.getByTestId("epic-load-error")).toHaveTextContent("Failed to load this Epic.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("a missing Epic says it was not found, under the trail", () => {
    mockUseEpic.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new ApiError(404, null),
      refetch: vi.fn(),
    });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-not-found")).toHaveTextContent("Epic not found");
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toBeInTheDocument();
  });

  it("an id the client refuses reads as not found", () => {
    mockUseEpic.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new RefusedPathError("x"),
      refetch: vi.fn(),
    });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByTestId("epic-not-found")).toBeInTheDocument();
    expect(screen.queryByTestId("epic-load-error")).not.toBeInTheDocument();
  });

  it("loading then loaded keeps one mounted page", () => {
    mockUseEpic.mockReturnValue({ data: undefined, isLoading: true });
    mockUseStories.mockReturnValue({ data: undefined, isLoading: true });
    const { rerender } = renderWithProviders(<EpicDetailPage />);
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    rerender(<EpicDetailPage />);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    expect(screen.getByTestId("epic-detail-title")).toBeInTheDocument();
  });

  it("the page rises: the header at 0, then fields, description, stories and dependencies", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const enter = (el: HTMLElement) => el.style.getPropertyValue("--enter-i");
    expect(enter(screen.getByTestId("epic-detail-properties"))).toBe("1");
    expect(enter(screen.getByTestId("epic-detail-description"))).toBe("2");
    expect(enter(screen.getByTestId("story-list").parentElement!)).toBe("4");
    expect(enter(screen.getByTestId("epic-dependencies-section").parentElement!)).toBe("5");
  });

  it("opening another Epic starts it fresh", async () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory()], isLoading: false });
    const { rerender } = renderWithProviders(<EpicDetailPage />);
    const toggle = screen.getByTestId("ready-to-start-toggle");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    params = { epicId: "epic-2" };
    mockUseEpic.mockReturnValue({ data: makeEpic({ id: "epic-2" }), isLoading: false });
    rerender(<EpicDetailPage />);
    expect(screen.getByTestId("ready-to-start-toggle")).toHaveAttribute("aria-pressed", "false");
  });

  it("a heading in the description sits under the Description h2", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic({ description: "# Scope" }), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    expect(screen.getByRole("heading", { level: 3, name: "Scope" })).toBeInTheDocument();
  });

  it("the description reads as page text, not a capped box", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const description = screen.getByTestId("epic-detail-description");
    expect(description.querySelector('[data-slot="card"]')).toBeNull();
    expect(description.querySelector('[data-slot="markdown-body"]')).not.toBeNull();
  });

  it("the dependencies follow the Stories", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const stories = screen.getByTestId("story-list");
    const deps = screen.getByTestId("epic-dependencies-section");
    expect(stories.compareDocumentPosition(deps) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a Story row's facts sit on one meta line, with no stray dot", () => {
    mockUseEpic.mockReturnValue({ data: makeEpic(), isLoading: false });
    mockUseStories.mockReturnValue({ data: [makeStory({ readiness: null })], isLoading: false });
    renderWithProviders(<EpicDetailPage />);
    const meta = screen.getByTestId("story-item-meta");
    expect(within(meta).getAllByRole("listitem")).toHaveLength(3);
  });
});
