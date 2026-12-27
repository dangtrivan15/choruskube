import type { ComponentProps } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RunHeaderBase from "../RunHeader";
import PageHeader from "@/components/layout/PageHeader";
import type { RunResponse } from "@/lib/types";

function RunHeader(props: Omit<ComponentProps<typeof RunHeaderBase>, "onSelectNode">) {
  return <RunHeaderBase onSelectNode={vi.fn()} {...props} />;
}

const mockRenameMutate = vi.fn();

vi.mock("@/hooks/useRuns", () => ({
  usePauseRun: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
  useResumeRun: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
  useCancelRun: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
  })),
  useRenameRun: vi.fn(() => ({
    mutate: mockRenameMutate,
    isPending: false,
  })),
  useRetryNode: vi.fn(() => ({
    mutate: vi.fn(),
    isPending: false,
  })),
}));

vi.mock("@/hooks/usePermission", () => ({
  usePermission: () => ({
    canRead: true,
    canOperate: true,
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

  async function openDetails() {
    await userEvent.click(screen.getByTestId("run-summary-details"));
    return screen.findByTestId("run-details-popover");
  }

  it("names the template and the full run id in Details, not on the meta line", async () => {
    renderWithProviders(<RunHeader run={makeRun({ name: "Add dark mode" })} />);

    expect(screen.getByTestId("run-header-meta")).not.toHaveTextContent(/Code Review Pipeline|abc12345/);
    const details = await openDetails();
    expect(details).toHaveTextContent("Code Review Pipeline");
    expect(details).toHaveTextContent("abc12345-6789-0000-0000-000000000000");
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

    expect(screen.getByTestId("run-header-title")).toHaveTextContent(/^Theming$/);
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

  // --- Rename (from the actions menu) ---

  async function startRename(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByTestId("run-actions-menu-trigger"));
    await user.click(screen.getByTestId("run-rename-menu-item"));
  }

  it("has no pencil button", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);

    expect(screen.queryByLabelText("Rename run")).toBeNull();
  });

  it("Rename from the menu enters editing with the input focused, caps at 30, saves on Enter and cancels on Escape", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RunHeader run={makeRun({ name: "Old Name" })} />);

    await startRename(user);
    const input = await screen.findByDisplayValue("Old Name");
    await waitFor(() => expect(input).toHaveFocus());
    expect(document.activeElement).toBe(input);
    expect(input).toHaveAttribute("maxLength", "30");

    await user.clear(input);
    await user.type(input, "New Name{Enter}");
    expect(mockRenameMutate).toHaveBeenCalledWith("New Name");
    expect(screen.queryByDisplayValue("New Name")).toBeNull();

    await startRename(user);
    await screen.findByDisplayValue("Old Name");
    await user.keyboard("{Escape}");
    expect(screen.getByText("Old Name")).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Old Name")).toBeNull();
  });

  // --- Status badge ---

  it("marks a run the Autopilot started, in Details", async () => {
    renderWithProviders(<RunHeader run={makeRun({ autopilotId: "ap-1" })} />);

    expect(screen.queryByTestId("autopilot-run-badge")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Autopilot" })).not.toBeInTheDocument();
    expect(within(await openDetails()).getByRole("link", { name: "Autopilot" })).toBeInTheDocument();
  });

  it("leaves a run a person started unmarked", async () => {
    renderWithProviders(<RunHeader run={makeRun({ autopilotId: null })} />);

    expect(within(await openDetails()).queryByRole("link", { name: "Autopilot" })).not.toBeInTheDocument();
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

  // --- Actions ---

  it("renders RunActions on the wide tier", () => {
    renderWithProviders(<RunHeader run={makeRun()} />);

    expect(screen.getByTestId("run-actions-menu-trigger")).toBeInTheDocument();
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

    it("renders RunActions on the phone tier", () => {
      renderWithProviders(<RunHeader run={makeRun({ status: "running" })} compact />);
      expect(screen.getByTestId("run-actions-menu-trigger")).toBeInTheDocument();
    });

    it("choosing Rename enters edit mode, and the rename input ends up focused", async () => {
      const user = userEvent.setup();
      renderWithProviders(<RunHeader run={makeRun({ name: "Old Name", status: "running" })} compact />);

      await user.click(screen.getByTestId("run-actions-menu-trigger"));
      await user.click(screen.getByTestId("run-rename-menu-item"));

      const input = await screen.findByDisplayValue("Old Name");
      await waitFor(() => expect(input).toHaveFocus());
    });
  });
});
