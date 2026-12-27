import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import ReviewHistory from "../ReviewHistory";

vi.mock("@/hooks/useRuns", () => ({
  useReviewHistory: vi.fn(),
}));

import { useReviewHistory } from "@/hooks/useRuns";

const mockUseReviewHistory = useReviewHistory as ReturnType<typeof vi.fn>;

/** Helper to create a review entry with sensible defaults. */
function makeReview(overrides: Record<string, unknown> = {}) {
  return {
    id: "r1",
    loopGroup: "lg-1",
    iteration: 1,
    reviewerType: "human",
    decision: "approved",
    result: null,
    status: "completed",
    artifactRefs: "",
    nodeLabel: null,
    timestamp: "2026-03-01T10:30:00Z",
    ...overrides,
  };
}

describe("ReviewHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when loopGroup is null", () => {
    mockUseReviewHistory.mockReturnValue({ data: undefined, isLoading: false });
    const { container } = renderWithProviders(
      <ReviewHistory runId="run-1" loopGroup={null} />
    );

    expect(container.innerHTML).toBe("");
  });

  it("shows loading state", () => {
    mockUseReviewHistory.mockReturnValue({ data: undefined, isLoading: true });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Loading review history...")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveClass("justify-center");
  });

  it("a failed load shows Retry under the heading, and Retry refetches", async () => {
    const user = userEvent.setup();
    const refetch = vi.fn().mockResolvedValue(undefined);
    mockUseReviewHistory.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByRole("heading", { level: 3, name: /Review History/ })).toBeInTheDocument();
    expect(screen.getByText("Failed to load review history.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it("the timeline dot rings in the panel's tone", () => {
    mockUseReviewHistory.mockReturnValue({ data: [makeReview()], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const dot = screen.getByText("Iteration 1").closest(".border-l")?.querySelector(".rounded-full");
    expect(dot).toHaveClass("size-2", "border-popover");
    expect(dot?.className).not.toContain("border-background");
  });

  it("the section heading is an h3", () => {
    mockUseReviewHistory.mockReturnValue({ data: [makeReview()], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);
    expect(screen.getByRole("heading", { level: 3, name: /Review History/ })).toBeInTheDocument();
  });

  it("shows empty state when no reviews exist", () => {
    mockUseReviewHistory.mockReturnValue({ data: [], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("No prior reviews for this loop group.")).toBeInTheDocument();
  });

  const TWO_REVIEWS = [
    makeReview({
      id: "r1",
      iteration: 1,
      decision: "rejected",
      nodeLabel: "human_review",
      timestamp: "2026-03-01T10:30:00Z",
    }),
    makeReview({
      id: "r2",
      iteration: 2,
      decision: "approved",
      nodeLabel: "human_review",
      timestamp: "2026-03-01T11:00:00Z",
    }),
  ];

  it("renders the entry with iteration, node label, decision, and timestamp", () => {
    mockUseReviewHistory.mockReturnValue({ data: [TWO_REVIEWS[1]], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Review History (1)")).toBeInTheDocument();
    expect(screen.getByText("Iteration 2")).toBeInTheDocument();
    expect(screen.getByText("approved")).toBeInTheDocument();
    expect(screen.getByText("human_review")).toBeInTheDocument();
  });

  it("opens on the latest review, with the earlier ones behind Show N earlier reviews", async () => {
    const user = userEvent.setup();
    // The newest is listed first here: the latest is read by timestamp, not by position.
    mockUseReviewHistory.mockReturnValue({ data: [TWO_REVIEWS[1], TWO_REVIEWS[0]], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Review History (2)")).toBeInTheDocument();
    expect(screen.getByText("Iteration 2")).toBeInTheDocument();
    expect(screen.queryByText("Iteration 1")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Show 1 earlier review" }));
    expect(screen.getByText("Iteration 1")).toBeInTheDocument();
    expect(screen.getByText("Iteration 2")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /earlier review/ })).toBeNull();
  });

  it("revealing the earlier reviews keeps the latest on top, newest first, and focuses the first one revealed", async () => {
    const user = userEvent.setup();
    const history = [1, 2, 3].map((n) =>
      makeReview({ id: `r${n}`, iteration: n, timestamp: `2026-03-01T1${n}:00:00Z` }),
    );
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    await user.click(screen.getByRole("button", { name: "Show 2 earlier reviews" }));

    const entries = screen.getAllByTestId("review-history-entry");
    expect(entries.map((e) => e.textContent?.match(/Iteration \d/)?.[0])).toEqual([
      "Iteration 3",
      "Iteration 2",
      "Iteration 1",
    ]);
    expect(entries[1]).toHaveFocus();
  });

  it("an entry with no timestamp is the present one, not counted among the earlier", () => {
    const history = [
      makeReview({ id: "r1", iteration: 1 }),
      makeReview({ id: "r2", iteration: 2, timestamp: null, status: "pending", decision: null }),
    ];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Iteration 2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show 1 earlier review" })).toBeInTheDocument();
  });

  it("counts the earlier reviews", () => {
    const history = [1, 2, 3, 4].map((n) =>
      makeReview({ id: `r${n}`, iteration: n, timestamp: `2026-03-01T1${n}:00:00Z` }),
    );
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Iteration 4")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show 3 earlier reviews" })).toBeInTheDocument();
  });

  it("one review has nothing earlier to show", () => {
    mockUseReviewHistory.mockReturnValue({ data: [makeReview()], isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.queryByRole("button", { name: /earlier review/ })).toBeNull();
  });

  it("toggles expanded/collapsed state", async () => {
    const user = userEvent.setup();
    const history = [makeReview()];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    // Initially expanded — iteration should be visible
    expect(screen.getByText("Iteration 1")).toBeInTheDocument();

    const toggle = screen.getByRole("button", { name: /Review History/ });
    expect(screen.getByRole("heading", { level: 3 })).toContainElement(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    // Click to collapse
    await user.click(screen.getByText("Review History (1)"));
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Iteration 1")).not.toBeInTheDocument();

    // Click to expand again
    await user.click(screen.getByText("Review History (1)"));
    expect(screen.getByText("Iteration 1")).toBeInTheDocument();
  });

  it("uses warning badge classes for rejected decisions", () => {
    const history = [makeReview({ decision: "rejected" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const badge = screen.getByText("rejected");
    expect(badge.className).toContain("bg-tint-status-warning");
    expect(badge.className).toContain("text-foreground");
  });

  it("uses success badge classes for approved decisions", () => {
    const history = [makeReview({ decision: "approved" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const badge = screen.getByText("approved");
    expect(badge.className).toContain("bg-tint-status-success");
    expect(badge.className).toContain("text-foreground");
  });

  it("does not show decision badge for no_decision", () => {
    const history = [makeReview({ decision: "no_decision", nodeLabel: "ai_draft" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    // Node label should appear, but no_decision should not
    expect(screen.getByText("ai_draft")).toBeInTheDocument();
    expect(screen.queryByText("no_decision")).not.toBeInTheDocument();
  });

  it("shows node label badge separately from decision badge", () => {
    const history = [makeReview({ decision: "approved", nodeLabel: "human_review_spec" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const nodeLabelBadge = screen.getByText("human_review_spec");
    const decisionBadge = screen.getByText("approved");

    // They should be separate elements
    expect(nodeLabelBadge).not.toBe(decisionBadge);
    // Node label is always neutral
    expect(nodeLabelBadge.className).toContain("bg-tint-status-neutral");
    // Decision badge uses success for approved
    expect(decisionBadge.className).toContain("bg-tint-status-success");
  });

  it("falls back to reviewerType when nodeLabel is null", () => {
    const history = [makeReview({ nodeLabel: null, reviewerType: "human" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("human")).toBeInTheDocument();
  });

  it("displays truncated content from result field", () => {
    const history = [makeReview({ result: "Some review content here" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("Some review content here")).toBeInTheDocument();
  });

  it("shows 'View full review' button for long content", () => {
    const longContent = "A".repeat(200);
    const history = [makeReview({ result: longContent })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.getByText("View full review")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View full review" })).toHaveAttribute("data-slot", "button");
  });

  it("does not show 'View full review' for short content", () => {
    const history = [makeReview({ result: "Short" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    expect(screen.queryByText("View full review")).not.toBeInTheDocument();
  });

  it("does not show content preview when result is null", () => {
    const history = [makeReview({ result: null })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    // Should only show metadata row, not any paragraph content
    expect(screen.queryByText("View full review")).not.toBeInTheDocument();
  });

  it("colors timeline dot green for completed status", () => {
    const history = [makeReview({ status: "completed" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const iterationSpan = screen.getByText("Iteration 1");
    const entryDiv = iterationSpan.closest(".relative.mb-3");
    const dot = entryDiv?.querySelector(".rounded-full");
    expect(dot?.className).toContain("bg-status-success");
  });

  it("colors timeline dot with status-error for failed status", () => {
    const history = [makeReview({ status: "failed" })];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const iterationSpan = screen.getByText("Iteration 1");
    const entryDiv = iterationSpan.closest(".relative.mb-3");
    const dot = entryDiv?.querySelector(".rounded-full");
    expect(dot?.className).toContain("bg-status-error");
  });

  it("applies flex-wrap on the metadata row", () => {
    const history = [makeReview()];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const iterationSpan = screen.getByText("Iteration 1");
    const metaRow = iterationSpan.parentElement;
    expect(metaRow?.className).toContain("flex-wrap");
  });

  it("applies overflow-x-hidden on the timeline container", () => {
    const history = [makeReview()];
    mockUseReviewHistory.mockReturnValue({ data: history, isLoading: false });
    renderWithProviders(<ReviewHistory runId="run-1" loopGroup="lg-1" />);

    const iterationSpan = screen.getByText("Iteration 1");
    const timelineContainer = iterationSpan.closest(".border-l");
    expect(timelineContainer?.className).toContain("overflow-x-hidden");
  });
});
