import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import RoadmapGraphPanelEmpty from "@/components/roadmap/RoadmapGraphPanelEmpty";
import type { StoryResponse, TaskResponse } from "@/lib/types";

const blockedStory = { id: "s1", epicId: "e1", title: "Dark theme toggle", readiness: "BLOCKED" } as StoryResponse;
const freeTask = { id: "t1", storyId: "s2", title: "Wire context", readiness: "READY" } as TaskResponse;

describe("RoadmapGraphPanelEmpty", () => {
  it("lists the blocked items, and choosing one selects it", async () => {
    const onSelect = vi.fn();
    render(<RoadmapGraphPanelEmpty snapshot={{ stories: [blockedStory], tasks: [freeTask] }} onSelect={onSelect} />);
    const items = screen.getAllByTestId("roadmap-graph-panel-empty-item");
    expect(items).toHaveLength(1);
    await userEvent.setup().click(items[0]);
    expect(onSelect).toHaveBeenCalledWith("s1");
  });

  it("says when nothing in the Epic is blocked", () => {
    render(<RoadmapGraphPanelEmpty snapshot={{ stories: [], tasks: [freeTask] }} onSelect={vi.fn()} />);
    expect(screen.getByTestId("roadmap-graph-panel-nothing-blocked")).toHaveTextContent(
      "Nothing in this Epic is blocked.",
    );
    expect(screen.queryByTestId("roadmap-graph-panel-blocked")).toBeNull();
  });

  it("names the empty panel for assistive tech", () => {
    render(<RoadmapGraphPanelEmpty snapshot={{ stories: [], tasks: [] }} onSelect={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 2, name: "Item details" })).toBeInTheDocument();
  });
});
