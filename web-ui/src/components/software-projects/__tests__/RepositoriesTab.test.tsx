import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RepositoriesTab from "@/components/software-projects/RepositoriesTab";

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({ ...baseAuth })),
}));

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => true),
}));

vi.mock("@/hooks/useGitRepos", () => ({
  useGitRepos: vi.fn(),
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

import { useAuth } from "@/components/AuthProvider";
import { useGitRepos } from "@/hooks/useGitRepos";
import type { PaginationParams } from "@/lib/types";

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>;
const mockUseGitRepos = vi.mocked(useGitRepos);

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

function makeRepo(id: string, url: string) {
  return {
    id,
    url,
    defaultBranch: "main",
    testCommand: "npm test",
    enableDocker: false,
    createdAt: "2025-01-01T00:00:00Z",
  };
}

const defaultPage = {
  data: {
    content: [makeRepo("repo-1", "https://github.com/test/repo")],
    totalPages: 1,
    number: 0,
  },
  isLoading: false,
} as unknown as ReturnType<typeof useGitRepos>;

const closed = { createOpen: false, onCreateOpenChange: vi.fn() };

describe("RepositoriesTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    closed.onCreateOpenChange = vi.fn();
    mockUseGitRepos.mockReset().mockReturnValue(defaultPage);
    mockUseAuth.mockReset().mockReturnValue({ ...baseAuth });
  });

  it("shows Edit/Delete buttons for admins", () => {
    renderWithProviders(<RepositoriesTab {...closed} />);

    expect(screen.getByText("test/repo")).toBeInTheDocument();
    expect(screen.getAllByTestId("repo-edit-button").length).toBeGreaterThan(0);
    expect(screen.getAllByTestId("repo-delete-button").length).toBeGreaterThan(0);
  });

  it("hides Edit/Delete row buttons for operators", () => {
    mockUseAuth.mockReturnValue({ ...baseAuth, role: "operator" });

    renderWithProviders(<RepositoriesTab {...closed} />);

    expect(screen.getByText("test/repo")).toBeInTheDocument();
    expect(screen.queryByTestId("repo-edit-button")).not.toBeInTheDocument();
    expect(screen.queryByTestId("repo-delete-button")).not.toBeInTheDocument();
  });

  it("each row's actions say which repo they act on", () => {
    mockUseGitRepos.mockReturnValue({
      data: {
        content: [
          makeRepo("repo-1", "https://github.com/test/alpha"),
          makeRepo("repo-2", "https://github.com/test/beta"),
        ],
        totalPages: 1,
        number: 0,
      },
      isLoading: false,
    } as unknown as ReturnType<typeof useGitRepos>);

    renderWithProviders(<RepositoriesTab {...closed} />);

    expect(screen.getByRole("button", { name: "Edit test/alpha" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete test/alpha" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit test/beta" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete test/beta" })).toBeInTheDocument();
  });

  it("opens its create dialog when told to, and reports a close", async () => {
    const user = userEvent.setup();
    const onCreateOpenChange = vi.fn();
    renderWithProviders(<RepositoriesTab createOpen onCreateOpenChange={onCreateOpenChange} />);

    expect(screen.getByRole("heading", { name: "New Git Repo" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(onCreateOpenChange).toHaveBeenCalledWith(false));
  });

  it("a list that shrinks under its page moves back to its last page", async () => {
    const pageAt = (p?: PaginationParams) =>
      ({
        data: { content: [makeRepo("repo-1", "https://github.com/test/repo")], totalPages: 2, number: p?.page ?? 0 },
        isLoading: false,
      }) as unknown as ReturnType<typeof useGitRepos>;
    mockUseGitRepos.mockImplementation(pageAt);
    const { rerender } = renderWithProviders(<RepositoriesTab {...closed} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Next page" }));
    const calls = mockUseGitRepos.mock.calls;
    expect(calls[calls.length - 1][0]?.page).toBe(1);

    // Page 1 no longer exists once the list shrinks to one page.
    mockUseGitRepos.mockImplementation(
      (p?: PaginationParams) =>
        ({
          data: { content: [], number: p?.page ?? 0, totalPages: 1 },
          isLoading: false,
        }) as unknown as ReturnType<typeof useGitRepos>,
    );
    rerender(<RepositoriesTab {...closed} />);

    const pages = mockUseGitRepos.mock.calls.map(([p]) => p?.page);
    expect(pages).toContain(1);
    expect(pages[pages.length - 1]).toBe(0);
  });
});
