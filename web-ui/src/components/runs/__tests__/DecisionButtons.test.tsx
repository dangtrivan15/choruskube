import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import { renderWithProviders } from "@/__tests__/test-utils";
import DecisionButtons from "../DecisionButtons";

describe("DecisionButtons", () => {
  it("wraps in an @container so panel-hosted instances read their own width", () => {
    const { container } = renderWithProviders(
      <DecisionButtons
        options={["approved", "rejected"]}
        onSubmit={vi.fn()}
        isPending={false}
        feedback=""
      />,
    );
    expect(container.firstElementChild).toHaveClass("@container");
  });

  it("uses the container-query row variant, not the viewport one", () => {
    const { container } = renderWithProviders(
      <DecisionButtons
        options={["approved", "rejected"]}
        onSubmit={vi.fn()}
        isPending={false}
        feedback=""
      />,
    );
    const row = container.querySelector(".flex.flex-col");
    expect(row).toHaveClass("@md:flex-row");
    expect(row?.className).not.toMatch(/(?<!@)md:flex-row/);
  });

  it("keeps Reject disabled until there is feedback, and says so on the button", () => {
    renderWithProviders(
      <DecisionButtons
        options={["approved", "rejected"]}
        onSubmit={vi.fn()}
        isPending={false}
        feedback={"  \n "}
        testIdPrefix="gate"
      />,
    );

    const reject = screen.getByTestId("gate-reject-button");
    expect(reject).toBeDisabled();
    expect(screen.getByTestId("gate-feedback-hint")).toHaveTextContent("Add feedback to enable Reject.");
    expect(reject).toHaveAccessibleDescription("Add feedback to enable Reject.");
    expect(screen.getByTestId("gate-approve-button")).toBeEnabled();
    expect(screen.getByTestId("gate-approve-button")).not.toHaveAccessibleDescription();
  });

  it("names every decision that waits for feedback in one hint", () => {
    renderWithProviders(
      <DecisionButtons
        options={["approved", "rereview", "redraft"]}
        onSubmit={vi.fn()}
        isPending={false}
        feedback=""
        testIdPrefix="gate"
      />,
    );

    expect(screen.getByTestId("gate-feedback-hint")).toHaveTextContent(
      "Add feedback to enable Re-review or Redraft.",
    );
  });

  it("drops the hint once feedback is typed", () => {
    renderWithProviders(
      <DecisionButtons
        options={["approved", "rejected"]}
        onSubmit={vi.fn()}
        isPending={false}
        feedback="Needs revision"
        testIdPrefix="gate"
      />,
    );

    expect(screen.getByTestId("gate-reject-button")).toBeEnabled();
    expect(screen.queryByTestId("gate-feedback-hint")).not.toBeInTheDocument();
  });

  it("shows no hint when no decision waits for feedback", () => {
    renderWithProviders(
      <DecisionButtons options={["approved"]} onSubmit={vi.fn()} isPending={false} feedback="" testIdPrefix="gate" />,
    );

    expect(screen.queryByTestId("gate-feedback-hint")).not.toBeInTheDocument();
  });
});
