import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryDetailPage from "@/pages/StoryDetailPage";
import type { BlockingChainResponse, StoryResponse } from "@/lib/types";

let chain: Partial<BlockingChainResponse> | undefined;

const idle = { mutate: vi.fn(), isPending: false, isError: false, reset: vi.fn() };

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ canRead: true, canOperate: true, canAdmin: true, platformAdmin: true }),
}));
vi.mock("@/hooks/useBlockingChain", () => ({ useBlockingChain: () => ({ data: chain }) }));
vi.mock("@/hooks/useStoryRuns", () => ({ useStartStoryRun: () => idle }));
vi.mock("@/hooks/useEpics", () => ({ useEpic: () => ({ data: undefined }) }));
vi.mock("@/hooks/useStories", () => ({
  useStory: () => ({ data: story, isLoading: false }),
  useUpdateStoryStage: () => idle,
  useDeleteStory: () => idle,
  useUpdateStory: () => idle,
  useUpdateStoryPriority: () => idle,
  useUpdateStoryTargetDate: () => idle,
}));
vi.mock("@/hooks/useTasks", () => ({
  useTasks: () => ({ data: [], isLoading: false }),
  useCreateTask: () => idle,
}));
vi.mock("@/components/roadmap/StorySpecPanel", () => ({ default: () => null }));
vi.mock("@/hooks/useRoadmapSubscription", () => ({ useRoadmapSubscription: vi.fn() }));
vi.mock("react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router")>()),
  useParams: () => ({ epicId: "e1", storyId: "s1" }),
  useNavigate: () => vi.fn(),
}));

const story: StoryResponse = {
  id: "s1",
  epicId: "e1",
  title: "Checkout",
  description: "desc",
  stage: "backlog",
  priority: "medium",
  targetDate: null,
  readiness: null,
  readyTaskCount: null,
  progress: { totalTasks: 2, doneTasks: 0, startedTasks: 0 },
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  specVersion: null,
  specUnderRevision: false,
  openDesignRunId: null,
  latestRun: null,
};

beforeEach(() => {
  chain = {
    readiness: "BLOCKED",
    status: "backlog",
    blockedBy: [{ itemType: "story", itemId: "x", title: "Other Story", status: "backlog", blockedBy: [] }],
  };
});

// The page wires the real run controls to the real attention: a mock of either would pass this alone.
describe("StoryDetailPage with a blocked Story", () => {
  it("the disabled Start is described by text the page renders, naming the blocker", () => {
    renderWithProviders(<StoryDetailPage />);
    const start = screen.getByTestId("story-start-run-button");
    expect(start).toBeDisabled();
    const reasonId = start.getAttribute("aria-describedby");
    expect(reasonId).toBeTruthy();
    const reason = document.getElementById(reasonId!);
    expect(reason).not.toBeNull();
    expect(reason).toHaveTextContent("Blocked by: Other Story");
    expect(screen.getByTestId("story-run-attention")).toContainElement(reason);
  });
});
