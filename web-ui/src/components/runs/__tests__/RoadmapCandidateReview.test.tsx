import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RoadmapCandidateReview from "@/components/runs/RoadmapCandidateReview";
import type { RoadmapCandidatesDocument } from "@/lib/types";

vi.mock("@/components/runs/RoadmapCandidateBreakdown", () => ({
  default: () => <div data-testid="mock-breakdown" />,
}));
vi.mock("@/components/runs/RoadmapCandidateGraph", () => ({
  default: () => <div data-testid="mock-graph" />,
}));

const doc: RoadmapCandidatesDocument = { milestones: [], epics: [], dependencies: [] };

describe("RoadmapCandidateReview", () => {
  it("shows the graph by default, not the card breakdown", () => {
    renderWithProviders(<RoadmapCandidateReview value={doc} onChange={vi.fn()} />);
    expect(screen.getByTestId("mock-graph")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-breakdown")).not.toBeInTheDocument();
  });

  it("the view switch is one pressed-state track, on the graph by default", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoadmapCandidateReview value={doc} onChange={vi.fn()} />);
    expect(screen.getByRole("group", { name: "Proposal view" })).toBeInTheDocument();
    expect(screen.getByTestId("candidate-view-graph")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("candidate-view-cards")).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByTestId("candidate-view-cards"));
    expect(screen.getByTestId("candidate-view-cards")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("candidate-view-graph")).toHaveAttribute("aria-pressed", "false");
  });

  it("switches to the card breakdown and back", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RoadmapCandidateReview value={doc} onChange={vi.fn()} />);

    await user.click(screen.getByTestId("candidate-view-cards"));
    expect(screen.getByTestId("mock-breakdown")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-graph")).not.toBeInTheDocument();

    await user.click(screen.getByTestId("candidate-view-graph"));
    expect(screen.getByTestId("mock-graph")).toBeInTheDocument();
    expect(screen.queryByTestId("mock-breakdown")).not.toBeInTheDocument();
  });
});
