import { describe, it, expect } from "vitest";
import path from "path";
import { ACCEPTED_BLOCK_EXCEPTIONS, findBlockCopies, scanBlockSource } from "./block-hygiene";

describe("findBlockCopies over the whole src/ tree", () => {
  it("is clean and scans more than 50 files", () => {
    const { findings, filesScanned } = findBlockCopies([path.resolve(__dirname, "..")]);
    if (findings.length > 0) {
      const report = findings.map((f) => `${f.file}:${f.line} ${f.recipe}: ${f.match}`).join("\n");
      throw new Error(`Copies of a shared block found:\n${report}`);
    }
    expect(findings).toHaveLength(0);
    expect(filesScanned).toBeGreaterThan(50);
  });
});

describe("scanBlockSource self-tests", () => {
  const other = "src/components/Other.tsx";

  it.each([
    ["empty-block", '<div className="p-6 text-center text-muted-foreground text-sm" />'],
    ["empty-block", '<div className="text-sm text-muted-foreground text-center p-6" />'],
    ["empty-dashed", '<div className="border-dashed text-center text-xs text-muted-foreground" />'],
    ["dialog-scroll-body", '<div className="min-h-0 flex-1 overflow-y-auto -mx-4 px-4" />'],
    ["dialog-footer-error", '<p className="text-sm text-destructive mr-auto" />'],
    ["dialog-footer-error", 'cn("mr-auto text-sm text-destructive", className)'],
    ["dialog-footer-error", 'cn(active && "x", "mr-auto text-sm text-destructive")'],
  ])("flags %s in %s", (recipe, source) => {
    expect(scanBlockSource(other, source)).toEqual([expect.objectContaining({ recipe, line: 1 })]);
  });

  it("flags a superset of a recipe and reports the literal and its line", () => {
    const source =
      'const a = 1;\n<div className="rounded-md p-6 text-center text-muted-foreground text-sm mt-2" />';
    expect(scanBlockSource(other, source)).toEqual([
      {
        file: other,
        line: 2,
        recipe: "empty-block",
        match: "rounded-md p-6 text-center text-muted-foreground text-sm mt-2",
      },
    ]);
  });

  it("does not flag a partial token set", () => {
    expect(scanBlockSource(other, '<td className="text-center text-sm" />')).toEqual([]);
    expect(scanBlockSource(other, '<p className="text-sm text-destructive" />')).toEqual([]);
  });

  it("does not fire in the ui file that defines a recipe, but fires elsewhere", () => {
    const source = '<div className="min-h-0 flex-1 overflow-y-auto -mx-4 px-4" />';
    expect(scanBlockSource("src/components/ui/dialog.tsx", source)).toEqual([]);
    expect(scanBlockSource(other, source)).toHaveLength(1);
    expect(ACCEPTED_BLOCK_EXCEPTIONS.map((e) => e.file).sort()).toEqual([
      "src/components/ui/EmptyState.tsx",
      "src/components/ui/ListState.tsx",
      "src/components/ui/dialog.tsx",
    ]);
  });
});
