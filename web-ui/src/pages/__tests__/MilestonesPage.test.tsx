import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createTestHookWrapper, renderWithProviders } from "@/__tests__/test-utils";
import MilestonesPage from "@/pages/MilestonesPage";
import type {
  MilestoneResponse,
  MilestoneAtRiskItemsResponse,
  PageResponse,
  SoftwareProject,
} from "@/lib/types";

vi.mock("@/lib/api", async () => ({
  ...(await vi.importActual<typeof import("@/lib/api")>("@/lib/api")),
  api: {
    get: vi.fn(),
    getPage: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/lib/toast-messages", () => ({
  showMutationToast: vi.fn((message: string, variant: string) => ({
    id: "mock-id",
    timestamp: Date.now(),
    message,
    variant,
  })),
}));

import { api } from "@/lib/api";

const mockApi = api as unknown as {
  get: ReturnType<typeof vi.fn>;
  getPage: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  put: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
  delete: ReturnType<typeof vi.fn>;
};

const softwareProjects: SoftwareProject[] = [
  {
    id: "r1",
    name: "backend-api",
    type: "git_repo",
    agentImage: null,
    description: null,
    runtimeRequirements: { agentImage: null, enableDocker: false },
    runtime: null,
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
  },
];

function makeMilestone(overrides: Partial<MilestoneResponse> = {}): MilestoneResponse {
  return {
    id: "m1",
    name: "Q3 Launch",
    description: null,
    softwareProjectId: "r1",
    targetDate: "2020-01-01",
    epicCount: 1,
    progress: { totalTasks: 4, doneTasks: 1, inProgressTasks: 1, notStartedTasks: 2 },
    atRisk: false,
    atRiskItemCount: 0,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function makeMilestonesPage(content: MilestoneResponse[]): PageResponse<MilestoneResponse> {
  return {
    content,
    totalElements: content.length,
    totalPages: 1,
    size: 100,
    number: 0,
    first: true,
    last: true,
    empty: content.length === 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockApi.getPage.mockReset();
  fireEvent.pointerDown(document);
  mockApi.get.mockImplementation((path: string) => {
    if (path === "/software-projects") return Promise.resolve(softwareProjects);
    return Promise.reject(new Error(`unexpected GET ${path}`));
  });
});

describe("MilestonesPage", () => {
  it("shows the at-risk badge and progress bar for an at-risk milestone", async () => {
    const atRisk = makeMilestone({
      id: "m-at-risk",
      name: "At Risk Milestone",
      atRisk: true,
      atRiskItemCount: 2,
    });
    mockApi.getPage.mockResolvedValueOnce(makeMilestonesPage([atRisk]));

    renderWithProviders(<MilestonesPage />);

    await waitFor(() => expect(screen.getByText("At Risk Milestone")).toBeInTheDocument());
    expect(screen.getByTestId("milestone-at-risk-badge")).toHaveTextContent("At Risk (2)");
    expect(screen.getByTestId("milestone-progress-bar")).toHaveAttribute("title", "1/4 tasks done");
    expect(screen.getByText("1/4")).toBeInTheDocument();
  });

  it("shows no at-risk badge or toggle for a milestone that is not at risk", async () => {
    const notAtRisk = makeMilestone({
      id: "m-safe",
      name: "Safe Milestone",
      atRisk: false,
      atRiskItemCount: 0,
    });
    mockApi.getPage.mockResolvedValueOnce(makeMilestonesPage([notAtRisk]));

    renderWithProviders(<MilestonesPage />);

    await waitFor(() => expect(screen.getByText("Safe Milestone")).toBeInTheDocument());
    expect(screen.queryByTestId("milestone-at-risk-badge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("milestone-at-risk-toggle")).not.toBeInTheDocument();
  });

  it("expanding an at-risk milestone's row fetches and lists its at-risk items", async () => {
    const atRisk = makeMilestone({
      id: "m-drilldown",
      name: "Drilldown Milestone",
      atRisk: true,
      atRiskItemCount: 1,
    });
    mockApi.getPage.mockResolvedValueOnce(makeMilestonesPage([atRisk]));
    const atRiskItems: MilestoneAtRiskItemsResponse = {
      items: [
        {
          id: "epic-1",
          tier: "EPIC",
          title: "Overdue Epic",
          targetDate: "2020-01-01",
          status: "backlog",
        },
      ],
    };
    mockApi.get.mockImplementation((path: string) => {
      if (path === "/software-projects") return Promise.resolve(softwareProjects);
      if (path === "/milestones/m-drilldown/at-risk-items") return Promise.resolve(atRiskItems);
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });

    renderWithProviders(<MilestonesPage />);
    await waitFor(() => expect(screen.getByText("Drilldown Milestone")).toBeInTheDocument());

    // Nothing is fetched for the drill-down until the row is expanded.
    expect(mockApi.get).not.toHaveBeenCalledWith("/milestones/m-drilldown/at-risk-items");

    const user = userEvent.setup();
    const toggle = screen.getByTestId("milestone-at-risk-toggle");
    expect(toggle).toHaveAttribute("data-slot", "button");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    await waitFor(() =>
      expect(mockApi.get).toHaveBeenCalledWith("/milestones/m-drilldown/at-risk-items")
    );
    expect(await screen.findByText("Overdue Epic")).toBeInTheDocument();
    expect(screen.getByTestId("milestone-at-risk-item")).toHaveTextContent("EPIC");
  });

  it("says the load failed, with Retry, and never the empty copy, when the listing errors", async () => {
    mockApi.getPage.mockRejectedValue(new Error("boom"));

    renderWithProviders(<MilestonesPage />);

    await waitFor(() => expect(screen.getByText("Failed to load milestones.")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByTestId("milestone-list-empty")).not.toBeInTheDocument();
  });

  it("the breadcrumb names the Roadmap above the title and links to it", async () => {
    mockApi.getPage.mockResolvedValue(makeMilestonesPage([makeMilestone()]));
    renderWithProviders(<MilestonesPage />);
    const crumb = await screen.findByTestId("milestones-breadcrumb-roadmap");
    expect(crumb).toHaveAttribute("href", "/roadmap");
    expect(crumb).toHaveTextContent("Roadmap");
    expect(crumb.closest('[data-slot="page-header-breadcrumb"]')).not.toBeNull();
    expect(crumb.closest("nav")).toHaveAttribute("aria-label", "Roadmap");
    expect(screen.queryByText("Back to Roadmap")).toBeNull();
  });

  it("a failed at-risk load says so with Retry, never the empty copy", async () => {
    mockApi.getPage.mockResolvedValue(
      makeMilestonesPage([makeMilestone({ id: "m-x", atRisk: true, atRiskItemCount: 1 })]),
    );
    let calls = 0;
    mockApi.get.mockImplementation((path: string) => {
      if (path === "/software-projects") return Promise.resolve(softwareProjects);
      if (path === "/milestones/m-x/at-risk-items") {
        calls += 1;
        if (calls === 1) return Promise.reject(new Error("boom"));
        return Promise.resolve({
          items: [{ id: "e1", tier: "EPIC", title: "Late", targetDate: "2020-01-01", status: "in_progress" }],
        });
      }
      return Promise.reject(new Error(`unexpected GET ${path}`));
    });
    const user = userEvent.setup();
    renderWithProviders(<MilestonesPage />);
    await user.click(await screen.findByTestId("milestone-at-risk-toggle"));
    expect(await screen.findByTestId("milestone-at-risk-error")).toHaveTextContent("Failed to load at-risk items.");
    expect(screen.queryByTestId("milestone-at-risk-empty")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("milestone-at-risk-item")).toHaveTextContent("in progress");
  });

  it("each at-risk item reads as one sentence", async () => {
    mockApi.getPage.mockResolvedValue(
      makeMilestonesPage([makeMilestone({ id: "m-x", atRisk: true, atRiskItemCount: 1 })]),
    );
    mockApi.get.mockImplementation((path: string) => {
      if (path === "/software-projects") return Promise.resolve(softwareProjects);
      return Promise.resolve({
        items: [{ id: "e1", tier: "EPIC", title: "Overdue Epic", targetDate: "2020-01-01", status: "in_progress" }],
      });
    });
    const user = userEvent.setup();
    renderWithProviders(<MilestonesPage />);
    await user.click(await screen.findByTestId("milestone-at-risk-toggle"));
    expect((await screen.findByTestId("milestone-at-risk-item")).textContent).toContain("EPIC Overdue Epic");
  });

  it("each row's edit and delete buttons say which milestone they act on", async () => {
    mockApi.getPage.mockResolvedValue(makeMilestonesPage([makeMilestone()]));
    renderWithProviders(<MilestonesPage />);
    expect(await screen.findByRole("button", { name: "Edit Q3 Launch" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete Q3 Launch" })).toBeInTheDocument();
  });

  it("the table rises as one unit after the header", async () => {
    mockApi.getPage.mockResolvedValue(makeMilestonesPage([makeMilestone()]));
    renderWithProviders(<MilestonesPage />);
    await screen.findByTestId("milestone-item");
    const wrapper = screen.getByTestId("milestone-list").closest(".motion-enter") as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper.style.getPropertyValue("--enter-i")).toBe("1");
    expect(document.querySelectorAll("tr.motion-enter")).toHaveLength(0);
  });

  it("loading then loaded keeps one mounted page", async () => {
    let resolve!: (p: PageResponse<MilestoneResponse>) => void;
    mockApi.getPage.mockReturnValue(new Promise((r) => (resolve = r)));
    renderWithProviders(<MilestonesPage />);
    const shell = document.querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "rise");
    await act(async () => resolve(makeMilestonesPage([makeMilestone()])));
    expect(document.querySelector('[data-slot="page-shell"]')).toBe(shell);
    expect(await screen.findByTestId("milestone-item")).toBeInTheDocument();
  });

  it("an expanded drill-down stays open when the milestones refetch (guard)", async () => {
    const expandedM = makeMilestone({ id: "m-old", name: "Old", atRisk: true, atRiskItemCount: 1 });
    const newM = makeMilestone({ id: "m-new", name: "New", atRisk: true, atRiskItemCount: 1 });
    mockApi.getPage
      .mockResolvedValueOnce(makeMilestonesPage([expandedM]))
      .mockResolvedValue(makeMilestonesPage([newM, expandedM]));
    mockApi.get.mockImplementation((path: string) => {
      if (path === "/software-projects") return Promise.resolve(softwareProjects);
      return Promise.resolve({ items: [] });
    });
    const { queryClient, wrapper } = createTestHookWrapper();
    const user = userEvent.setup();
    render(<MilestonesPage />, { wrapper });
    await user.click(await screen.findByTestId("milestone-at-risk-toggle"));
    expect(screen.getByTestId("milestone-at-risk-toggle")).toHaveAttribute("aria-expanded", "true");

    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ["milestones", { softwareProjectId: undefined }] });
    });

    await waitFor(() => expect(screen.getAllByTestId("milestone-item")).toHaveLength(2));
    const [first, second] = screen.getAllByTestId("milestone-at-risk-toggle");
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByTestId("milestone-at-risk-drilldown")).toHaveLength(1);
  });
});
