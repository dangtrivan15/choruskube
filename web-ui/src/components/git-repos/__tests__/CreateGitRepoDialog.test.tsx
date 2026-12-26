import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import CreateGitRepoDialog from "@/components/git-repos/CreateGitRepoDialog";

const mockMutate = vi.fn();
vi.mock("@/hooks/useGitRepos", () => ({
  useCreateGitRepo: vi.fn(() => ({
    mutate: mockMutate,
    isPending: false,
    isError: false,
    reset: vi.fn(),
  })),
}));

vi.mock("@/hooks/useAgentRuntimes", () => ({
  useAgentRuntimes: () => ({
    data: {
      defaultRuntime: "claude-code",
      runtimes: [{ name: "claude-code", modelVendor: "anthropic", capabilities: [] }],
    },
  }),
}));

vi.mock("@/components/AuthProvider", () => ({
  useAuth: vi.fn(() => ({
    organizationId: "org-1",
    authenticated: true,
  })),
}));

vi.mock("@/hooks/useGitHubCredential", () => ({
  useGitHubCredential: vi.fn(() => ({ data: undefined, isLoading: true })),
}));

vi.mock("@/lib/oidc", () => ({
  isAuthEnabled: vi.fn(() => true),
}));

import { useGitHubCredential } from "@/hooks/useGitHubCredential";
import { isAuthEnabled } from "@/lib/oidc";
const mockUseGitHubCredential = useGitHubCredential as ReturnType<typeof vi.fn>;
const mockIsAuthEnabled = isAuthEnabled as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  mockMutate.mockReset();
  mockIsAuthEnabled.mockReturnValue(true);
});

describe("CreateGitRepoDialog", () => {
  it("does not show credential banner when credential is present", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("New Git Repo")).toBeInTheDocument();
    });

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows credential banner when no credential is configured", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: null });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeInTheDocument();
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "No GitHub credential is configured. Repositories may not be accessible. Configure one in your organization's integrations."
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("Settings");
    expect(screen.getByRole("alert")).toHaveAttribute("data-tone", "warning");
  });

  it("with auth off, the dialog neither looks up nor warns about an organization credential", async () => {
    mockIsAuthEnabled.mockReturnValue(false);
    mockUseGitHubCredential.mockReturnValue({ data: null });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText("New Git Repo")).toBeInTheDocument();
    });

    expect(mockUseGitHubCredential).toHaveBeenCalledWith("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("form remains usable when no credential is configured", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: null });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Repository URL/i)).toBeInTheDocument();
    });

    expect(screen.getByRole("button", { name: /Create/i })).toBeInTheDocument();
  });

  it("hides the custom dind image field until Enable Docker is checked", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByLabelText(/Enable Docker-in-Docker/i)).toBeInTheDocument();
    });
    expect(screen.queryByLabelText(/Custom dind image/i)).not.toBeInTheDocument();

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByLabelText(/Enable Docker-in-Docker/i));

    expect(screen.getByLabelText(/Custom dind image/i)).toBeInTheDocument();
  });

  it("includes the custom dind image in the submit payload", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });

    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);

    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await waitFor(() => {
      expect(screen.getByLabelText(/Repository URL/i)).toBeInTheDocument();
    });

    await user.type(screen.getByLabelText(/Repository URL/i), "https://github.com/org/repo");
    await user.click(screen.getByLabelText(/Enable Docker-in-Docker/i));
    await user.type(screen.getByLabelText(/Custom dind image/i), "registry.example/dind:custom");
    await user.click(screen.getByRole("button", { name: /Create/i }));

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({
        enableDocker: true,
        dindImage: "registry.example/dind:custom",
      }),
      expect.anything()
    );
  });

  it("sends the memory requests, the dind one only while Docker is enabled", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });
    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.type(screen.getByLabelText(/Repository URL/i), "https://github.com/org/repo");
    await user.type(screen.getByLabelText(/Agent memory request/i), "1792Mi");
    expect(screen.queryByLabelText(/Dind memory request/i)).not.toBeInTheDocument();
    await user.click(screen.getByLabelText(/Enable Docker-in-Docker/i));
    await user.type(screen.getByLabelText(/Dind memory request/i), "256Mi");
    await user.click(screen.getByRole("button", { name: /Create/i }));

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentMemoryRequest: "1792Mi", dindMemoryRequest: "256Mi" }),
      expect.anything()
    );
  });

  it("sends null memory requests when they are left empty", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });
    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.type(screen.getByLabelText(/Repository URL/i), "https://github.com/org/repo");
    await user.click(screen.getByRole("button", { name: /Create/i }));

    expect(mockMutate).toHaveBeenCalledWith(
      expect.objectContaining({ agentMemoryRequest: null, dindMemoryRequest: null }),
      expect.anything()
    );
  });

  it("sends the picked runtime and omits the field when none is picked", async () => {
    mockUseGitHubCredential.mockReturnValue({ data: { id: "cred-1", credentialType: "pat" } });
    renderWithProviders(<CreateGitRepoDialog open={true} onOpenChange={vi.fn()} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });

    await user.type(screen.getByLabelText(/Repository URL/i), "https://github.com/org/repo");
    await user.click(screen.getByRole("button", { name: /Create/i }));
    expect(mockMutate.mock.calls[0][0].runtime).toBeUndefined();

    await user.click(screen.getByTestId("runtime-select"));
    await user.click(screen.getByTestId("runtime-option-claude-code"));
    await user.click(screen.getByRole("button", { name: /Create/i }));
    expect(mockMutate.mock.calls[1][0]).toEqual(expect.objectContaining({ runtime: "claude-code" }));
  });
});
