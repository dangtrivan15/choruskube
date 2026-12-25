import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import SoftwareProjectsPage from "@/pages/SoftwareProjectsPage";

// Mock auth so role-gated controls render predictably.
vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({ ...baseAuth })),
}));

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => true),
}));

// Stub out the data hooks so we don't need a real API or QueryClient round-trip.
vi.mock("@/hooks/useGitRepos", () => ({
  useGitRepos: vi.fn().mockReturnValue({
    data: { content: [], totalPages: 0, number: 0 },
    isLoading: false,
  }),
  useCreateGitRepo: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateGitRepo: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useDeleteGitRepo: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

// RepoGroupsTab now hits useRepoGroups + the create/update/delete mutations —
// stub them so the page test stays presentational and doesn't try to touch the
// real API.
vi.mock("@/hooks/useRepoGroups", () => ({
  useRepoGroups: vi.fn().mockReturnValue({ data: [], isLoading: false }),
  useCreateRepoGroup: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateRepoGroup: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useUpdateRepoGroupTestScope: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
  useDeleteRepoGroup: vi.fn().mockReturnValue({
    mutate: vi.fn(),
    isPending: false,
    isError: false,
    reset: vi.fn(),
  }),
}));

import { useAuth } from "@/components/AuthProvider";

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;

const baseAuth = {
  authenticated: true,
  token: "test-token",
  username: "testuser",
  roles: [],
  organizationId: "org-1",
  organizationSlug: "test-org",
  role: "org-admin" as string | null,
  platformAdmin: false,
  logout: vi.fn(),
};

describe("SoftwareProjectsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fireEvent.pointerDown(document);
    mockUseAuth.mockReturnValue({ ...baseAuth });
  });

  function titleRow(): HTMLElement {
    return document.querySelector<HTMLElement>('[data-slot="page-header-row"]')!;
  }

  it("renders the page header titled 'Software Projects'", () => {
    renderWithProviders(<SoftwareProjectsPage />);

    expect(
      screen.getByRole("heading", { name: "Software Projects", level: 1 }),
    ).toBeInTheDocument();
  });

  it("renders both tab buttons in order: Repo Groups, Repositories", () => {
    renderWithProviders(<SoftwareProjectsPage />);

    const tabButtons = screen.getAllByRole("tab");
    expect(tabButtons.map((b) => b.textContent)).toEqual([
      "Repo Groups",
      "Repositories",
    ]);
  });

  it("marks the Repo Groups tab selected on initial render", () => {
    renderWithProviders(<SoftwareProjectsPage />);

    expect(screen.getByRole("tab", { name: "Repo Groups" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("defaults to the Repo Groups tab on initial render", () => {
    renderWithProviders(<SoftwareProjectsPage />);

    // The title row's "New Group" proves the Repo Groups tab is the active one.
    expect(screen.getByText("New Group")).toBeInTheDocument();
    expect(screen.queryByText("New Repo")).not.toBeInTheDocument();
  });

  it("switches to the Repositories tab when its button is clicked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SoftwareProjectsPage />);

    await user.click(screen.getByRole("tab", { name: "Repositories" }));

    expect(screen.getByText("New Repo")).toBeInTheDocument();
    // The Repo Groups action leaves the title row with its tab.
    expect(screen.queryByText("New Group")).not.toBeInTheDocument();
  });

  it("the active tab's create action sits on the title row", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SoftwareProjectsPage />);

    expect(within(titleRow()).getByRole("button", { name: "New Group" })).toBeInTheDocument();
    expect(within(titleRow()).queryByRole("button", { name: "New Repo" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Repositories" }));

    expect(within(titleRow()).getByRole("button", { name: "New Repo" })).toBeInTheDocument();
    expect(within(titleRow()).queryByRole("button", { name: "New Group" })).not.toBeInTheDocument();
  });

  it("viewers see no create action", async () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, role: "viewer" });
    const user = userEvent.setup();
    renderWithProviders(<SoftwareProjectsPage />);

    expect(screen.queryByRole("button", { name: "New Group" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Repositories" }));
    expect(screen.queryByRole("button", { name: "New Repo" })).not.toBeInTheDocument();
  });

  it("New Group opens its dialog from the title row", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SoftwareProjectsPage />);

    await user.click(within(titleRow()).getByRole("button", { name: "New Group" }));

    expect(await screen.findByRole("dialog")).toHaveTextContent("New Repo Group");
  });

  it("New Repo opens its dialog from the title row", async () => {
    const user = userEvent.setup();
    renderWithProviders(<SoftwareProjectsPage />);

    await user.click(screen.getByRole("tab", { name: "Repositories" }));
    await user.click(within(titleRow()).getByRole("button", { name: "New Repo" }));

    expect(await screen.findByRole("heading", { name: "New Git Repo" })).toBeInTheDocument();
  });

  it("the tab set rises as one unit after the header", () => {
    renderWithProviders(<SoftwareProjectsPage />);

    const tabs = screen.getByRole("tablist").closest(".motion-enter") as HTMLElement;
    expect(tabs).not.toBeNull();
    expect(tabs.style.getPropertyValue("--enter-i")).toBe("1");
    expect(document.querySelector('[data-slot="page-shell"]')).toHaveAttribute("data-page-enter", "rise");
  });
});
