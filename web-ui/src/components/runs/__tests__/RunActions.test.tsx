import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunActions from "../RunActions";
import type { NodeExecutionResponse, RunResponse } from "@/lib/types";

const mockPauseMutate = vi.fn();
const mockResumeMutate = vi.fn();
const mockCancelMutate = vi.fn();
const mockRetryMutate = vi.fn();
const mockCancelReset = vi.fn();

let retryIsPending = false;
let cancelFails = false;
let mockCanOperate = true;

vi.mock("@/hooks/useRuns", async () => {
  const { useState } = await import("react");
  const { ApiError: MockApiError } = await import("@/lib/api");
  return {
    usePauseRun: vi.fn(() => ({ mutate: mockPauseMutate, isPending: false })),
    useResumeRun: vi.fn(() => ({ mutate: mockResumeMutate, isPending: false })),
    // Stateful like the real mutation: a failure sets `error` until `reset`.
    useCancelRun: () => {
      const [error, setError] = useState<unknown>(null);
      return {
        mutate: (
          variables: unknown,
          opts?: { onSuccess?: () => void; onError?: () => void; onSettled?: () => void },
        ) => {
          mockCancelMutate(variables, opts);
          if (cancelFails) {
            setError(new MockApiError(409, "Run already finished"));
            opts?.onError?.();
          } else {
            opts?.onSuccess?.();
          }
          opts?.onSettled?.();
        },
        isPending: false,
        isError: error !== null,
        error,
        reset: () => {
          mockCancelReset();
          setError(null);
        },
      };
    },
    useRetryNode: vi.fn(() => ({ mutate: mockRetryMutate, isPending: retryIsPending })),
  };
});

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({
    canRead: true,
    canOperate: mockCanOperate,
    canAdmin: true,
    platformAdmin: true,
  }),
}));

function exec(templateNodeId: string, status: string): NodeExecutionResponse {
  return {
    id: `exec-${templateNodeId}`,
    templateNodeId,
    status,
    result: null,
    decision: null,
    podName: null,
    iteration: 1,
    startedAt: null,
    completedAt: null,
    errorMessage: null,
    graphVersion: 1,
    artifactRefs: "{}",
    label: null,
    loopGroup: null,
    reviewerType: null,
    traversedEdgeIds: null,
    requiredArtifacts: null,
    candidateBreakdown: null,
  };
}

function makeRun(status: string): RunResponse {
  const nodeExecutions = [exec("build_it", status === "awaiting_retry" ? "failed" : "completed")];
  if (status === "awaiting_human") nodeExecutions.push(exec("review_gate", "awaiting_human"));
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Test",
    name: null,
    status,
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: {
      nodes: ["build_it", "review_gate"].map((id) => ({
        template_node_id: id,
        label: id,
        executor_type: "ai",
        is_entrypoint: false,
      })),
      edges: [],
    },
    startedAt: null,
    completedAt: null,
    createdAt: "2026-01-01T00:00:00Z",
    nodeExecutions,
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
  };
}

function renderActions(
  status: string,
  props: { compact?: boolean; onRename?: () => void; onSelectNode?: (id: string) => void } = {},
) {
  return renderWithProviders(
    <RunActions
      run={makeRun(status)}
      compact={props.compact ?? false}
      onRename={props.onRename ?? vi.fn()}
      onSelectNode={props.onSelectNode ?? vi.fn()}
    />,
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByTestId("run-actions-menu-trigger"));
}

const PRIMARY_IDS = ["run-retry-button", "run-resume-button", "run-review-button"];

describe("RunActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    retryIsPending = false;
    cancelFails = false;
    mockCanOperate = true;
  });

  describe.each([
    { status: "awaiting_retry", primary: "run-retry-button", items: ["rename", "cancel"] },
    { status: "paused", primary: "run-resume-button", items: ["rename", "cancel"] },
    { status: "running", primary: null, items: ["rename", "pause", "cancel"] },
    { status: "awaiting_human", primary: "run-review-button", items: ["rename", "cancel"] },
    { status: "pending", primary: null, items: ["rename", "cancel"] },
    { status: "completed", primary: null, items: ["rename"] },
    { status: "failed", primary: null, items: ["rename"] },
    { status: "cancelled", primary: null, items: ["rename"] },
    { status: "blocked", primary: null, items: ["rename"] },
  ])("$status", ({ status, primary, items }) => {
    it("renders its primary action and menu items", async () => {
      const user = userEvent.setup();
      renderActions(status);

      for (const id of PRIMARY_IDS) {
        if (id === primary) expect(screen.getByTestId(id)).toBeInTheDocument();
        else expect(screen.queryByTestId(id)).toBeNull();
      }

      await openMenu(user);
      for (const item of ["rename", "pause", "cancel"]) {
        const el = screen.queryByTestId(item === "rename" ? "run-rename-menu-item" : `run-${item}-button`);
        if (items.includes(item)) expect(el).toBeInTheDocument();
        else expect(el).toBeNull();
      }
    });
  });

  it("Retry calls the retry mutation with the failed execution", async () => {
    const user = userEvent.setup();
    renderActions("awaiting_retry");

    const button = screen.getByTestId("run-retry-button");
    expect(button).toHaveTextContent("Retry Build It");
    await user.click(button);

    expect(mockRetryMutate).toHaveBeenCalledWith("exec-build_it");
  });

  it("Retry shows Retrying… and is disabled while pending", () => {
    retryIsPending = true;
    renderActions("awaiting_retry");

    const button = screen.getByTestId("run-retry-button");
    expect(button).toHaveTextContent("Retrying…");
    expect(button).toBeDisabled();
  });

  it("compact Retry reads Retry, and its name carries the node", () => {
    renderActions("awaiting_retry", { compact: true });

    const button = screen.getByTestId("run-retry-button");
    expect(button).toHaveTextContent(/^Retry$/);
    expect(button).toHaveAccessibleName("Retry Build It");
  });

  it("Resume calls the resume mutation", async () => {
    const user = userEvent.setup();
    renderActions("paused");

    await user.click(screen.getByTestId("run-resume-button"));

    expect(mockResumeMutate).toHaveBeenCalled();
  });

  describe.each([
    { from: "awaiting_retry", primary: "run-retry-button" },
    { from: "paused", primary: "run-resume-button" },
  ])("a keyboard press on $primary", ({ from, primary }) => {
    function actionsFor(status: string) {
      return <RunActions run={makeRun(status)} compact={false} onRename={vi.fn()} onSelectNode={vi.fn()} />;
    }

    it("hands focus to ⋯ when the run moves on and the button goes", async () => {
      const user = userEvent.setup();
      const { rerender } = renderWithProviders(actionsFor(from));
      screen.getByTestId(primary).focus();
      await user.keyboard("{Enter}");

      rerender(actionsFor("running"));
      expect(screen.queryByTestId(primary)).toBeNull();
      expect(screen.getByTestId("run-actions-menu-trigger")).toHaveFocus();
    });

    it("leaves focus alone once it has moved on to another control", async () => {
      const user = userEvent.setup();
      const { rerender } = renderWithProviders(
        <>
          {actionsFor(from)}
          <button>elsewhere</button>
        </>,
      );
      screen.getByTestId(primary).focus();
      await user.keyboard("{Enter}");
      screen.getByRole("button", { name: "elsewhere" }).focus();

      rerender(
        <>
          {actionsFor("running")}
          <button>elsewhere</button>
        </>,
      );
      expect(screen.getByRole("button", { name: "elsewhere" })).toHaveFocus();
    });
  });

  it("Pause in the menu calls the pause mutation", async () => {
    const user = userEvent.setup();
    renderActions("running");

    await openMenu(user);
    await user.click(screen.getByTestId("run-pause-button"));

    expect(mockPauseMutate).toHaveBeenCalled();
  });

  it("a waiting gate: Review {label} selects the gate", async () => {
    const user = userEvent.setup();
    const onSelectNode = vi.fn();
    renderActions("awaiting_human", { onSelectNode });

    const button = screen.getByTestId("run-review-button");
    expect(button).toHaveTextContent("Review Review Gate");
    await user.click(button);

    expect(onSelectNode).toHaveBeenCalledWith("review_gate");
  });

  it("compact renders no Review button", () => {
    renderActions("awaiting_human", { compact: true });

    expect(screen.queryByTestId("run-review-button")).toBeNull();
  });

  it("Cancel run… opens a confirm; Keep running closes it untouched", async () => {
    const user = userEvent.setup();
    renderActions("running");

    await openMenu(user);
    await user.click(screen.getByTestId("run-cancel-button"));

    expect(await screen.findByText("Cancel this run?")).toBeInTheDocument();
    expect(mockCancelMutate).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Keep running" }));
    await waitFor(() => expect(screen.queryByText("Cancel this run?")).toBeNull());
    expect(mockCancelMutate).not.toHaveBeenCalled();
  });

  it("Cancel run in the confirm calls the mutation, and closes on success", async () => {
    const user = userEvent.setup();
    renderActions("running");

    await openMenu(user);
    await user.click(screen.getByTestId("run-cancel-button"));
    await user.click(await screen.findByTestId("run-cancel-confirm-button"));

    expect(mockCancelMutate).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByText("Cancel this run?")).toBeNull());
  });

  it("a cancel that fails after confirming keeps the dialog open with its error, and reopening clears it", async () => {
    const user = userEvent.setup();
    cancelFails = true;
    renderActions("running");

    await openMenu(user);
    await user.click(screen.getByTestId("run-cancel-button"));
    expect(screen.queryByText("Run already finished")).toBeNull();
    await user.click(await screen.findByTestId("run-cancel-confirm-button"));

    expect(mockCancelMutate).toHaveBeenCalledOnce();
    expect(await screen.findByText("Run already finished")).toBeInTheDocument();
    expect(screen.getByText("Cancel this run?")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Keep running" }));
    await waitFor(() => expect(screen.queryByText("Cancel this run?")).toBeNull());

    await openMenu(user);
    await user.click(screen.getByTestId("run-cancel-button"));
    expect(await screen.findByText("Cancel this run?")).toBeInTheDocument();
    expect(screen.queryByText("Run already finished")).toBeNull();
    expect(mockCancelReset).toHaveBeenCalledTimes(2);
  });

  it("Rename calls onRename", async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    renderActions("completed", { onRename });

    await openMenu(user);
    await user.click(screen.getByTestId("run-rename-menu-item"));

    expect(onRename).toHaveBeenCalledOnce();
  });

  it("without operate permission only Review renders", () => {
    mockCanOperate = false;
    renderActions("awaiting_human");

    expect(screen.getByTestId("run-review-button")).toBeInTheDocument();
    expect(screen.queryByTestId("run-actions-menu-trigger")).toBeNull();
    expect(screen.queryByTestId("run-retry-button")).toBeNull();
  });

  it("without operate permission a retryable run renders nothing", () => {
    mockCanOperate = false;
    renderActions("awaiting_retry");

    expect(screen.queryByTestId("run-retry-button")).toBeNull();
    expect(screen.queryByTestId("run-actions-menu-trigger")).toBeNull();
  });
});
