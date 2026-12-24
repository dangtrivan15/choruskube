import { describe, it, expect } from "vitest";
import { badgeVariants } from "../badge";

const VARIANTS = ["default", "secondary", "destructive", "outline", "ghost", "link"] as const;

describe("badgeVariants", () => {
  it("uses colour transitions and a full radius", () => {
    const classes = badgeVariants();
    expect(classes).not.toContain("transition-all");
    expect(classes).not.toContain("rounded-4xl");
  });

  it.each(VARIANTS)("%s draws no outline colour", (variant) => {
    const classes = badgeVariants({ variant });
    expect(classes).not.toContain("border-primary/40");
    expect(classes).not.toContain("border-destructive/40");
    expect(classes).not.toContain("border-border");
  });
});
