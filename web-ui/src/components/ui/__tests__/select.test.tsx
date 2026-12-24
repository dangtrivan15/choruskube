import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Select, SelectTrigger, SelectValue } from "../select";

function triggerTokens(size?: "sm" | "default"): string[] {
  render(
    <Select>
      <SelectTrigger size={size}>
        <SelectValue placeholder="Pick one" />
      </SelectTrigger>
    </Select>
  );
  return document.querySelector('[data-slot="select-trigger"]')!.className.split(/\s+/);
}

describe("SelectTrigger takes the Input recipe", () => {
  it("is rounded-md and leaves the focus ring to the global :focus-visible rule", () => {
    const tokens = triggerTokens();
    expect(tokens).toContain("rounded-md");
    expect(tokens).not.toContain("rounded-lg");
    expect(tokens).not.toContain("outline-none");
    expect(tokens.filter((t) => /(?:^|:)ring-/.test(t))).toEqual([]);
  });

  it("marks an invalid value with the destructive border alone", () => {
    const tokens = triggerTokens();
    expect(tokens).toContain("aria-invalid:border-destructive");
    expect(tokens.filter((t) => t.startsWith("aria-invalid:") || t.startsWith("dark:aria-invalid:"))).toEqual([
      "aria-invalid:border-destructive",
    ]);
  });

  it("keeps the md radius at the small size", () => {
    const tokens = triggerTokens("sm");
    expect(tokens.filter((t) => t.includes("rounded-["))).toEqual([]);
  });

  it("is transparent in both themes, so its border sits on the tier beneath", () => {
    const tokens = triggerTokens();
    expect(tokens).toContain("bg-transparent");
    expect(tokens.filter((t) => t.startsWith("dark:") && t.includes("bg-"))).toEqual([]);
  });
});
