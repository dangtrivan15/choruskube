import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import StoryRunControls from "@/components/roadmap/StoryRunControls";
import { ApiError } from "@/lib/api";
import type { BlockingChainResponse, StoryResponse } from "@/lib/types";

const mutate = vi.fn();
const rollOut = vi.fn();
let startState: { isPending: boolean; isError: boolean; error: unknown };
let canOperate = true;
let chain: Partial<BlockingChainResponse> | undefined;

vi.mock("@/hooks/useStoryRuns", () => ({
  useStartStoryRun: () => ({ mutate, reset: vi.fn(), ...startState }),
}));
vi.mock("@/hooks/useStories", () => ({
  useUpdateStoryStage: () => ({ mutate: rollOut, reset: vi.fn(), isPending: false, isError: false, error: null }),
}));
vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({ canOperate }),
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

beforeEach(() => {
  mutate.mockReset();
  rollOut.mockReset();
  startState = { isPending: false, isError: false, error: null };
  chain = undefined;
  canOperate = true;
});

describe("StoryRunControls", () => {
  it("starts a run after confirming", async () => {
    renderWithProviders(<StoryRunControls story={story()} />);
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    await userEvent.click(screen.getByTestId("story-start-run-confirm"));
    expect(mutate).toHaveBeenCalledWith("s1", expect.anything());
  });

  it("shows the server's refusal and stays open", async () => {
    const refusal = new ApiError(409, "Story s1 already has a live run");
    mutate.mockImplementation(
      (
        _id: string,
        opts?: {
          onError?: (e: unknown, v: string, c: unknown) => void;
          onSettled?: (d: unknown, e: unknown, v: string, c: unknown) => void;
        },
      ) => {
        startState = { isPending: false, isError: true, error: refusal };
        opts?.onError?.(refusal, "s1", undefined);
        opts?.onSettled?.(undefined, refusal, "s1", undefined);
      },
    );
    const { rerender } = renderWithProviders(
      <StoryRunControls story={story()} />,
    );
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    await userEvent.click(screen.getByTestId("story-start-run-confirm"));
    rerender(<StoryRunControls story={story()} />);
    expect(screen.getByTestId("story-start-run-error")).toHaveTextContent(
      "already has a live run",
    );
    expect(screen.getByTestId("story-start-run-dialog")).toBeInTheDocument();
  });

  it("renders no start while a run is live", () => {
    const { container } = renderWithProviders(
      <StoryRunControls
        story={story({ latestRun: { id: "r1", status: "awaiting_human" } })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("a blocked last run still offers a start", () => {
    renderWithProviders(
      <StoryRunControls
        story={story({ latestRun: { id: "r2", status: "blocked" } })}
      />,
    );
    expect(screen.getByTestId("story-start-run-button")).toBeEnabled();
    expect(screen.queryByTestId("story-run-last-blocked")).toBeNull();
  });

  it("a blocked Story's start is disabled and described by the page's reason", () => {
    chain = {
      readiness: "BLOCKED",
      status: "backlog",
      blockedBy: [
        {
          itemType: "story",
          itemId: "x",
          title: "Other Story",
          status: "backlog",
          blockedBy: [],
        },
      ],
    };
    renderWithProviders(<StoryRunControls story={story()} reasonId="reason" />);
    const button = screen.getByTestId("story-start-run-button");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-describedby", "reason");
    expect(screen.queryByTestId("story-start-run-button-tooltip-trigger")).toBeNull();
  });

  it("beside Roll out the start is the outline action", () => {
    renderWithProviders(<StoryRunControls story={story()} secondary />);
    expect(screen.getByTestId("story-start-run-button").className).not.toContain("bg-primary");
  });

  it("alone the start is the primary action (guard: secondary must not become the default)", () => {
    renderWithProviders(<StoryRunControls story={story()} />);
    expect(screen.getByTestId("story-start-run-button").className).toContain("bg-primary");
  });

  it("treats a completed story run that still holds the Story as live: no start", () => {
    const { container } = renderWithProviders(
      <StoryRunControls
        story={story({
          openDesignRunId: "r3",
          latestRun: { id: "r3", status: "completed" },
        })}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("offers a start after a completed run the server no longer reports open", () => {
    renderWithProviders(
      <StoryRunControls
        story={story({ latestRun: { id: "r3", status: "completed" } })}
      />,
    );
    expect(screen.getByTestId("story-start-run-button")).toBeInTheDocument();
  });

  it("on a Story whose Tasks are all done, Start offers the roll-out first", async () => {
    renderWithProviders(
      <StoryRunControls
        story={story({
          stage: "in_progress",
          progress: { totalTasks: 3, doneTasks: 3, startedTasks: 3 },
          latestRun: { id: "r4", status: "completed" },
        })}
      />,
    );
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    expect(screen.getByTestId("story-start-run-dialog")).toHaveTextContent(
      "All 3 Tasks of this Story are done",
    );
    expect(screen.getByTestId("story-start-run-confirm")).toHaveTextContent(
      "Start a new run anyway",
    );
    await userEvent.click(screen.getByTestId("story-start-run-roll-out"));
    expect(rollOut).toHaveBeenCalledWith(
      { id: "s1", stage: "rolled_out" },
      expect.anything(),
    );
    expect(mutate).not.toHaveBeenCalled();
  });

  it("a finished Story can still start a new run", async () => {
    renderWithProviders(
      <StoryRunControls
        story={story({ progress: { totalTasks: 1, doneTasks: 1, startedTasks: 1 } })}
      />,
    );
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    expect(screen.getByTestId("story-start-run-dialog")).toHaveTextContent(
      "The one Task of this Story is done",
    );
    await userEvent.click(screen.getByTestId("story-start-run-confirm"));
    expect(mutate).toHaveBeenCalledWith("s1", expect.anything());
    expect(rollOut).not.toHaveBeenCalled();
  });

  it("a rolled-out finished Story offers only a new run", async () => {
    renderWithProviders(
      <StoryRunControls
        story={story({
          stage: "rolled_out",
          progress: { totalTasks: 2, doneTasks: 2, startedTasks: 2 },
        })}
      />,
    );
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    expect(screen.getByTestId("story-start-run-finished")).toHaveTextContent("It is rolled out.");
    expect(screen.queryByTestId("story-start-run-roll-out")).toBeNull();
    expect(screen.getByTestId("story-start-run-confirm")).toHaveTextContent(
      "Start a new run anyway",
    );
  });

  it("a Story with unfinished Tasks keeps the plain start dialog", async () => {
    renderWithProviders(
      <StoryRunControls
        story={story({ progress: { totalTasks: 2, doneTasks: 1, startedTasks: 1 } })}
      />,
    );
    await userEvent.click(screen.getByTestId("story-start-run-button"));
    expect(screen.getByTestId("story-start-run-dialog")).toHaveTextContent(
      "Start a story run",
    );
    expect(screen.queryByTestId("story-start-run-roll-out")).toBeNull();
    expect(screen.getByTestId("story-start-run-confirm")).toHaveTextContent("Start run");
  });

  it("renders nothing for a viewer", () => {
    canOperate = false;
    const { container } = renderWithProviders(
      <StoryRunControls story={story()} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
