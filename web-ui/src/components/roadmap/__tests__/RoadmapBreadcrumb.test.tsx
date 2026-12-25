import { describe, it, expect } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RoadmapBreadcrumb from "../RoadmapBreadcrumb";

const FULL_TASK = {
  id: "task-1",
  title: "Add dark mode",
  epicId: "epic-1",
  epicTitle: "UI Overhaul",
  storyId: "story-1",
  storyTitle: "Theming",
};

describe("RoadmapBreadcrumb", () => {
  it("inline: renders three segments with correct hrefs under a nav named Roadmap", () => {
    renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} variant="inline" />);

    expect(screen.getByRole("navigation", { name: "Roadmap" })).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveAttribute("href", "/roadmap/epics/epic-1");
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveAttribute(
      "href",
      "/roadmap/epics/epic-1/stories/story-1",
    );
    expect(screen.getByTestId("roadmap-breadcrumb-task")).toHaveAttribute("href", "/tasks/task-1");
  });

  it("inline: hovering the epic segment shows its full title in a tooltip", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} variant="inline" />);

    await user.hover(screen.getByTestId("roadmap-breadcrumb-epic"));

    await waitFor(() => {
      expect(screen.getByText("Epic · UI Overhaul")).toBeInTheDocument();
    });
  });

  it("inline: epic without a resolvable story renders two segments", () => {
    renderWithProviders(
      <RoadmapBreadcrumb
        task={{ ...FULL_TASK, storyId: null, storyTitle: null }}
        variant="inline"
      />,
    );

    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-story")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-task")).toBeInTheDocument();
  });

  it("inline: no epic renders the task segment alone", () => {
    renderWithProviders(
      <RoadmapBreadcrumb
        task={{ ...FULL_TASK, epicId: null, epicTitle: null, storyId: null, storyTitle: null }}
        variant="inline"
      />,
    );

    expect(screen.queryByTestId("roadmap-breadcrumb-epic")).not.toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-story")).not.toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-task")).toHaveTextContent("Add dark mode");
  });

  it("stacked: shows the Epic/Story/Task labels and full titles", () => {
    renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} variant="stacked" />);

    expect(screen.getByText("Epic")).toBeInTheDocument();
    expect(screen.getByText("Story")).toBeInTheDocument();
    expect(screen.getByText("Task")).toBeInTheDocument();
    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveTextContent("UI Overhaul");
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveTextContent("Theming");
    expect(screen.getByTestId("roadmap-breadcrumb-task")).toHaveTextContent("Add dark mode");
  });

  it("carries a data-variant attribute matching the rendered variant", () => {
    const { rerender } = renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} variant="inline" />);
    expect(screen.getByTestId("roadmap-breadcrumb")).toHaveAttribute("data-variant", "inline");

    rerender(<RoadmapBreadcrumb task={FULL_TASK} variant="stacked" />);
    expect(screen.getByTestId("roadmap-breadcrumb")).toHaveAttribute("data-variant", "stacked");
  });

  it("renders Epic > Story when given a Story", () => {
    renderWithProviders(
      <RoadmapBreadcrumb story={{ id: "s1", title: "S", epicId: "e1", epicTitle: "E" }} variant="inline" />,
    );
    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveAttribute("href", "/roadmap/epics/e1");
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveAttribute(
      "href",
      "/roadmap/epics/e1/stories/s1",
    );
    expect(screen.queryByTestId("roadmap-breadcrumb-task")).toBeNull();
  });

  it("a lead crumb comes first, with a chevron after it", () => {
    const { container } = renderWithProviders(
      <RoadmapBreadcrumb
        lead={<span data-testid="the-lead">Project</span>}
        task={FULL_TASK}
        variant="inline"
      />,
    );

    const items = container.querySelectorAll("ol > li");
    expect(items[0]).toContainElement(screen.getByTestId("the-lead"));
    expect(items[0].querySelector("svg")).toBeNull();
    expect(items[1].querySelector("svg")).not.toBeNull();
    expect(items[1]).toContainElement(screen.getByTestId("roadmap-breadcrumb-epic"));
  });

  it("leaf=level shows the level word and keeps the title in the tooltip and the test id", async () => {
    const user = userEvent.setup();
    renderWithProviders(
      <RoadmapBreadcrumb
        story={{ id: "s1", title: "Theming", epicId: "e1", epicTitle: "E" }}
        variant="inline"
        leaf="level"
      />,
    );

    const leaf = screen.getByTestId("roadmap-breadcrumb-story");
    expect(leaf).toHaveTextContent("Story");
    expect(leaf).not.toHaveTextContent("Theming");
    await user.hover(leaf);
    await waitFor(() => expect(screen.getByText("Story · Theming")).toBeInTheDocument());
  });

  it("a lead alone renders without a Story or Task", () => {
    renderWithProviders(
      <RoadmapBreadcrumb lead={<span data-testid="the-lead">Project</span>} variant="inline" />,
    );

    expect(screen.getByTestId("the-lead")).toBeInTheDocument();
    expect(screen.queryByTestId("roadmap-breadcrumb-epic")).toBeNull();
    expect(screen.queryByTestId("roadmap-breadcrumb-task")).toBeNull();
  });

  it("inline: a non-leaf segment keeps a minimum width so a long leaf cannot squeeze it to its icon", () => {
    renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} variant="inline" />);

    expect(screen.getByTestId("roadmap-breadcrumb-epic").closest("li")).toHaveClass("min-w-16");
    expect(screen.getByTestId("roadmap-breadcrumb-story").closest("li")).toHaveClass("min-w-16");
    expect(screen.getByTestId("roadmap-breadcrumb-task").closest("li")).toHaveClass("min-w-0");
  });

  it("a detail page's trail starts at the Roadmap and names its Epic", () => {
    const { container } = renderWithProviders(
      <RoadmapBreadcrumb root epic={{ id: "e1", title: "Dark mode" }} variant="inline" />,
    );

    const nav = screen.getByRole("navigation", { name: "Roadmap" });
    const roadmap = screen.getByTestId("roadmap-breadcrumb-roadmap");
    const epic = screen.getByTestId("roadmap-breadcrumb-epic");
    expect(nav).toContainElement(roadmap);
    expect(nav).toContainElement(epic);
    expect(roadmap).toHaveAttribute("href", "/roadmap");
    expect(roadmap).toHaveTextContent("Roadmap");
    expect(epic).toHaveAttribute("href", "/roadmap/epics/e1");
    expect(epic).toHaveTextContent("Dark mode");
    expect(container.querySelectorAll("svg.lucide-chevron-right")).toHaveLength(1);
  });

  it("the Roadmap crumb alone is an Epic page's trail", () => {
    const { container } = renderWithProviders(<RoadmapBreadcrumb root variant="inline" />);

    expect(container.querySelectorAll("ol > li")).toHaveLength(1);
    expect(screen.getByTestId("roadmap-breadcrumb-roadmap")).toHaveTextContent("Roadmap");
    expect(container.querySelector("svg.lucide-chevron-right")).toBeNull();
  });

  it("a Task page's trail ends at its Story", () => {
    const { container } = renderWithProviders(
      <RoadmapBreadcrumb
        root
        story={{ id: "s1", title: "Theming", epicId: "e1", epicTitle: "Dark mode" }}
        variant="inline"
      />,
    );

    const items = container.querySelectorAll("ol > li");
    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveAttribute("href", "/roadmap/epics/e1");
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveAttribute("href", "/roadmap/epics/e1/stories/s1");
    expect(items[items.length - 1]).toContainElement(screen.getByTestId("roadmap-breadcrumb-story"));
    expect(container.querySelectorAll("svg.lucide-chevron-right")).toHaveLength(2);
  });

  it("a lone crumb shrinks fully, and a leaf beside others shrinks last", () => {
    const { unmount } = renderWithProviders(
      <RoadmapBreadcrumb root epic={{ id: "e1", title: "Dark mode" }} variant="inline" />,
    );
    const lone = screen.getByTestId("roadmap-breadcrumb-epic").closest("li")!;
    expect(lone).toHaveClass("shrink");
    expect(lone).not.toHaveClass("shrink-[0.25]");
    unmount();
    renderWithProviders(<RoadmapBreadcrumb task={FULL_TASK} lead={<span>web</span>} variant="inline" />);
    // The leaf keeps a factor of 1, so once its ancestors reach their floor it still absorbs the
    // whole overflow; the others shrink faster in the same ratios.
    const leaf = screen.getByTestId("roadmap-breadcrumb-task").closest("li")!;
    expect(leaf).toHaveClass("shrink");
    expect(leaf).not.toHaveClass("shrink-[0.25]");
    expect(screen.getByTestId("roadmap-breadcrumb-epic").closest("li")).toHaveClass("shrink-4");
    expect(screen.getByTestId("roadmap-breadcrumb-story").closest("li")).toHaveClass("shrink-4");
    expect(screen.getByText("web").closest("li")).toHaveClass("shrink-2");
  });

  it("a project lead beside a lone crumb shrinks twice as fast as it (guard: the run header's no-Epic trail)", () => {
    renderWithProviders(
      <RoadmapBreadcrumb
        task={{ ...FULL_TASK, epicId: null, epicTitle: null, storyId: null, storyTitle: null }}
        lead={<span>web</span>}
        variant="inline"
      />,
    );
    expect(screen.getByTestId("roadmap-breadcrumb-task").closest("li")).toHaveClass("shrink");
    expect(screen.getByText("web").closest("li")).toHaveClass("shrink-2");
  });

  it("the Roadmap crumb never shrinks beside a long trail", () => {
    renderWithProviders(
      <RoadmapBreadcrumb root epic={{ id: "e1", title: "Dark mode" }} variant="inline" />,
    );

    expect(screen.getByTestId("roadmap-breadcrumb-roadmap").closest("li")).toHaveClass("shrink-0");
  });
});
