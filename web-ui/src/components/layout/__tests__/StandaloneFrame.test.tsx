import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import StandaloneFrame from "@/components/layout/StandaloneFrame";

const PAGE_ENTER = { "data-page-enter": "done" } as const;

describe("StandaloneFrame", () => {
  it("renders one main with the brand, the actions and the children inside the sheet", () => {
    render(
      <StandaloneFrame pageEnter={PAGE_ENTER} actions={<button type="button">Sign out</button>}>
        <p>Body</p>
      </StandaloneFrame>,
    );

    expect(screen.getAllByRole("main")).toHaveLength(1);
    expect(screen.getByText("ChorusKube")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toContainElement(screen.getByText("Body"));
    expect(screen.getByRole("main")).not.toContainElement(screen.getByRole("button", { name: "Sign out" }));
  });

  it("renders no actions region when none are given", () => {
    render(
      <StandaloneFrame pageEnter={PAGE_ENTER}>
        <p>Body</p>
      </StandaloneFrame>,
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("passes pageEnter through to the page shell", () => {
    render(
      <StandaloneFrame pageEnter={{ "data-page-enter": "instant" }}>
        <p>Body</p>
      </StandaloneFrame>,
    );
    const shell = screen.getByRole("main").querySelector('[data-slot="page-shell"]');
    expect(shell).toHaveAttribute("data-page-enter", "instant");
  });

  it("adds no heading of its own, so a screen's single h1 comes from its content", () => {
    render(
      <StandaloneFrame pageEnter={PAGE_ENTER}>
        <p>Body</p>
      </StandaloneFrame>,
    );
    expect(screen.queryAllByRole("heading")).toEqual([]);
  });
});
