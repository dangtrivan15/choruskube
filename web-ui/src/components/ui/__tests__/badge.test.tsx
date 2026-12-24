import { describe, it, expect } from "vitest";
import { badgeVariants } from "../badge";

const VARIANTS = ["default", "secondary", "destructive", "outline", "ghost", "link"] as const;

const LEGACY_BASE =
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3!";
const LEGACY_VARIANTS: Record<(typeof VARIANTS)[number], string> = {
  default: "bg-tint-primary text-foreground [a]:hover:bg-tint-strong-primary",
  secondary: "bg-wash text-foreground [a]:hover:bg-wash-strong",
  destructive: "bg-tint-destructive text-foreground [a]:hover:bg-tint-strong-destructive",
  outline: "bg-wash text-foreground [a]:hover:bg-wash-strong",
  ghost: "hover:bg-wash",
  link: "text-primary underline-offset-4 hover:underline",
};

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

  it("sizes default to h-5 text-xs and compact to h-4 text-[11px]", () => {
    expect(badgeVariants()).toContain("h-5");
    expect(badgeVariants()).toContain("text-xs");
    const compact = badgeVariants({ size: "compact" });
    expect(compact).toContain("h-4");
    expect(compact).toContain("text-[11px]");
    expect(compact).not.toContain("text-xs");
  });

  it.each(VARIANTS)("%s keeps its pre-size classes at the default size", (variant) => {
    expect(badgeVariants({ variant }).split(" ").sort()).toEqual(
      `${LEGACY_BASE} ${LEGACY_VARIANTS[variant]}`.split(" ").sort(),
    );
  });
});
