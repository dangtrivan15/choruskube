import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { BackLink } from "../BackLink";

function renderLink(className?: string) {
  render(
    <MemoryRouter>
      <BackLink to="/roadmap" className={className}>
        Back to Roadmap
      </BackLink>
    </MemoryRouter>,
  );
  return screen.getByRole("link", { name: "Back to Roadmap" });
}

describe("BackLink", () => {
  it("links to its target with the words as its name", () => {
    const link = renderLink();
    expect(link).toHaveAttribute("href", "/roadmap");
    expect(link).toHaveAttribute("data-slot", "back-link");
  });

  it("hides the arrow from assistive tech", () => {
    expect(renderLink().querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  it("is only as wide as its words, and merges a caller class", () => {
    const cls = renderLink("mb-4").className;
    expect(cls).toContain("flex");
    expect(cls).toContain("w-fit");
    expect(cls).not.toContain("inline-flex");
    expect(cls).toContain("mb-4");
  });
});
