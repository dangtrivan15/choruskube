import { useEffect } from "react";
import { describe, it, expect, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "@/__tests__/test-utils";
import ActivityFeedPanel from "@/components/layout/ActivityFeedPanel";
import { useActivityFeed } from "@/hooks/useActivityFeed";

function Seed() {
  const { addEntry } = useActivityFeed();
  useEffect(() => {
    addEntry({ id: "e1", timestamp: Date.now(), message: "Gate opened", variant: "warning", actionUrl: "/runs/r1" });
    addEntry({ id: "e2", timestamp: Date.now(), message: "Plain note", variant: "info" });
  }, [addEntry]);
  return null;
}

describe("ActivityFeedPanel", () => {
  it("makes an entry with a target a link that closes the panel", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderWithProviders(
      <>
        <Seed />
        <ActivityFeedPanel open onClose={onClose} />
      </>,
    );

    const link = await screen.findByRole("link", { name: "Gate opened" });
    expect(link).toHaveAttribute("href", "/runs/r1");
    await user.click(link);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves an entry without a target as plain text", async () => {
    renderWithProviders(
      <>
        <Seed />
        <ActivityFeedPanel open onClose={() => {}} />
      </>,
    );
    expect(await screen.findByText("Plain note")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Plain note" })).not.toBeInTheDocument();
  });
});
