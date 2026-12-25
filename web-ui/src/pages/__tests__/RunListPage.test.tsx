import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import { PAGE_ENTER_SETTLE_MS } from "@/hooks/usePageEnter";
import RunListPage from "@/pages/RunListPage";
import type { PaginationParams, RunSummary } from "@/lib/types";

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({ ...baseAuth })),
}));

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => true),
}));

vi.mock("@/hooks/useRuns", () => ({
  useRuns: vi.fn(),
  useStartRun: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
  }),
}));

vi.mock("@/hooks/useTemplates", () => ({
  useTemplates: vi.fn().mockReturnValue({
    data: [],
    isLoading: false,
  }),
}));

vi.mock("@/hooks/useGitRepos", () => ({
  useGitRepos: vi.fn().mockReturnValue({
    data: { content: [] },
    isLoading: false,
  }),
}));

import { useAuth } from "@/components/AuthProvider";
import { isAuthEnabled } from "@/lib/oidc";
import { useRuns } from "@/hooks/useRuns";

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockIsAuthEnabled = isAuthEnabled as ReturnType<typeof vi.fn>;
const mockUseRuns = useRuns as ReturnType<typeof vi.fn>;

const baseAuth = {
  authenticated: true,
  token: "test-token",
  username: "testuser",
  roles: [],
  organizationId: "org-1",
  organizationSlug: "test-org",
  role: "operator" as string | null,
  platformAdmin: false,
  logout: vi.fn(),
};

function makeRun(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    id: "run-1",
    graphTemplateId: "tpl-1",
    templateName: "Feature Development",
    name: "Add dark mode",
    status: "running",
    startedAt: "2026-03-01T10:00:00Z",
    completedAt: null,
    createdAt: "2026-03-01T09:59:00Z",
    autopilotId: null,
    softwareProject: null,
    storySpecVersion: null,
    ...overrides,
  };
}

function page(runs: RunSummary[], number = 0, totalPages = 1) {
  return { content: runs, totalElements: runs.length, totalPages, number, size: 20, first: true, last: true, empty: runs.length === 0 };
}

const emptyResult = { data: page([]), isLoading: false, isError: false, refetch: vi.fn() };
const loaded = (...runs: RunSummary[]) => ({ data: page(runs), isLoading: false, isError: false, refetch: vi.fn() });
const enterIndex = (el: Element) => (el as HTMLElement).style.getPropertyValue("--enter-i");

describe("RunListPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fireEvent.pointerDown(document);
    mockUseRuns.mockReset().mockReturnValue(emptyResult);
    mockIsAuthEnabled.mockReturnValue(true);
    mockUseAuth.mockReturnValue({ ...baseAuth, role: "operator" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows Start Run button for operators", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, role: "operator" });

    renderWithProviders(<RunListPage />);

    expect(screen.getByTestId("start-run-button")).toBeInTheDocument();
  });

  it("filters the run list by blocked", async () => {
    renderWithProviders(<RunListPage />);

    await userEvent.click(screen.getByTestId("run-list-status-filter"));

    expect(await screen.findByRole("option", { name: "Blocked" })).toBeInTheDocument();
  });

  it("hides Start Run button for viewers", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, role: "viewer" });

    renderWithProviders(<RunListPage />);

    expect(screen.queryByTestId("start-run-button")).not.toBeInTheDocument();
  });

  it("shows Start Run button when auth is disabled (dev mode)", () => {
    mockIsAuthEnabled.mockReturnValue(false);
    mockUseAuth.mockReturnValue({ ...baseAuth, role: null });

    renderWithProviders(<RunListPage />);

    expect(screen.getByTestId("start-run-button")).toBeInTheDocument();
  });

  it("Start Run sits on the title row; the status filter and Sort sit on the toolbar row", () => {
    renderWithProviders(<RunListPage />);
    const row = document.querySelector<HTMLElement>('[data-slot="page-header-row"]')!;
    const toolbar = document.querySelector<HTMLElement>('[data-slot="page-header-toolbar"]')!;
    expect(within(row).getByTestId("start-run-button")).toBeInTheDocument();
    expect(within(toolbar).getByTestId("run-list-status-filter")).toHaveAttribute("aria-label", "Filter by status");
    expect(within(toolbar).getByTestId("sort-dropdown")).toBeInTheDocument();
    expect(within(toolbar).getByTestId("sort-dropdown").parentElement).toHaveClass("ml-auto");
  });

  it("the status filter and Sort name their choice in words, at rest and after a pick", async () => {
    renderWithProviders(<RunListPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const shown = (testId: string) =>
      screen.getByTestId(testId).querySelector('[data-slot="select-value"]')!.textContent;
    expect(shown("run-list-status-filter")).toBe("All statuses");
    expect(shown("sort-dropdown")).toBe("Default sort");

    await user.click(screen.getByTestId("run-list-status-filter"));
    await user.click(await screen.findByRole("option", { name: "Awaiting Human" }));
    await user.click(screen.getByTestId("sort-dropdown"));
    await user.click(await screen.findByRole("option", { name: "Name A-Z" }));

    expect(shown("run-list-status-filter")).toBe("Awaiting Human");
    expect(shown("sort-dropdown")).toBe("Name A-Z");
  });

  it("changing the status filter or the sort goes back to the first page", async () => {
    mockUseRuns.mockImplementation((_status: string | undefined, _name: undefined, p: PaginationParams) => ({
      data: page([makeRun()], p.page, 3),
      isLoading: false,
      isError: false,
      refetch: vi.fn(),
    }));
    renderWithProviders(<RunListPage />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const lastCall = () => mockUseRuns.mock.calls[mockUseRuns.mock.calls.length - 1];

    await user.click(screen.getByRole("button", { name: "Next page" }));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(lastCall()[2].page).toBe(2);
    await user.click(screen.getByTestId("run-list-status-filter"));
    await user.click(await screen.findByRole("option", { name: "Blocked" }));
    expect(lastCall()).toEqual(["blocked", undefined, { page: 0, size: 20, sort: null }]);

    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(lastCall()[2].page).toBe(1);
    await user.click(screen.getByTestId("sort-dropdown"));
    await user.click(await screen.findByRole("option", { name: "Name A-Z" }));
    expect(lastCall()).toEqual([
      "blocked",
      undefined,
      { page: 0, size: 20, sort: { field: "name", direction: "asc" } },
    ]);
  });

  it("the page rises: the header at 0, then rows from 1", () => {
    mockUseRuns.mockReturnValue(loaded(makeRun({ id: "a" }), makeRun({ id: "b", name: "Other" })));
    renderWithProviders(<RunListPage />);
    const header = screen.getByTestId("run-list-heading").closest('[data-slot="page-header"]')!;
    expect(header).toHaveClass("motion-enter");
    expect(enterIndex(header)).toBe("0");
    const rows = screen.getAllByTestId("run-row");
    expect(rows.map(enterIndex)).toEqual(["1", "2"]);
    expect(rows[0]).toHaveClass("motion-enter");
    expect(screen.getByTestId("run-list-table")).toHaveAttribute("data-slot", "paged-list");
    expect(screen.getByTestId("run-list-table")).not.toHaveClass("motion-enter");
  });

  it("loading then loaded keeps one mounted page and the rows rise", () => {
    mockUseRuns.mockReturnValue({ data: undefined, isLoading: true, isError: false, refetch: vi.fn() });
    const { rerender } = renderWithProviders(<RunListPage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    mockUseRuns.mockReturnValue(loaded(makeRun()));
    rerender(<RunListPage />);
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(enterIndex(screen.getByTestId("run-row"))).toBe("1");
  });

  it("rows mounted after the page settled appear in place (regression guard)", () => {
    vi.useFakeTimers();
    mockUseRuns.mockReturnValue(loaded(makeRun()));
    const { rerender } = renderWithProviders(<RunListPage />);
    act(() => {
      vi.advanceTimersByTime(PAGE_ENTER_SETTLE_MS);
    });
    const shell = document.querySelector('[data-slot="page-shell"]')!;
    expect(shell).toHaveAttribute("data-page-enter", "done");
    mockUseRuns.mockReturnValue(loaded(makeRun({ id: "run-2", name: "Later" })));
    rerender(<RunListPage />);
    expect(screen.getByText("Later")).toBeInTheDocument();
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(shell).toHaveAttribute("data-page-enter", "done");
  });

  it("a failed load says so with Retry and never the empty copy (guard against a failed load reading as empty)", async () => {
    const refetch = vi.fn();
    mockUseRuns.mockReturnValue({
      data: undefined,
      isLoading: false,
      isError: true,
      error: new Error("Network error"),
      refetch,
    });
    renderWithProviders(<RunListPage />);
    expect(screen.getByText("Failed to load runs: Network error")).toBeInTheDocument();
    expect(screen.queryByText("No runs found.")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refetch).toHaveBeenCalled();
  });

  it("an empty load says No runs found.", () => {
    renderWithProviders(<RunListPage />);
    expect(screen.getByTestId("run-list-empty")).toHaveTextContent("No runs found.");
  });

  it("a failed refetch keeps the rows already shown (guard)", () => {
    mockUseRuns.mockReturnValue({
      ...loaded(makeRun({ name: "Still here" })),
      isError: true,
      error: new Error("Network error"),
    });
    renderWithProviders(<RunListPage />);
    expect(screen.getByText("Still here")).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load runs/)).not.toBeInTheDocument();
  });
});
