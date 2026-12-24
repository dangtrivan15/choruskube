import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../tabs";

function renderTabs() {
  return render(
    <Tabs defaultValue="one">
      <TabsList>
        <TabsTrigger value="one">One</TabsTrigger>
        <TabsTrigger value="two">Two</TabsTrigger>
      </TabsList>
      <TabsContent value="one">First panel</TabsContent>
      <TabsContent value="two">Second panel</TabsContent>
    </Tabs>,
  );
}

describe("Tabs", () => {
  it("lists the tabs in order with the default selected", () => {
    renderTabs();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["One", "Two"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
  });

  it("shows the clicked tab's panel and unmounts the other", async () => {
    const user = userEvent.setup();
    renderTabs();
    expect(screen.getByText("First panel")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Two" }));
    expect(screen.getByText("Second panel")).toBeInTheDocument();
    expect(screen.queryByText("First panel")).not.toBeInTheDocument();
  });

  it("selects the next tab with ArrowRight then Enter", async () => {
    const user = userEvent.setup();
    renderTabs();
    screen.getByRole("tab", { name: "One" }).focus();
    await user.keyboard("{ArrowRight}{Enter}");
    expect(screen.getByRole("tab", { name: "Two" })).toHaveAttribute("aria-selected", "true");
  });

  it("leaves the focus ring to the global rule", () => {
    renderTabs();
    for (const tab of screen.getAllByRole("tab")) {
      expect(tab.className).not.toMatch(/outline-none|focus-visible:/);
    }
  });

  it("marks each part with its data-slot", () => {
    const { container } = renderTabs();
    for (const slot of ["tabs", "tabs-list", "tabs-trigger", "tabs-content"]) {
      expect(container.querySelector(`[data-slot="${slot}"]`)).not.toBeNull();
    }
  });
});
