import { describe, it, expect } from "vitest";
import { screen, within } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunRow from "../RunRow";
import { trimRunName } from "@/lib/inferRunName";
import { STORY_RUN_NAME_PREFIX } from "@/lib/runTitle";
import type { RunSummary } from "@/lib/types";

const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: "abcdef12-3456-7890-abcd-ef1234567890",
    graphTemplateId: "tpl-1",
    templateName: "My Template",
    name: null,
    status: "running",
    startedAt: minutesAgo(5),
    completedAt: null,
    createdAt: minutesAgo(6),
    autopilotId: null,
    softwareProject: null,
    storySpecVersion: null,
    ...overrides,
  };
}

const facts = () =>
  within(screen.getByTestId("run-row-meta"))
    .getAllByRole("listitem")
    .map((li) => li.textContent!.replace("·", "").trim());

describe("RunRow", () => {
  it("a generated story run is titled by its Story, at full length", () => {
    const title = "S".repeat(40);
    const name = trimRunName(STORY_RUN_NAME_PREFIX + title);
    expect(name).not.toContain(title);
    renderWithProviders(
      <RunRow run={makeRun({ name, story: { id: "s1", title, epicId: "e1", epicTitle: "Epic" } })} />,
    );
    expect(screen.getByTestId("run-row-title")).toHaveTextContent(new RegExp(`^${title}$`));
  });

  it("an unnamed run is titled by its template, and the meta does not repeat it", () => {
    renderWithProviders(<RunRow run={makeRun({ name: null })} />);
    expect(screen.getByTestId("run-row-title")).toHaveTextContent("My Template");
    expect(within(screen.getByTestId("run-row-meta")).queryByText("My Template")).not.toBeInTheDocument();
  });

  it("a named run's meta names its template", () => {
    renderWithProviders(<RunRow run={makeRun({ name: "Add dark mode" })} />);
    expect(screen.getByTestId("run-row-title")).toHaveTextContent("Add dark mode");
    expect(within(screen.getByTestId("run-row-meta")).getByText("My Template")).toBeInTheDocument();
  });

  it("the meta reads status · Autopilot · template · project · started", () => {
    renderWithProviders(
      <RunRow
        run={makeRun({
          name: "Add dark mode",
          autopilotId: "ap-1",
          softwareProject: { id: "p1", type: "git_repo", name: "backend-api" },
        })}
      />,
    );
    expect(facts()).toEqual(["running", "Autopilot", "My Template", "backend-api", "started 5 minutes ago"]);
  });

  it("a run not yet started says when it was created", () => {
    renderWithProviders(<RunRow run={makeRun({ startedAt: null, createdAt: minutesAgo(120) })} />);
    expect(facts()).toEqual(["running", "created about 2 hours ago"]);
  });

  it("the row's title is the link to its run", () => {
    renderWithProviders(<RunRow run={makeRun({ name: "Add dark mode" })} />);
    const row = screen.getByTestId("run-row");
    expect(row).toHaveAttribute("data-run-id", "abcdef12-3456-7890-abcd-ef1234567890");
    expect(row).toHaveAttribute("data-slot", "list-row");
    expect(screen.getByTestId("run-row-title").closest("a")).toHaveAttribute(
      "href",
      "/runs/abcdef12-3456-7890-abcd-ef1234567890",
    );
  });

  it("a run a person started carries no Autopilot fact and no stray dot", () => {
    renderWithProviders(<RunRow run={makeRun({ name: "Add dark mode", autopilotId: null })} />);
    const meta = screen.getByTestId("run-row-meta");
    expect(within(meta).queryByTestId("autopilot-run-badge")).not.toBeInTheDocument();
    expect(facts()).toEqual(["running", "My Template", "started 5 minutes ago"]);
    expect(meta.querySelectorAll('[data-slot="meta-line-dot"]')).toHaveLength(2);
  });
});
