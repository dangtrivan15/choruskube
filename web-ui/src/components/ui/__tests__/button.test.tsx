import { describe, it, expect } from "vitest";
import { buttonVariants } from "../button";

const VARIANTS = ["default", "outline", "secondary", "ghost", "destructive", "link"] as const;

describe("buttonVariants", () => {
  it("presses and uses the md radius", () => {
    const classes = buttonVariants();
    expect(classes).toContain("pressable");
    expect(classes).toContain("rounded-md");
  });

  it.each(VARIANTS)("%s carries no legacy transition, nudge or ring", (variant) => {
    expect(buttonVariants({ variant })).not.toMatch(/transition-all|translate-y-px|ring-3/);
  });

  it("default hovers to primary-hover", () => {
    expect(buttonVariants()).toContain("hover:bg-primary-hover");
  });

  it("outline has no border", () => {
    expect(buttonVariants({ variant: "outline" })).not.toContain("border-border");
  });
});
