import { describe, it, expect } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import TaskRunHistoryList from "@/components/roadmap/TaskRunHistoryList";
import { trimRunName } from "@/lib/inferRunName";
import { STORY_RUN_NAME_PREFIX } from "@/lib/runTitle";
import type { RunSummary } from "@/lib/types";

function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Task Delivery",
    name: null,
    status: "running",
    startedAt: null,
    completedAt: null,
    createdAt: "2026-10-01T00:00:00Z",
    autopilotId: null,
    softwareProject: null,
    storySpecVersion: null,
    ...overrides,
  };
}

describe("TaskRunHistoryList", () => {
  it("a story run with a generated name shows the Story's title", () => {
    const title = "Checkout redesign for returning customers";
    const name = trimRunName(STORY_RUN_NAME_PREFIX + title);
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun({ name, templateName: "Story Run", story: { id: "s1", title, epicId: "e1", epicTitle: "E" } })]}
        isLoading={false}
      />
    );

    expect(screen.getByRole("link", { name: title })).toHaveAttribute("href", "/runs/run-1");
  });

  it("names the Story spec version each run planned against", () => {
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun({ id: "run-2", storySpecVersion: 3 }), makeRun({ id: "run-1", storySpecVersion: 2 })]}
        isLoading={false}
      />
    );

    const versions = screen.getAllByTestId("task-run-history-spec-version").map((el) => el.textContent);
    expect(versions).toEqual(["planned against spec v3", "planned against spec v2"]);
  });

  it("names no spec version for a run that planned against none", () => {
    renderWithProviders(
      <TaskRunHistoryList runs={[makeRun({ templateName: "Feature Development" })]} isLoading={false} />
    );

    expect(screen.getByTestId("task-run-history-item")).toHaveTextContent("Feature Development");
    const item = screen.getByTestId("task-run-history-item");
    expect(item.tagName).toBe("LI");
    expect(item).toHaveAttribute("data-slot", "list-row");
    expect(item.parentElement!.className).not.toMatch(/border|divide-y/);
    expect(screen.queryByTestId("task-run-history-spec-version")).not.toBeInTheDocument();
  });
});
