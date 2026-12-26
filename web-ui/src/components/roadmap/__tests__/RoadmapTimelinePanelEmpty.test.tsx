import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RoadmapTimelinePanelEmpty from "@/components/roadmap/RoadmapTimelinePanelEmpty";
import type { RoadmapTimelineResponse, TimelineEpicSummary, TimelineStorySummary } from "@/lib/types";

function story(id: string, over: Partial<TimelineStorySummary> = {}): TimelineStorySummary {
  return {
    id,
    epicId: "epic-1",
    title: `Story ${id}`,
    stage: "backlog",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    readiness: "READY",
    stalled: false,
    ...over,
  };
}

function epic(id: string, over: Partial<TimelineEpicSummary> = {}): TimelineEpicSummary {
  return {
    id,
    title: `Epic ${id}`,
    stage: "in_progress",
    priority: "medium",
    createdAt: "2026-04-01T00:00:00Z",
    updatedAt: "2026-04-01T00:00:00Z",
    stories: [],
    stalled: false,
    milestone: null,
    ...over,
  };
}

describe("RoadmapTimelinePanelEmpty", () => {
  it("lists the blocked and stalled items, and choosing one focuses it", async () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        epic("epic-1", { stories: [story("story-1", { readiness: "BLOCKED" })] }),
        epic("epic-2", { stalled: true }),
      ],
    };
    const onFocus = vi.fn();
    render(<RoadmapTimelinePanelEmpty data={data} onFocus={onFocus} />);
    const user = userEvent.setup();

    const blocked = within(screen.getByTestId("roadmap-timeline-panel-blocked"));
    await user.click(blocked.getByTestId("roadmap-timeline-panel-empty-item"));
    expect(onFocus).toHaveBeenCalledWith("epic-1", "story-1");

    const stalled = within(screen.getByTestId("roadmap-timeline-panel-stalled"));
    await user.click(stalled.getByTestId("roadmap-timeline-panel-empty-item"));
    expect(onFocus).toHaveBeenLastCalledWith("epic-2");
  });

  it("says where a Story sits, and an Epic's own entry names no context", () => {
    const data: RoadmapTimelineResponse = {
      epics: [
        epic("epic-1", { stories: [story("story-1", { readiness: "BLOCKED" })] }),
        epic("epic-2", { stalled: true }),
      ],
    };
    render(<RoadmapTimelinePanelEmpty data={data} onFocus={vi.fn()} />);
    const [blockedRow] = within(screen.getByTestId("roadmap-timeline-panel-blocked")).getAllByTestId(
      "roadmap-timeline-panel-empty-item",
    );
    expect(blockedRow.textContent).toBe("Story story-1 Epic epic-1");
    const [stalledRow] = within(screen.getByTestId("roadmap-timeline-panel-stalled")).getAllByTestId(
      "roadmap-timeline-panel-empty-item",
    );
    expect(stalledRow.textContent).toBe("Epic epic-2");
  });

  it("says when nothing is blocked or stalled", () => {
    render(<RoadmapTimelinePanelEmpty data={{ epics: [epic("epic-1")] }} onFocus={vi.fn()} />);
    expect(screen.getByTestId("roadmap-timeline-panel-nothing")).toHaveTextContent(
      "Nothing on the roadmap is blocked or stalled.",
    );
    expect(screen.queryByTestId("roadmap-timeline-panel-blocked")).toBeNull();
  });

  it("names the empty panel", () => {
    render(<RoadmapTimelinePanelEmpty data={{ epics: [] }} onFocus={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 2, name: "Item details" })).toBeInTheDocument();
  });
});
