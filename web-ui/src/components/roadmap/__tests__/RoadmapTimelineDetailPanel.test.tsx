import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RoadmapTimelineDetailPanel from "../RoadmapTimelineDetailPanel";
import type { TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    getPage: vi.fn().mockResolvedValue({ content: [], totalElements: 0, totalPages: 0, number: 0 }),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

import { api } from "@/lib/api";

const mockApi = api as unknown as { get: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.clearAllMocks();
});

function makeStory(overrides: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id: "story-1",
    epicId: "epic-1",
    title: "Add refund flow",
    stage: "in_progress",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readiness: "READY",
    stalled: false,
    ...overrides,
  };
}

function makeEpic(overrides: Partial<TimelineEpicSummary> = {}): TimelineEpicSummary {
  return {
    id: "epic-1",
    title: "Payments Overhaul",
    stage: "in_progress",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    stories: [],
    stalled: false,
    milestone: null,
    ...overrides,
  };
}

describe("RoadmapTimelineDetailPanel", () => {
  it("renders a Story's title, stage and parent Epic link", () => {
    const epic = makeEpic();
    const story = makeStory();
    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} story={story} />);

    expect(screen.getByTestId("roadmap-timeline-detail-panel")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Add refund flow");
    const parent = screen.getByTestId("roadmap-timeline-detail-parent");
    expect(parent).toHaveTextContent("Payments Overhaul");
    expect(within(parent).getByTestId("roadmap-breadcrumb-epic")).toHaveAttribute("href", "/roadmap/epics/epic-1");
  });

  it("the panel draws no close control of its own", () => {
    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory()} />);

    const panel = screen.getByTestId("roadmap-timeline-detail-panel");
    expect(panel.querySelector('[data-testid="roadmap-timeline-detail-close"]')).toBeNull();
    expect(within(panel).queryByRole("button", { name: /close/i })).not.toBeInTheDocument();
    expect(panel).not.toHaveClass("relative");
  });

  it("fetches and renders the blocking chain for a BLOCKED Story", async () => {
    const epic = makeEpic();
    const story = makeStory({ readiness: "BLOCKED" });
    mockApi.get.mockResolvedValue({
      itemType: "story",
      itemId: story.id,
      title: story.title,
      status: "in_progress",
      readiness: "BLOCKED",
      blockedBy: [
        { itemType: "story", itemId: "story-2", title: "Upstream blocker", status: "in_progress", blockedBy: [] },
      ],
      truncated: false,
    });

    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} story={story} />);

    expect(await screen.findByTestId("roadmap-blocking-chain")).toBeInTheDocument();
    expect(mockApi.get).toHaveBeenCalledWith(`/stories/${story.id}/blocking-chain`);
  });

  it("says the blocking chain failed to load for a BLOCKED Story, and retries", async () => {
    const epic = makeEpic();
    const story = makeStory({ readiness: "BLOCKED" });
    mockApi.get.mockRejectedValue(new Error("boom"));

    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} story={story} />);

    const error = await screen.findByTestId("roadmap-blocking-chain-error");
    expect(error).toHaveTextContent("Failed to load the blocking chain.");
    await userEvent.setup().click(screen.getByRole("button", { name: "Retry" }));
    expect(mockApi.get).toHaveBeenCalledTimes(2);
  });

  it("renders no blocker section and issues no fetch for a READY Story", () => {
    const epic = makeEpic();
    const story = makeStory({ readiness: "READY" });
    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} story={story} />);

    expect(screen.queryByTestId("roadmap-blocking-chain")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-blocking-chain-loading")).not.toBeInTheDocument();
    expect(mockApi.get).not.toHaveBeenCalled();
  });

  it("renders the Epic story rollup and never fetches when only the Epic is focused", () => {
    const epic = makeEpic({
      stories: [
        makeStory({ id: "s1", readiness: "BLOCKED", stalled: false }),
        makeStory({ id: "s2", readiness: "READY", stalled: true }),
        makeStory({ id: "s3", readiness: "READY", stalled: false }),
      ],
    });
    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} />);

    expect(screen.getByTestId("roadmap-timeline-detail-title")).toHaveTextContent("Payments Overhaul");
    expect(screen.queryByTestId("roadmap-timeline-detail-parent")).not.toBeInTheDocument();
    const rollup = screen.getByTestId("roadmap-timeline-detail-rollup");
    expect(rollup).toHaveTextContent("3 Stories");
    expect(rollup).toHaveTextContent("1 blocked, 1 stalled");
    expect(rollup.textContent).toBe("3 Stories, 1 blocked, 1 stalled");
    expect(rollup.closest("li")?.parentElement).toBe(screen.getByTestId("roadmap-timeline-detail-stage"));
    expect(mockApi.get).not.toHaveBeenCalled();
  });

  it("surfaces the truncated note when the blocking chain response is truncated", async () => {
    const epic = makeEpic();
    const story = makeStory({ readiness: "BLOCKED" });
    mockApi.get.mockResolvedValue({
      itemType: "story",
      itemId: story.id,
      title: story.title,
      status: "in_progress",
      readiness: "BLOCKED",
      blockedBy: [
        { itemType: "story", itemId: "story-2", title: "Upstream blocker", status: "in_progress", blockedBy: [] },
      ],
      truncated: true,
    });

    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} story={story} />);

    expect(await screen.findByTestId("roadmap-blocking-chain-truncated")).toBeInTheDocument();
  });

  it("an Epic names its Milestone in its fields", () => {
    const epic = makeEpic({ milestone: { id: "m1", name: "Q3 Launch" } });
    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} />);
    const milestone = screen.getByTestId("roadmap-timeline-detail-milestone");
    expect(milestone).toHaveTextContent("Q3 Launch");
    expect(screen.getByTestId("roadmap-timeline-detail-properties")).toContainElement(milestone);
  });

  it("shows no Milestone field for an Epic without one, or for a Story", () => {
    const { unmount } = renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} />);
    expect(screen.queryByTestId("roadmap-timeline-detail-milestone")).toBeNull();
    unmount();
    renderWithProviders(
      <RoadmapTimelineDetailPanel
        epic={makeEpic({ milestone: { id: "m1", name: "Q3 Launch" } })}
        story={makeStory()}
      />,
    );
    expect(screen.queryByTestId("roadmap-timeline-detail-milestone")).toBeNull();
  });

  it("the item's priority is a field", () => {
    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory()} />);
    const badge = screen.getByTestId("roadmap-timeline-detail-priority-badge");
    expect(badge).toHaveTextContent("Medium");
    expect(screen.getByTestId("roadmap-timeline-detail-properties")).toContainElement(badge);
  });

  it("state and the created date sit on one meta line", () => {
    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory()} />);
    const line = screen.getByTestId("roadmap-timeline-detail-stage");
    expect(line).toHaveAttribute("data-slot", "meta-line");
    expect(line).toHaveTextContent("in progress");
    const time = line.querySelector("time");
    expect(time).toHaveAttribute("datetime", "2026-04-01T00:00:00Z");
    expect(time?.textContent).toMatch(/^created /);
  });

  it("an Epic lists its blocked and stalled Stories, and choosing one focuses it", async () => {
    const onFocus = vi.fn();
    const epic = makeEpic({
      stories: [
        makeStory({ id: "s1", title: "Blocked one", readiness: "BLOCKED" }),
        makeStory({ id: "s2", title: "Stalled one", stalled: true }),
        makeStory({ id: "s3", title: "Fine" }),
      ],
    });
    renderWithProviders(<RoadmapTimelineDetailPanel epic={epic} onFocus={onFocus} />);
    const user = userEvent.setup();
    const blocked = within(screen.getByTestId("roadmap-timeline-detail-blocked"));
    await user.click(blocked.getByTestId("roadmap-timeline-detail-story-item"));
    expect(onFocus).toHaveBeenCalledWith("epic-1", "s1");
    const stalled = within(screen.getByTestId("roadmap-timeline-detail-stalled"));
    await user.click(stalled.getByTestId("roadmap-timeline-detail-story-item"));
    expect(onFocus).toHaveBeenLastCalledWith("epic-1", "s2");
  });

  it("a Story lists no Stories", () => {
    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory({ readiness: "BLOCKED" })} />);
    expect(screen.queryByTestId("roadmap-timeline-detail-blocked")).toBeNull();
  });

  it("ends the panel with a link to the item's page", () => {
    const { unmount } = renderWithProviders(
      <RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory()} />,
    );
    const storyLink = screen.getByRole("link", { name: "Open the Story" });
    expect(storyLink).toHaveAttribute("href", "/roadmap/epics/epic-1/stories/story-1");
    expect(storyLink).toHaveAttribute("data-testid", "roadmap-timeline-detail-open-link");
    expect(screen.getByTestId("roadmap-timeline-detail-panel").lastElementChild).toBe(storyLink);
    unmount();

    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} />);
    expect(screen.getByRole("link", { name: "Open the Epic" })).toHaveAttribute("href", "/roadmap/epics/epic-1");
  });

  it("the title is the panel's h2 at the panel size", () => {
    renderWithProviders(<RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory()} />);
    const title = screen.getByRole("heading", { level: 2 });
    expect(title).toHaveClass("text-base");
    expect(title).toHaveClass("font-[650]");
  });

  it("a BLOCKED Story's chain section has one heading (guard: the shared section)", async () => {
    mockApi.get.mockResolvedValue({
      itemType: "story",
      itemId: "story-1",
      title: "x",
      status: "in_progress",
      readiness: "BLOCKED",
      blockedBy: [{ itemType: "story", itemId: "s2", title: "Upstream", status: "in_progress", blockedBy: [] }],
      truncated: false,
    });
    renderWithProviders(
      <RoadmapTimelineDetailPanel epic={makeEpic()} story={makeStory({ readiness: "BLOCKED" })} />,
    );
    const section = await screen.findByTestId("roadmap-blocking-chain");
    expect(within(section).getAllByRole("heading", { name: "Blocking chain" })).toHaveLength(1);
  });
});
