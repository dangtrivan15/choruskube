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
  ])("flags %s", (source, match, category) => {
    expect(scanMotionSource("src/components/Other.tsx", source)).toEqual([
      expect.objectContaining({ match, category }),
    ]);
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
});
