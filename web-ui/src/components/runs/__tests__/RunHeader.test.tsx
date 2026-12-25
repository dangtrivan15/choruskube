import type { ComponentProps } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunHeaderBase from "../RunHeader";
import PageHeader from "@/components/layout/PageHeader";
import type { RunResponse } from "@/lib/types";

function RunHeader(props: Omit<ComponentProps<typeof RunHeaderBase>, "onSelectNode">) {
  return <RunHeaderBase onSelectNode={vi.fn()} {...props} />;
}

const mockPauseMutate = vi.fn();
const mockResumeMutate = vi.fn();
const mockCancelMutate = vi.fn();
const mockRenameMutate = vi.fn();

let pauseIsPending = false;
let resumeIsPending = false;
let cancelIsPending = false;
let mockCanOperate = true;

vi.mock("@/hooks/useRuns", () => ({
  usePauseRun: vi.fn(() => ({
    mutate: mockPauseMutate,
    isPending: pauseIsPending,
  })),
  useResumeRun: vi.fn(() => ({
    mutate: mockResumeMutate,
    isPending: resumeIsPending,
  })),
  useCancelRun: vi.fn(() => ({
    mutate: mockCancelMutate,
    isPending: cancelIsPending,
  })),
  useRenameRun: vi.fn(() => ({
    mutate: mockRenameMutate,
    isPending: false,
  })),
}));

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({
    canRead: true,
    canOperate: mockCanOperate,
    canAdmin: true,
    platformAdmin: true,
  }),
}));

function makeRun(overrides: Partial<RunResponse> = {}): RunResponse {
  return {
    id: "abc12345-6789-0000-0000-000000000000",
    graphTemplateId: "template-1",
    templateName: "Code Review Pipeline",
    name: null,
    status: "running",
    externalRunId: "ext-1",
    graphVersion: 1,
    graphSnapshot: null,
    startedAt: null,
    completedAt: null,
    createdAt: "2024-01-01T00:00:00Z",
    nodeExecutions: [],
    pullRequests: [],
    promptText: null,
    task: null,
    autopilotId: null,
    storySpecVersion: null,
    artifactsExpiredAt: null,
    softwareProject: null,
    ...overrides,
  };
}

describe("RunHeader", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pauseIsPending = false;
    resumeIsPending = false;
    cancelIsPending = false;
    mockCanOperate = true;
  });

  // --- Template name & ID ---

  it("renders template name when no run name is set", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);

    expect(screen.getByText("Code Review Pipeline")).toBeInTheDocument();
  });

  it("renders run name when set", () => {
    renderWithProviders(<RunHeader run={makeRun({ name: "Add dark mode" })} />);

    expect(screen.getByText("Add dark mode")).toBeInTheDocument();
  });

  it("shows template name in subtitle when run name is set", () => {
    renderWithProviders(<RunHeader run={makeRun({ name: "Add dark mode" })} />);

    // Template name should appear in the subtitle with the short ID
    expect(screen.getByText(/Code Review Pipeline/)).toBeInTheDocument();
  });

  it("renders short run ID (first 8 chars)", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);

    expect(screen.getByText("abc12345")).toBeInTheDocument();
  });

  // --- Title, breadcrumb and meta ---

  it("has one h1 in the page-title type, wrapping to two lines", () => {
    const { unmount } = renderWithProviders(<PageHeader title="T" data-testid="page-h1" />);
    const tokens = screen
      .getByTestId("page-h1")
      .className.split(/\s+/)
      .filter((c) => c && c !== "break-words" && c !== "min-w-0");
    unmount();

    renderWithProviders(<RunHeader run={makeRun()} />);
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const title = screen.getByTestId("run-header-title");
    expect(title).toHaveClass(...tokens, "line-clamp-2");
  });

  it("titles a story run by its Story, with the level word as the breadcrumb leaf", () => {
    renderWithProviders(
      <RunHeader
        run={makeRun({
          name: "Story run: Theming",
          story: { id: "s1", title: "Theming", epicId: "e1", epicTitle: "UI" },
        })}
      />,
    );

    expect(screen.getByTestId("run-header-title")).toHaveTextContent("Theming");
    expect(screen.getByTestId("roadmap-breadcrumb-story")).toHaveTextContent("Story");
    expect(screen.getByTestId("roadmap-breadcrumb-epic")).toHaveTextContent("UI");
  });

  it("leads the breadcrumb with the project", () => {
    renderWithProviders(
      <RunHeader
        run={makeRun({
          softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" },
          story: { id: "s1", title: "Theming", epicId: "e1", epicTitle: "UI" },
        })}
      />,
    );

    const items = screen.getByTestId("roadmap-breadcrumb").querySelectorAll("ol > li");
    expect(items[0]).toContainElement(screen.getByTestId("run-summary-software-project"));
    expect(screen.getByTestId("run-summary-software-project")).toHaveTextContent("my-repo");
  });

  it("ends a task run's breadcrumb at the Task, with its status", () => {
    renderWithProviders(
      <RunHeader
        run={makeRun({
          task: {
            id: "task-1",
            title: "Add dark mode",
            status: "in_progress",
            softwareProject: { id: "sp-1", type: "git_repo", name: "my-repo" },
            storyId: "story-1",
            storyTitle: "Theming",
            epicId: "epic-1",
            epicTitle: "UI Overhaul",
          },
        })}
      />,
    );

    expect(screen.getByTestId("roadmap-breadcrumb-task")).toHaveTextContent("Add dark mode");
    expect(screen.getByTestId("run-summary-task-status")).toHaveTextContent("in progress");
  });

  it("has no breadcrumb row without a project, Story or Task", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);
    expect(screen.queryByTestId("roadmap-breadcrumb")).toBeNull();
  });

  it("is the run summary", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);
    expect(screen.getByTestId("run-summary")).toHaveAttribute("data-variant", "header");
  });

  it("announces a status change once, and not a refetch with the same status", () => {
    const { rerender } = renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);
    const live = () => screen.getByTestId("run-status-announcement");
    expect(live()).toHaveTextContent("");

    rerender(<RunHeader run={makeRun({ status: "running" })} />);
    expect(live()).toHaveTextContent("");

    rerender(<RunHeader run={makeRun({ status: "awaiting_retry" })} />);
    expect(live()).toHaveTextContent("Run status: awaiting retry");

    rerender(<RunHeader run={makeRun({ status: "awaiting_retry" })} />);
    expect(live()).toHaveTextContent("Run status: awaiting retry");
  });

  it("pops the status dot only after a change", () => {
    const { rerender } = renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);
    expect(screen.getByTestId("run-header-status")).not.toHaveClass("motion-pop");

    rerender(<RunHeader run={makeRun({ status: "paused" })} />);
    expect(screen.getByTestId("run-header-status")).toHaveClass("motion-pop");
  });

  // --- Rename (pencil icon) ---

  it("shows rename button (pencil icon)", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);

    expect(screen.getByLabelText("Rename run")).toBeInTheDocument();
  });

  it("enters editing mode when pencil is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ name: "Old Name" })} />);

    await user.click(screen.getByLabelText("Rename run"));

    const input = screen.getByDisplayValue("Old Name");
    expect(input).toBeInTheDocument();
  });

  it("caps the rename input at 30 characters", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ name: "Old Name" })} />);

    await user.click(screen.getByLabelText("Rename run"));
    const input = screen.getByDisplayValue("Old Name");
    expect(input).toHaveAttribute("maxLength", "30");
  });

  it("calls renameMutation.mutate when pressing Enter", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ name: "Old Name" })} />);

    await user.click(screen.getByLabelText("Rename run"));
    const input = screen.getByDisplayValue("Old Name");
    await user.clear(input);
    await user.type(input, "New Name{Enter}");

    expect(mockRenameMutate).toHaveBeenCalledWith("New Name");
  });

  it("cancels editing when pressing Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ name: "Old Name" })} />);

    await user.click(screen.getByLabelText("Rename run"));
    await user.keyboard("{Escape}");

    // Should return to the display mode
    expect(screen.getByText("Old Name")).toBeInTheDocument();
  });

  // --- Status badge ---

  it("marks a run the Autopilot started", () => {
    renderWithProviders(<RunHeader run={makeRun({ autopilotId: "ap-1" })} />);

    expect(screen.getByTestId("autopilot-run-badge")).toBeInTheDocument();
  });

  it("leaves a run a person started unmarked", () => {
    renderWithProviders(<RunHeader run={makeRun({ autopilotId: null })} />);

    expect(screen.queryByTestId("autopilot-run-badge")).not.toBeInTheDocument();
  });

  it("renders the status badge with formatted text", () => {
    renderWithProviders(
      <RunHeader run={makeRun({ status: "awaiting_human" })} />
    );

    expect(screen.getByText("awaiting human")).toBeInTheDocument();
  });

  it("renders running status badge", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);

    expect(screen.getByText("running")).toBeInTheDocument();
  });

  // --- Pause button (running status) ---

  it("shows Pause and Cancel buttons when running", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);

    expect(screen.getByText("Pause")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
  });

  it("calls pauseMutation.mutate when Pause is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);

    await user.click(screen.getByText("Pause"));

    expect(mockPauseMutate).toHaveBeenCalled();
  });

  // --- Resume button (paused status) ---

  it("shows Resume and Cancel buttons when paused", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "paused" })} />);

    expect(screen.getByText("Resume")).toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
  });

  it("calls resumeMutation.mutate when Resume is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ status: "paused" })} />);

    await user.click(screen.getByText("Resume"));

    expect(mockResumeMutate).toHaveBeenCalled();
  });

  // --- Cancel button ---

  it("calls cancelMutation.mutate when Cancel is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ status: "running" })} />);

    await user.click(screen.getByText("Cancel"));

    expect(mockCancelMutate).toHaveBeenCalled();
  });

  // --- Terminal states ---

  it("hides all action buttons for completed status", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "completed" })} />);

    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
    expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
  });

  it("hides all action buttons for failed status", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "failed" })} />);

    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
    expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
  });

  // --- awaiting_human status ---

  it("shows only Cancel button for awaiting_human status", () => {
    renderWithProviders(
      <RunHeader run={makeRun({ status: "awaiting_human" })} />
    );

    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
    expect(screen.getByText("Cancel")).toBeInTheDocument();
  });

  // --- awaiting_retry status ---

  it("renders awaiting_retry status badge", () => {
    renderWithProviders(
      <RunHeader run={makeRun({ status: "awaiting_retry" })} />
    );

    expect(screen.getByText("awaiting retry")).toBeInTheDocument();
  });

  it("shows Cancel button for awaiting_retry status", () => {
    renderWithProviders(
      <RunHeader run={makeRun({ status: "awaiting_retry" })} />
    );

    expect(screen.getByText("Cancel")).toBeInTheDocument();
    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
  });

  // --- cancelled status ---

  it("hides all action buttons for cancelled status", () => {
    renderWithProviders(
      <RunHeader run={makeRun({ status: "cancelled" })} />
    );

    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Resume")).not.toBeInTheDocument();
    expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
  });

  it("offers no Cancel or Pause on a blocked run", () => {
    renderWithProviders(<RunHeader run={makeRun({ status: "blocked" })} />);

    expect(screen.queryByText("Pause")).not.toBeInTheDocument();
    expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
  });

  // --- compact (phone) layout ---

  describe("compact", () => {
    it("is one line of title and status, with no breadcrumb and no run-summary", () => {
      renderWithProviders(
        <RunHeader
          run={makeRun({
            name: "Add dark mode",
            story: { id: "s1", title: "Theming", epicId: "e1", epicTitle: "UI" },
          })}
          compact
        />,
      );

      const title = screen.getByTestId("run-header-title");
      expect(title).toHaveClass("truncate", "text-base", "font-[650]");
      expect(title).not.toHaveClass("line-clamp-2");
      expect(screen.getByTestId("run-header-status")).toBeInTheDocument();
      expect(screen.queryByTestId("roadmap-breadcrumb")).toBeNull();
      expect(screen.queryByTestId("run-summary")).toBeNull();
      expect(screen.getByTestId("run-status-announcement")).toBeInTheDocument();
    });

    it("renders the actions menu trigger", () => {
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);
      expect(screen.getByTestId("run-actions-menu-trigger")).toBeInTheDocument();
    });

    it("opening the menu shows Pause and Cancel when running", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));

      expect(screen.getByTestId("run-pause-button")).toBeInTheDocument();
      expect(screen.getByTestId("run-cancel-button")).toBeInTheDocument();
      expect(screen.queryByTestId("run-resume-button")).not.toBeInTheDocument();
    });

    it("opening the menu shows Resume and Cancel when paused", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ status: "paused" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));

      expect(screen.getByTestId("run-resume-button")).toBeInTheDocument();
      expect(screen.getByTestId("run-cancel-button")).toBeInTheDocument();
      expect(screen.queryByTestId("run-pause-button")).not.toBeInTheDocument();
    });

    it("clicking Pause in the menu calls the mutation", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));
      await user.click(screen.getByTestId("run-pause-button"));

      expect(mockPauseMutate).toHaveBeenCalled();
    });

    it("clicking Cancel in the menu calls the mutation", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));
      await user.click(screen.getByTestId("run-cancel-button"));

      expect(mockCancelMutate).toHaveBeenCalled();
    });

    it("choosing Rename enters edit mode, and the rename input ends up focused", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ name: "Old Name", status: "running" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));
      await user.click(screen.getByTestId("run-rename-menu-item"));

      const input = await screen.findByDisplayValue("Old Name");
      await waitFor(() => expect(input).toHaveFocus());
    });

    it("a terminal run's menu holds Rename alone (no Pause/Resume/Cancel)", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ status: "completed" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));

      expect(screen.getByTestId("run-rename-menu-item")).toBeInTheDocument();
      expect(screen.queryByTestId("run-pause-button")).not.toBeInTheDocument();
      expect(screen.queryByTestId("run-resume-button")).not.toBeInTheDocument();
      expect(screen.queryByTestId("run-cancel-button")).not.toBeInTheDocument();
    });

    it("renders no menu trigger when the user lacks operate permission", () => {
      mockCanOperate = false;
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);
      expect(screen.queryByTestId("run-actions-menu-trigger")).not.toBeInTheDocument();
    });
  });
});
