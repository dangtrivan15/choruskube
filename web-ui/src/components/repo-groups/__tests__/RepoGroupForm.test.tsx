import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RepoGroupForm from "@/components/repo-groups/RepoGroupForm";

vi.mock("@/hooks/useAgentRuntimes", () => ({
  useAgentRuntimes: () => ({
    data: {
      defaultRuntime: "claude-code",
      runtimes: [{ name: "claude-code", modelVendor: "anthropic", capabilities: [] }],
    },
  }),
}));

const availableRepos = [
  { id: "r1", name: "r1" },
  { id: "r2", name: "r2" },
];

describe("RepoGroupForm", () => {
  it("clicking a member's label toggles its checkbox", async () => {
    const user = userEvent.setup();
    renderWithProviders(<RepoGroupForm availableRepos={availableRepos} onSubmit={vi.fn()} />);

    await user.click(screen.getByText("r2"));
    expect(screen.getByLabelText(/r2/i)).toBeChecked();
    await user.click(screen.getByText("r2"));
    expect(screen.getByLabelText(/r2/i)).not.toBeChecked();
  });

  it("save is disabled until at least one member is selected", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    // Save starts disabled (name empty, no members).
    const saveButton = screen.getByRole("button", { name: /save/i });
    expect(saveButton).toBeDisabled();

    // Fill the name — still disabled because no members are selected yet.
    await user.type(screen.getByLabelText(/name/i), "g");
    expect(saveButton).toBeDisabled();

    // Pick a member — now Save unlocks.
    await user.click(screen.getByLabelText(/r1/i));
    expect(saveButton).toBeEnabled();
  });

  it("submit emits payload with members in selected order", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    await user.type(screen.getByLabelText(/name/i), "g");
    // Click r2 first, then r1 — selection order should win, NOT availableRepos order.
    await user.click(screen.getByLabelText(/r2/i));
    await user.click(screen.getByLabelText(/r1/i));

    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "g",
        memberRepoIds: ["r2", "r1"],
      }),
    );
  });

  it("seeds form from `initial` and preserves member order on submit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm
        initial={{
          name: "preset",
          agentImage: "img:1",
          description: "desc",
          memberRepoIds: ["r2", "r1"],
        }}
        availableRepos={availableRepos}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByLabelText(/name/i)).toHaveValue("preset");
    expect(screen.getByLabelText(/agent image/i)).toHaveValue("img:1");
    expect(screen.getByLabelText(/description/i)).toHaveValue("desc");
    expect(screen.getByLabelText(/r2/i)).toBeChecked();
    expect(screen.getByLabelText(/r1/i)).toBeChecked();

    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "preset",
        agentImage: "img:1",
        description: "desc",
        memberRepoIds: ["r2", "r1"],
      }),
    );
  });

  it("hides the custom dind image field until Enable Docker is checked", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    // Docker off by default → the dind field is gated, mirroring the GitRepo dialog.
    expect(screen.getByLabelText(/enable docker-in-docker/i)).toBeInTheDocument();
    expect(screen.queryByLabelText(/custom dind image/i)).not.toBeInTheDocument();

    await user.click(screen.getByLabelText(/enable docker-in-docker/i));

    expect(screen.getByLabelText(/custom dind image/i)).toBeInTheDocument();
  });

  it("checking Enable Docker submits enableDocker:true and the revealed dind image", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    await user.type(screen.getByLabelText(/name/i), "g");
    await user.click(screen.getByLabelText(/r1/i));
    await user.click(screen.getByLabelText(/enable docker-in-docker/i));
    await user.type(
      screen.getByLabelText(/custom dind image/i),
      "registry.example/dind:custom",
    );
    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        enableDocker: true,
        dindImage: "registry.example/dind:custom",
      }),
    );
  });

  it("submits enableDocker:false and no dind image when Docker is off", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    await user.type(screen.getByLabelText(/name/i), "g");
    await user.click(screen.getByLabelText(/r1/i));
    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ enableDocker: false, dindImage: undefined }),
    );
  });

  it("seeds the dind field from `initial` when Docker is enabled", () => {
    renderWithProviders(
      <RepoGroupForm
        initial={{ name: "preset", enableDocker: true, dindImage: "seeded/dind:tag" }}
        availableRepos={availableRepos}
        onSubmit={vi.fn()}
      />,
    );

    expect(screen.getByLabelText(/enable docker-in-docker/i)).toBeChecked();
    expect(screen.getByLabelText(/custom dind image/i)).toHaveValue("seeded/dind:tag");
  });

  it("submits the agent memory request, and the dind one only while Docker is enabled", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(<RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />);

    await user.type(screen.getByLabelText(/^name/i), "g");
    await user.click(screen.getByLabelText(/r1/i));
    await user.type(screen.getByLabelText(/agent memory request/i), "4Gi");
    expect(screen.queryByLabelText(/dind memory request/i)).not.toBeInTheDocument();
    await user.click(screen.getByLabelText(/enable docker-in-docker/i));
    await user.type(screen.getByLabelText(/dind memory request/i), "3Gi");
    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ agentMemoryRequest: "4Gi", dindMemoryRequest: "3Gi" }),
    );
  });

  it("seeds the memory requests from `initial` and sends null for an empty one", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm
        initial={{ name: "preset", memberRepoIds: ["r1"], agentMemoryRequest: "1536Mi" }}
        availableRepos={availableRepos}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByLabelText(/agent memory request/i)).toHaveValue("1536Mi");
    await user.click(screen.getByRole("button", { name: /save/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ agentMemoryRequest: "1536Mi", dindMemoryRequest: null }),
    );
  });

  it("submits the picked runtime, and null when none is picked", async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onSubmit = vi.fn();

    renderWithProviders(
      <RepoGroupForm availableRepos={availableRepos} onSubmit={onSubmit} />,
    );

    await user.type(screen.getByLabelText(/name/i), "g");
    await user.click(screen.getByLabelText(/r1/i));
    await user.click(screen.getByRole("button", { name: /save/i }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ runtime: null }));

    await user.click(screen.getByTestId("runtime-select"));
    await user.click(screen.getByTestId("runtime-option-claude-code"));
    await user.click(screen.getByRole("button", { name: /save/i }));
    expect(onSubmit).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtime: "claude-code" }),
    );
  });
});
