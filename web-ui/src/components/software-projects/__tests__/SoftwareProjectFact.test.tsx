import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithProviders } from "@/__tests__/test-utils";
import { SoftwareProjectFact } from "../SoftwareProjectFact";

describe("SoftwareProjectFact", () => {
  it("names the project beside its type's icon, and truncates a long name", () => {
    renderWithProviders(
      <>
        <SoftwareProjectFact project={{ id: "r", type: "git_repo", name: "backend-api" }} data-testid="repo" />
        <SoftwareProjectFact
          project={{ id: "g", type: "repo_group", name: "x".repeat(80) }}
          data-testid="group"
        />
      </>,
    );
    const repo = screen.getByTestId("repo");
    expect(repo.querySelector("svg.lucide-git-branch")).not.toBeNull();
    expect(repo).toHaveTextContent("backend-api");
    const group = screen.getByTestId("group");
    expect(group.querySelector("svg.lucide-layers")).not.toBeNull();
    expect(group).toHaveClass("min-w-0");
    expect(screen.getByText("x".repeat(80))).toHaveClass("truncate");
    expect(group.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("is capped at its container's width, so a long name truncates in a block too", () => {
    renderWithProviders(
      <dd>
        <SoftwareProjectFact project={{ id: "r", type: "git_repo", name: "x".repeat(80) }} data-testid="repo" />
      </dd>,
    );
    expect(screen.getByTestId("repo")).toHaveClass("max-w-full");
  });
});
