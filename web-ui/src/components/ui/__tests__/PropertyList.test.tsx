import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Property, PropertyList } from "../PropertyList";

describe("PropertyList", () => {
  it("labels and values pair as a description list", () => {
    const { container } = render(
      <PropertyList data-testid="props">
        <Property label="Priority">High</Property>
        <Property label="Project">web</Property>
      </PropertyList>,
    );

    const dl = screen.getByTestId("props");
    expect(dl.tagName).toBe("DL");
    expect(dl).toHaveAttribute("data-slot", "property-list");
    expect(Array.from(dl.children).map((el) => `${el.tagName}:${el.textContent}`)).toEqual([
      "DT:Priority",
      "DD:High",
      "DT:Project",
      "DD:web",
    ]);
    expect(container.querySelectorAll("dl")).toHaveLength(1);
  });

  it("a label with htmlFor names its control", () => {
    render(
      <PropertyList>
        <Property label="Target date" htmlFor="d">
          <input id="d" type="date" />
        </Property>
      </PropertyList>,
    );

    const input = screen.getByLabelText("Target date");
    expect(input.tagName).toBe("INPUT");
    expect(input).toHaveAttribute("id", "d");
  });

  it("a label without a control is plain section-label text", () => {
    const { container } = render(
      <PropertyList>
        <Property label="Project">web</Property>
      </PropertyList>,
    );

    expect(container.querySelector("label")).toBeNull();
    const text = screen.getByText("Project");
    expect(text.tagName).toBe("SPAN");
    expect(text).toHaveClass("uppercase");
  });

  it("values may shrink so a long one truncates", () => {
    render(
      <PropertyList>
        <Property label="Project" data-testid="project-value">
          web
        </Property>
      </PropertyList>,
    );

    const dd = screen.getByTestId("project-value");
    expect(dd.tagName).toBe("DD");
    expect(dd).toHaveClass("min-w-0");
  });
});
