import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConfirmDialog, type ConfirmDialogProps } from "../ConfirmDialog";

function setup(over: Partial<ConfirmDialogProps> = {}) {
  const props: ConfirmDialogProps = {
    open: true,
    onOpenChange: vi.fn(),
    title: "Delete thing",
    description: "Sure?",
    confirmLabel: "Delete",
    pendingLabel: "Deleting...",
    pending: false,
    onConfirm: vi.fn(),
    ...over,
  };
  render(<ConfirmDialog {...props} />);
  return props;
}

// The dialog primitive passes event details after the flag, so match on the flag alone.
function closeRequested(props: ConfirmDialogProps) {
  return vi.mocked(props.onOpenChange).mock.calls.some(([open]) => open === false);
}

describe("ConfirmDialog", () => {
  it("shows title, description and confirm label", () => {
    setup();
    expect(screen.getByText("Delete thing")).toBeInTheDocument();
    expect(screen.getByText("Sure?")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeEnabled();
  });

  it("swaps to the pending label and disables confirm", () => {
    setup({ pending: true });
    expect(screen.getByRole("button", { name: "Deleting..." })).toBeDisabled();
  });

  it("cancel closes, confirm confirms", async () => {
    const p = setup();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(p.onOpenChange).toHaveBeenCalledWith(false);
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(p.onConfirm).toHaveBeenCalledOnce();
  });

  it("cancelLabel names the dismiss button", () => {
    setup({ cancelLabel: "Keep running" });
    expect(screen.getByRole("button", { name: "Keep running" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("escape closes when nothing is pending", async () => {
    const p = setup();
    await userEvent.keyboard("{Escape}");
    expect(closeRequested(p)).toBe(true);
  });

  it("shows the close button at rest", () => {
    setup();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
  });

  describe("while pending", () => {
    it("disables Cancel", () => {
      setup({ pending: true });
      expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    });

    it("ignores Escape", async () => {
      const p = setup({ pending: true });
      await userEvent.keyboard("{Escape}");
      expect(closeRequested(p)).toBe(false);
    });

    it("hides the close button", () => {
      setup({ pending: true });
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    });
  });

  it("renders the error as an alert", () => {
    setup({ error: "Failed to delete." });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Failed to delete.");
    expect(alert).toHaveAttribute("data-slot", "dialog-error");
  });

  it("no error means no alert", () => {
    setup({ error: null });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("puts confirmTestId on the confirm button", () => {
    setup({ confirmTestId: "go" });
    expect(screen.getByTestId("go")).toHaveTextContent("Delete");
  });
});
