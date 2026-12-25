import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import AutopilotPage from "@/pages/AutopilotPage";
import type { AutopilotStatus, AutopilotTaskRef } from "@/lib/types";

vi.mock("@/hooks/useAutopilot", () => ({
  useAutopilot: vi.fn(),
  useUpdateAutopilot: vi.fn(),
  useEngageAutopilot: vi.fn(),
  useDisengageAutopilot: vi.fn(),
  useTickAutopilot: vi.fn(),
  useAutopilotSubscription: vi.fn(),
}));

import {
  useAutopilot,
  useUpdateAutopilot,
  useEngageAutopilot,
  useDisengageAutopilot,
  useTickAutopilot,
} from "@/hooks/useAutopilot";

const mockUseAutopilot = useAutopilot as ReturnType<typeof vi.fn>;
const mockUseUpdateAutopilot = useUpdateAutopilot as ReturnType<typeof vi.fn>;
const mockUseEngageAutopilot = useEngageAutopilot as ReturnType<typeof vi.fn>;
const mockUseDisengageAutopilot = useDisengageAutopilot as ReturnType<typeof vi.fn>;
const mockUseTickAutopilot = useTickAutopilot as ReturnType<typeof vi.fn>;

function taskRef(overrides: Partial<AutopilotTaskRef> = {}): AutopilotTaskRef {
  return {
    taskId: "task-1",
    title: "Wire up billing webhook",
    runId: null,
    status: "ready",
    storyId: "story-1",
    epicId: "epic-1",
    kind: "task",
    ...overrides,
  };
}

function storyRef(overrides: Partial<AutopilotTaskRef> = {}): AutopilotTaskRef {
  return {
    taskId: null,
    title: "Checkout",
    runId: null,
    status: "backlog",
    storyId: "story-7",
    epicId: "epic-3",
    kind: "story",
    ...overrides,
  };
}

function makeStatus(overrides: Partial<AutopilotStatus> = {}): AutopilotStatus {
  return {
    engaged: true,
    maxParallel: 2,
    maxAwaitingHuman: 0,
    inFlight: 1,
    slots: 1,
    awaitingHuman: 0,
    nextUp: [],
    whyIdle: [],
    awaitingYou: [],
    needsAttention: [],
    heldTasks: [],
    consecutiveFailures: 0,
    disengagedReason: null,
    lastTickAt: null,
    ...overrides,
  };
}

describe("AutopilotPage", () => {
  let engageMutate: ReturnType<typeof vi.fn>;
  let disengageMutate: ReturnType<typeof vi.fn>;
  let updateMutate: ReturnType<typeof vi.fn>;
  let tickMutate: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fireEvent.pointerDown(document);
    mockUseAutopilot.mockReset();
    engageMutate = vi.fn();
    disengageMutate = vi.fn();
    updateMutate = vi.fn();
    tickMutate = vi.fn();

    mockUseEngageAutopilot.mockReturnValue({ mutate: engageMutate, isPending: false });
    mockUseDisengageAutopilot.mockReturnValue({ mutate: disengageMutate, isPending: false });
    mockUseUpdateAutopilot.mockReturnValue({ mutate: updateMutate, isPending: false });
    mockUseTickAutopilot.mockReturnValue({ mutate: tickMutate, isPending: false });
  });

  it("shows a loading skeleton while the status is loading", () => {
    mockUseAutopilot.mockReturnValue({ data: undefined, isLoading: true, isError: false });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByText("Autopilot")).toBeInTheDocument();
    expect(screen.queryByTestId("autopilot-toggle")).not.toBeInTheDocument();
  });

  it("shows an error message when the status fails to load", () => {
    mockUseAutopilot.mockReturnValue({ data: undefined, isLoading: false, isError: true });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByText("Failed to load Autopilot status.")).toBeInTheDocument();
  });

  it("keeps showing the cached status when a poll fails", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ inFlight: 2, maxParallel: 3, slots: 1 }),
      isLoading: false,
      isError: true,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.queryByText("Failed to load Autopilot status.")).not.toBeInTheDocument();
    expect(screen.getByTestId("autopilot-in-flight")).toHaveTextContent("of 3 slot(s) in use");
  });

  it("offers Retry when the status fails to load", async () => {
    const refetch = vi.fn();
    mockUseAutopilot.mockReturnValue({ data: undefined, isLoading: false, isError: true, refetch });

    renderWithProviders(<AutopilotPage />);

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalledOnce();
  });

  it("renders the in-flight count and slots", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ inFlight: 2, maxParallel: 3, slots: 1 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const inFlight = screen.getByTestId("autopilot-in-flight");
    expect(inFlight).toHaveTextContent("2");
    expect(inFlight).toHaveTextContent("of 3 slot(s) in use");
    expect(inFlight).toHaveTextContent("1 free");
  });

  it("renders why-idle reasons when present", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ whyIdle: ["Epic 'Billing' — no tasks defined"] }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-why-idle")).toHaveTextContent(
      "Epic 'Billing' — no tasks defined"
    );
  });

  it("shows a not-idle message when why-idle is empty", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ whyIdle: [] }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-why-idle")).toHaveTextContent("Not idle");
  });

  it("headings are section labels", () => {
    mockUseAutopilot.mockReturnValue({ data: makeStatus({}), isLoading: false, isError: false });
    renderWithProviders(<AutopilotPage />);
    expect(screen.getByRole("heading", { level: 2, name: "Next up" })).toHaveAttribute(
      "data-slot",
      "section-heading",
    );
  });

  it("renders next-up, awaiting-you, and needs-attention task refs", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        nextUp: [taskRef({ taskId: "t-1", title: "Next task", status: "ready" })],
        awaitingYou: [
          taskRef({ taskId: "t-2", title: "Parked task", runId: "run-1", status: "awaiting_human" }),
        ],
        needsAttention: [
          taskRef({ taskId: "t-3", title: "Failed task", runId: "run-2", status: "awaiting_retry" }),
        ],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-next-up")).toHaveTextContent("Next task");
    const awaitingYou = screen.getByTestId("autopilot-awaiting-you");
    expect(awaitingYou).toHaveTextContent("Parked task");
    expect(awaitingYou).toHaveTextContent("awaiting human");
    const needsAttention = screen.getByTestId("autopilot-needs-attention");
    expect(needsAttention).toHaveTextContent("Failed task");
    expect(needsAttention).toHaveTextContent("awaiting retry");
  });

  it("hovering a long task reference shows its full title", async () => {
    const user = userEvent.setup();
    const longTitle = "A very long task reference title that would otherwise be truncated";
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        nextUp: [taskRef({ taskId: "t-1", title: longTitle, status: "ready" })],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    await user.hover(screen.getByText(longTitle));

    await waitFor(() => {
      expect(screen.getAllByText(longTitle).length).toBeGreaterThanOrEqual(2);
    });
  });

  it("names held Tasks and links them to the Task rather than the finished run", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        heldTasks: [
          taskRef({ taskId: "t-9", title: "Settle the palette", runId: "run-9", status: "cancelled" }),
        ],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const held = screen.getByTestId("autopilot-held-tasks");
    expect(held).toHaveTextContent("Settle the palette");
    expect(held).toHaveTextContent("cancelled");
    // Deliberately the Task and not run-9: that run is over, and the control that clears the hold lives on the work item.
    expect(within(held).getByRole("link")).toHaveAttribute("href", "/tasks/t-9");
  });

  it("links a Story item that has no run yet to its Story", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ nextUp: [storyRef()] }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const nextUp = screen.getByTestId("autopilot-next-up");
    expect(nextUp).toHaveTextContent("Checkout");
    expect(within(nextUp).getByRole("link")).toHaveAttribute("href", "/roadmap/epics/epic-3/stories/story-7");
  });

  it("links a backlog Story in next up to its Story", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ nextUp: [storyRef({ title: "S", storyId: "s1", epicId: "e1" })] }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByRole("link", { name: "S" })).toHaveAttribute("href", "/roadmap/epics/e1/stories/s1");
  });

  it("links a Story run waiting on you to the run", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        awaitingYou: [storyRef({ title: "Checkout", runId: "run-5", status: "awaiting_human" })],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const awaitingYou = screen.getByTestId("autopilot-awaiting-you");
    expect(within(awaitingYou).getByRole("link")).toHaveAttribute("href", "/runs/run-5");
  });

  it("links a held Story to the Story, beside held Tasks", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        heldTasks: [
          taskRef({ taskId: "t-9", title: "Settle the palette", runId: "run-9", status: "cancelled" }),
          storyRef({ title: "Checkout", runId: "run-10", status: "failed" }),
          storyRef({ title: "Refunds", storyId: "story-8", runId: "run-11", status: "cancelled" }),
        ],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const hrefs = within(screen.getByTestId("autopilot-held-tasks"))
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual([
      "/tasks/t-9",
      "/roadmap/epics/epic-3/stories/story-7",
      "/roadmap/epics/epic-3/stories/story-8",
    ]);
    // Two refs with no taskId must not collide on their React key.
    expect(errorSpy.mock.calls.flat().join(" ")).not.toMatch(/same key/);
    errorSpy.mockRestore();
  });

  it("falls back to the run when a Story ref's Epic is unknown", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        heldTasks: [storyRef({ epicId: null, runId: "run-10", status: "failed" })],
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(within(screen.getByTestId("autopilot-held-tasks")).getByRole("link")).toHaveAttribute(
      "href",
      "/runs/run-10"
    );
  });

  it("says so when nothing is held", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ heldTasks: [] }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-held-tasks")).toHaveTextContent(
      "Nothing held by a finished run."
    );
  });

  it("shows the disengaged banner with the reason when present", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({
        engaged: false,
        disengagedReason: "Disengaged after 3 consecutive failures — the last failure was: boom",
      }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-disengaged-banner")).toHaveTextContent(
      "Disengaged after 3 consecutive failures — the last failure was: boom"
    );
  });

  it("does not show the disengaged banner when disengagedReason is null", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ disengagedReason: null }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.queryByTestId("autopilot-disengaged-banner")).not.toBeInTheDocument();
  });

  it("engages the Autopilot when the toggle is switched on from disengaged", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ engaged: false }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    await user.click(screen.getByTestId("autopilot-toggle"));

    expect(engageMutate).toHaveBeenCalled();
    expect(disengageMutate).not.toHaveBeenCalled();
  });

  it("disengages the Autopilot when the toggle is switched off from engaged", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ engaged: true }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    await user.click(screen.getByTestId("autopilot-toggle"));

    expect(disengageMutate).toHaveBeenCalled();
    expect(engageMutate).not.toHaveBeenCalled();
  });

  it("commits a new maxParallel value on blur", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxParallel: 2 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-parallel");
    await user.clear(input);
    await user.type(input, "5");
    await user.tab();

    expect(updateMutate).toHaveBeenCalledWith({ maxParallel: 5 });
  });

  it("does not commit when the value is unchanged", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxParallel: 2 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-parallel");
    await user.click(input);
    await user.tab();

    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("renders the max-awaiting-human input with a floor of 0", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxAwaitingHuman: 4 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-awaiting-human");
    expect(input).toHaveAttribute("min", "0");
    expect(input).toHaveValue(4);
  });

  it("commits a new maxAwaitingHuman value on blur", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxAwaitingHuman: 2 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-awaiting-human");
    await user.clear(input);
    await user.type(input, "5");
    await user.tab();

    expect(updateMutate).toHaveBeenCalledWith({ maxAwaitingHuman: 5 });
  });

  it("commits a new maxAwaitingHuman value on Enter", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxAwaitingHuman: 2 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-awaiting-human");
    await user.clear(input);
    await user.type(input, "5");
    await user.keyboard("{Enter}");

    expect(updateMutate).toHaveBeenCalledWith({ maxAwaitingHuman: 5 });
  });

  it("does not commit maxAwaitingHuman when the value is unchanged", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxAwaitingHuman: 2 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-awaiting-human");
    await user.click(input);
    await user.tab();

    expect(updateMutate).not.toHaveBeenCalled();
  });

  it("reverts maxAwaitingHuman on an invalid entry", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ maxAwaitingHuman: 3 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const input = screen.getByTestId("autopilot-max-awaiting-human");
    await user.clear(input);
    await user.type(input, "-1");
    await user.tab();

    expect(updateMutate).not.toHaveBeenCalled();
    expect(input).toHaveValue(3);
  });

  it("shows the awaiting-human count and limit", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ awaitingHuman: 2, maxAwaitingHuman: 5 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    const line = screen.getByTestId("autopilot-awaiting-human");
    expect(line).toHaveTextContent("2");
    expect(line).toHaveTextContent("of 5");
  });

  it("shows no limit when maxAwaitingHuman is 0", () => {
    mockUseAutopilot.mockReturnValue({
      data: makeStatus({ awaitingHuman: 0, maxAwaitingHuman: 0 }),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    expect(screen.getByTestId("autopilot-awaiting-human")).toHaveTextContent("no limit");
  });

  it("runs a manual tick when the tick button is clicked", async () => {
    const user = userEvent.setup();
    mockUseAutopilot.mockReturnValue({
      data: makeStatus(),
      isLoading: false,
      isError: false,
    });

    renderWithProviders(<AutopilotPage />);

    await user.click(screen.getByTestId("autopilot-tick"));

    expect(tickMutate).toHaveBeenCalled();
  });

  describe("the page's shape", () => {
    const enterIndex = (el: Element) => (el as HTMLElement).style.getPropertyValue("--enter-i");
    const loaded = (overrides: Partial<AutopilotStatus> = {}) => ({
      data: makeStatus(overrides),
      isLoading: false,
      isError: false,
    });

    it("what waits on a person comes first", () => {
      mockUseAutopilot.mockReturnValue(loaded());
      renderWithProviders(<AutopilotPage />);

      expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
        "Needs attention",
        "Awaiting you",
        "Held — waiting on you",
        "Why idle",
        "Next up",
        "Configuration",
      ]);
    });

    it("the facts sit on one meta line under the title, each read as one sentence", () => {
      mockUseAutopilot.mockReturnValue(
        loaded({ inFlight: 2, maxParallel: 3, slots: 1, awaitingHuman: 2, maxAwaitingHuman: 5 }),
      );
      renderWithProviders(<AutopilotPage />);

      const inFlight = screen.getByTestId("autopilot-in-flight");
      expect(inFlight.textContent).toBe("2 of 3 slot(s) in use — 1 free");
      expect(screen.getByTestId("autopilot-awaiting-human").textContent).toBe("2 awaiting human of 5");
      const meta = screen.getByTestId("autopilot-meta");
      expect(meta).toHaveAttribute("data-slot", "meta-line");
      expect(meta).toContainElement(inFlight);
      expect(document.querySelector('[data-slot="page-header-meta"]')).toContainElement(meta);
    });

    it("failures and the last tick join the meta line, the tick as a live time", () => {
      const lastTickAt = new Date(Date.now() - 2 * 60_000).toISOString();
      mockUseAutopilot.mockReturnValue(loaded({ consecutiveFailures: 2, lastTickAt }));
      renderWithProviders(<AutopilotPage />);

      const meta = screen.getByTestId("autopilot-meta");
      expect(within(meta).getByText("2 consecutive failure(s)")).toBeInTheDocument();
      const time = meta.querySelector("time")!;
      expect(time.textContent).toBe("last tick 2 minutes ago");
      expect(time).toHaveAttribute("dateTime", lastTickAt);
    });

    it("with no failures and no tick yet, the meta line holds only the two counts", () => {
      mockUseAutopilot.mockReturnValue(loaded({ consecutiveFailures: 0, lastTickAt: null }));
      renderWithProviders(<AutopilotPage />);

      expect(within(screen.getByTestId("autopilot-meta")).getAllByRole("listitem")).toHaveLength(2);
      expect(screen.queryByText(/last tick/i)).not.toBeInTheDocument();
    });

    it("Run tick sits beside the toggle on the title row", () => {
      mockUseAutopilot.mockReturnValue(loaded());
      renderWithProviders(<AutopilotPage />);

      const row = document.querySelector<HTMLElement>('[data-slot="page-header-row"]')!;
      const tick = within(row).getByTestId("autopilot-tick");
      const toggle = within(row).getByTestId("autopilot-toggle");
      expect(tick.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it("a ref's status reads in words, one space after its title", () => {
      mockUseAutopilot.mockReturnValue(
        loaded({ awaitingYou: [taskRef({ taskId: "t-2", title: "Parked task", runId: "run-1", status: "awaiting_human" })] }),
      );
      renderWithProviders(<AutopilotPage />);

      const row = within(screen.getByTestId("autopilot-awaiting-you")).getByRole("listitem");
      expect(row).toHaveAttribute("data-slot", "list-row");
      expect(row.textContent).toContain("Parked task awaiting human");
      expect(within(row).getByRole("link", { name: "Parked task" })).toHaveClass("min-w-0", "flex-1");
    });

    it("a ref with nowhere to go reads as plain text in the link's place (guard against an unlinked title losing its truncating width)", () => {
      mockUseAutopilot.mockReturnValue(loaded({ nextUp: [taskRef({ taskId: null, title: "Orphan task" })] }));
      renderWithProviders(<AutopilotPage />);

      const list = screen.getByTestId("autopilot-next-up");
      expect(within(list).queryByRole("link")).not.toBeInTheDocument();
      expect(within(list).getByText("Orphan task")).toHaveClass("min-w-0", "flex-1");
    });

    it("no section is a box", () => {
      mockUseAutopilot.mockReturnValue(
        loaded({
          nextUp: [taskRef({ taskId: "t-1" })],
          awaitingYou: [taskRef({ taskId: "t-2", runId: "run-2", status: "awaiting_human" })],
          needsAttention: [taskRef({ taskId: "t-3", runId: "run-3", status: "awaiting_retry" })],
          heldTasks: [taskRef({ taskId: "t-4", runId: "run-4", status: "cancelled" })],
        }),
      );
      renderWithProviders(<AutopilotPage />);

      expect(document.querySelector('[data-slot="card"]')).toBeNull();
    });

    it("loading then loaded keeps its hooks in order on one mounted page", () => {
      mockUseAutopilot.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      const { rerender } = renderWithProviders(<AutopilotPage />);
      const shell = document.querySelector('[data-slot="page-shell"]')!;
      expect(shell).toHaveAttribute("data-page-enter", "rise");
      const header = shell.firstElementChild;
      expect(header).toHaveClass("motion-enter");

      mockUseAutopilot.mockReturnValue(loaded());
      expect(() => rerender(<AutopilotPage />)).not.toThrow();
      expect(screen.getByTestId("autopilot-toggle")).toBeInTheDocument();
      expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
      // The header that rose while loading is the one shown loaded, so it neither rises again nor blinks.
      expect(shell.firstElementChild).toBe(header);
      expect(header).toHaveClass("motion-enter");
    });

    it("the page rises: the header at 0, the banner at 1, then sections", () => {
      mockUseAutopilot.mockReturnValue(loaded({ engaged: false, disengagedReason: "3 consecutive failures" }));
      renderWithProviders(<AutopilotPage />);

      const header = screen.getByRole("heading", { level: 1, name: "Autopilot" }).closest('[data-slot="page-header"]')!;
      expect(header).toHaveClass("motion-enter");
      expect(enterIndex(header)).toBe("0");
      const banner = screen.getByTestId("autopilot-disengaged-banner").parentElement!;
      expect(banner).toHaveClass("motion-enter");
      expect(enterIndex(banner)).toBe("1");
      const sections = [...document.querySelectorAll('[data-slot="page-shell"] > section')];
      expect(sections.map(enterIndex)).toEqual(["2", "3", "4", "5", "6", "7"]);
      sections.forEach((s) => expect(s).toHaveClass("motion-enter"));
    });
  });
});
