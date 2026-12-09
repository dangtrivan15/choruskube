import { describe, it, expect, vi, beforeEach } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import RuntimeSelect from "@/components/projects/RuntimeSelect";

const mockUseAgentRuntimes = vi.fn();
vi.mock("@/hooks/useAgentRuntimes", () => ({
  useAgentRuntimes: () => mockUseAgentRuntimes(),
}));

beforeEach(() => {
  mockUseAgentRuntimes.mockReset();
  mockUseAgentRuntimes.mockReturnValue({
    data: {
      defaultRuntime: "claude-code",
      runtimes: [
        { name: "claude-code", modelVendor: "anthropic", capabilities: ["effort"] },
        { name: "other-agent", modelVendor: "acme", capabilities: [] },
      ],
    },
  });
});

describe("RuntimeSelect", () => {
  it("offers the default plus each catalog runtime", async () => {
    renderWithProviders(<RuntimeSelect value="" onChange={() => {}} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("runtime-select"));

    expect(screen.getByTestId("runtime-option-default")).toHaveTextContent(
      "Default (claude-code)",
    );
    expect(screen.getByTestId("runtime-option-claude-code")).toHaveTextContent("claude-code");
    expect(screen.getByTestId("runtime-option-other-agent")).toBeInTheDocument();
  });

  it("calls onChange with the runtime name when one is picked", async () => {
    const onChange = vi.fn();
    renderWithProviders(<RuntimeSelect value="" onChange={onChange} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("runtime-select"));
    await user.click(screen.getByTestId("runtime-option-other-agent"));

    expect(onChange).toHaveBeenCalledWith("other-agent");
  });

  it("calls onChange with an empty string when the default is picked", async () => {
    const onChange = vi.fn();
    renderWithProviders(<RuntimeSelect value="other-agent" onChange={onChange} />);
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    await user.click(screen.getByTestId("runtime-select"));
    await user.click(screen.getByTestId("runtime-option-default"));

    expect(onChange).toHaveBeenCalledWith("");
  });
});
