import { describe, it, expect, vi } from "vitest";
import { screen, within } from "@testing-library/react";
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
  it("a story run with a generated name is titled by its Story, and the title is its run's link", () => {
    const title = "Checkout redesign for returning customers";
    const name = trimRunName(STORY_RUN_NAME_PREFIX + title);
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun({ name, templateName: "Story Run", story: { id: "s1", title, epicId: "e1", epicTitle: "E" } })]}
        isLoading={false}
      />
    );

    const heading = screen.getByTestId("task-run-history-title");
    expect(heading).toHaveTextContent(title);
    expect(heading.closest("a")).toHaveAttribute("href", "/runs/run-1");
  });

  it("a row says its status in words beside the run's facts", () => {
    renderWithProviders(
      <TaskRunHistoryList runs={[makeRun({ status: "awaiting_human" })]} isLoading={false} />
    );

    const status = screen.getByTestId("task-run-history-status");
    expect(status).toHaveTextContent("awaiting human");
    expect(screen.getByTestId("task-run-history-meta")).toContainElement(status);
  });

  it("a row repeats neither the Task's project nor an icon", () => {
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun({ softwareProject: { id: "p1", name: "Storefront" } as RunSummary["softwareProject"] })]}
        isLoading={false}
      />
    );

    const item = screen.getByTestId("task-run-history-item");
    expect(item).not.toHaveTextContent("Storefront");
    expect(item.querySelector("svg.lucide-external-link")).toBeNull();
  });

  it("a started run says when it started; one not started, when it was created", () => {
    renderWithProviders(
      <TaskRunHistoryList
        runs={[
          makeRun({ id: "run-2", startedAt: "2026-10-02T00:00:00Z" }),
          makeRun({ id: "run-1", startedAt: null }),
        ]}
        isLoading={false}
      />
    );

    const [started, created] = screen.getAllByTestId("task-run-history-meta");
    expect(started).toHaveTextContent(/started .* ago/);
    expect(created).toHaveTextContent(/created .* ago/);
  });

  it("a run with no spec version leaves no stray dot (guard: MetaLine drops an absent item)", () => {
    renderWithProviders(<TaskRunHistoryList runs={[makeRun()]} isLoading={false} />);

    const meta = screen.getByTestId("task-run-history-meta");
    expect(within(meta).getAllByRole("listitem")).toHaveLength(2);
  });

  it("names the Autopilot and the template only when each adds something", () => {
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun({ name: "Fix the cart", autopilotId: "ap-1", templateName: "Task Delivery" })]}
        isLoading={false}
      />
    );

    const meta = screen.getByTestId("task-run-history-meta");
    expect(within(meta).getByTestId("autopilot-run-badge")).toBeInTheDocument();
    expect(meta).toHaveTextContent("Task Delivery");
  });

  it("pagination sits under the rows only when the server has more than one page", () => {
    const { rerender } = renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun()]}
        isLoading={false}
        page={{ number: 0, totalPages: 2 }}
        onPageChange={vi.fn()}
      />
    );
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();

    rerender(
      <TaskRunHistoryList
        runs={[makeRun()]}
        isLoading={false}
        page={{ number: 0, totalPages: 1 }}
        onPageChange={vi.fn()}
      />
    );
    expect(screen.queryByText(/Page 1 of/)).toBeNull();
  });

  it("a list that shrinks under its page moves back to its last page", () => {
    const onPageChange = vi.fn();
    renderWithProviders(
      <TaskRunHistoryList
        runs={[makeRun()]}
        isLoading={false}
        page={{ number: 1, totalPages: 1 }}
        onPageChange={onPageChange}
      />
    );

    expect(onPageChange).toHaveBeenCalledWith(0);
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
