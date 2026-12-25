import { describe, it, expect } from "vitest";
import path from "path";
import { ACCEPTED_MOTION_EXCEPTIONS, findMotionViolations, scanMotionSource } from "./motion-hygiene";

describe("findMotionViolations over the whole src/ tree", () => {
  it("is clean and scans more than 50 files", () => {
    const { findings, filesScanned } = findMotionViolations([path.resolve(__dirname, "..")]);
    if (findings.length > 0) {
      const report = findings.map((f) => `${f.file}:${f.line} ${f.match} (${f.category})`).join("\n");
      throw new Error(`Forbidden motion found:\n${report}`);
    }
    expect(findings).toHaveLength(0);
    expect(filesScanned).toBeGreaterThan(50);
  });
});

describe("scanMotionSource self-tests", () => {
  it.each([
    ['<a className="transition-all" />', "transition-all", "transition-all"],
    ['<a className="data-open:animate-in" />', "animate-in", "tw-animate"],
    ['<a className="fade-in-0" />', "fade-in-0", "tw-animate"],
    ['<a className="slide-in-from-top-2" />', "slide-in-from-top-2", "tw-animate"],
    ['<a className="animate-pulse" />', "animate-pulse", "pulse"],
    ['<a className="will-change-transform" />', "will-change-transform", "will-change"],
    ["<path style={{ animation: x }} />", "animation:", "inline-motion"],
    ["<path style={{ transition: 'opacity 1s' }} />", "transition:", "inline-motion"],
    ["`@keyframes spin {`", "@keyframes ", "inline-motion"],
    ['el.scrollIntoView({ behavior: "smooth" });', 'behavior: "smooth"', "smooth-scroll"],
  ])("flags %s", (source, match, category) => {
    expect(scanMotionSource("src/components/Other.tsx", source)).toEqual([
      expect.objectContaining({ match, category }),
    ]);
  });

  it("leaves a comment, a utility class and a non-tsx file alone for inline motion", () => {
    const file = "src/components/Other.tsx";
    expect(scanMotionSource(file, "// a transition: comment")).toEqual([]);
    expect(scanMotionSource(file, '<a className="transition-colors" />')).toEqual([]);
    expect(scanMotionSource("src/lib/x.ts", "const s = { animation: x };")).toEqual([]);
  });

  it("allows animate-pulse only in the skeleton", () => {
    const source = '<div className="animate-pulse" />';
    expect(scanMotionSource("src/components/ui/skeleton.tsx", source)).toEqual([]);
    expect(ACCEPTED_MOTION_EXCEPTIONS).toEqual([
      {
        file: "src/components/ui/skeleton.tsx",
        pattern: "animate-pulse",
        reason: "Skeleton loading placeholders are the one pulse.",
      },
    ]);
  });

  it("does not flag the allowed motion classes", () => {
    for (const cls of ["transition-colors", "motion-breathe", "animate-spin", "pressable"]) {
      expect(scanMotionSource("src/components/Other.tsx", `<a className="${cls}" />`)).toEqual([]);
    }
  });

  it("flags a smooth scroll in a .ts file too, in either quote", () => {
    expect(scanMotionSource("src/lib/x.ts", "el.scrollTo({ behavior: 'smooth' });")).toEqual([
      expect.objectContaining({ match: "behavior: 'smooth'", category: "smooth-scroll" }),
    ]);
  });

  it("leaves a scroll that goes through the helper, a CSS rule and a comment alone", () => {
    const file = "src/components/Other.tsx";
    expect(scanMotionSource(file, "el.scrollIntoView({ behavior: scrollBehavior() });")).toEqual([]);
    expect(scanMotionSource(file, "html { scroll-behavior: smooth; }")).toEqual([]);
    expect(scanMotionSource(file, '// never scrollIntoView({ behavior: "smooth" }) here')).toEqual([]);
    expect(scanMotionSource("src/lib/motion.ts", 'return reduced ? "auto" : "smooth";')).toEqual([]);
  });
});
