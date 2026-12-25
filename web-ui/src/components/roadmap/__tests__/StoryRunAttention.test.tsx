import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryRunAttention from "@/components/roadmap/StoryRunAttention";
import type { BlockingChainResponse, StoryResponse } from "@/lib/types";

const perms = { canOperate: true };
let chain: Partial<BlockingChainResponse> | undefined;

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => perms,
}));
vi.mock("@/hooks/useBlockingChain", () => ({
  useBlockingChain: () => ({ data: chain }),
}));

function story(overrides: Partial<StoryResponse> = {}): StoryResponse {
  return {
    id: "s1",
    epicId: "e1",
    title: "Checkout",
    description: "desc",
    stage: "backlog",
    priority: "medium",
    targetDate: null,
    readiness: null,
    readyTaskCount: null,
    progress: { totalTasks: 0, doneTasks: 0, startedTasks: 0 },
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    specVersion: null,
    specUnderRevision: false,
    openDesignRunId: null,
    latestRun: null,
    ...overrides,
  };
}

const blockedChain: Partial<BlockingChainResponse> = {
  readiness: "BLOCKED",
  status: "backlog",
  blockedBy: [
    { itemType: "story", itemId: "x", title: "Other Story", status: "backlog", blockedBy: [] },
  ],
};

beforeEach(() => {
  perms.canOperate = true;
  chain = undefined;
});

describe("StoryRunAttention", () => {
  it("a live run is announced at the top with its way in", () => {
    renderWithProviders(
      <StoryRunAttention
        reasonId="reason"
        story={story({ latestRun: { id: "r1", status: "awaiting_human" } })}
      />,
    );
    expect(screen.getByTestId("story-run-live")).toHaveTextContent("Story run in progress");
    expect(screen.getByRole("link", { name: "Open the run" })).toHaveAttribute("href", "/runs/r1");
  });

  it("a blocked Story says by what, under the reason id", () => {
    chain = blockedChain;
    renderWithProviders(<StoryRunAttention reasonId="reason" story={story()} />);
    const reason = screen.getByTestId("story-start-run-reason");
    expect(reason).toHaveAttribute("id", "reason");
    expect(reason).toHaveTextContent("Blocked by: Other Story");
    expect(screen.getByTestId("story-blocked")).toContainElement(reason);
  });

  it("a blocker's long unbreakable title wraps inside the callout", () => {
    chain = blockedChain;
    renderWithProviders(<StoryRunAttention story={story()} reasonId="why" />);
    expect(screen.getByTestId("story-start-run-reason")).toHaveClass("wrap-anywhere");
  });

  it("a blocked last run is explained", () => {
    renderWithProviders(
      <StoryRunAttention
        reasonId="reason"
        story={story({ latestRun: { id: "r2", status: "blocked" } })}
      />,
    );
    expect(screen.getByTestId("story-run-last-blocked")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the run" })).toHaveAttribute("href", "/runs/r2");
  });

  it("a blocked Story whose last run also ended blocked shows both, blocked first", () => {
    chain = blockedChain;
    renderWithProviders(
      <StoryRunAttention
        reasonId="reason"
        story={story({ latestRun: { id: "r2", status: "blocked" } })}
      />,
    );
    const blocked = screen.getByTestId("story-blocked");
    const last = screen.getByTestId("story-run-last-blocked");
    expect(blocked.compareDocumentPosition(last) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a viewer sees why a Story cannot start", () => {
    perms.canOperate = false;
    chain = blockedChain;
    renderWithProviders(<StoryRunAttention reasonId="reason" story={story()} />);
    expect(screen.getByTestId("story-start-run-reason")).toBeInTheDocument();
  });

  it("renders nothing when there is nothing to say", () => {
    const { container } = renderWithProviders(
      <StoryRunAttention reasonId="reason" story={story()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
