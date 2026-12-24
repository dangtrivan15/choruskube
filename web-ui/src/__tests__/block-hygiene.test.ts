import { describe, it, expect } from "vitest";
import path from "path";
import { ACCEPTED_BLOCK_EXCEPTIONS, ACCEPTED_FOCUS_EXCEPTIONS, findBlockCopies, scanBlockSource } from "./block-hygiene";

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
      "src/components/ui/checkbox.tsx",
      "src/components/ui/dialog.tsx",
      "src/components/ui/field.tsx",
      "src/components/ui/label.tsx",
      "src/components/ui/tabs.tsx",
    ]);
  });

  it.each([
    ["self-ring", '<button className="focus-visible:ring-3 focus-visible:ring-ring" />'],
    ["raw-label", '<label htmlFor="x">Name</label>'],
    ["raw-checkbox", '<input type="checkbox" checked />'],
    ["raw-tab", '<div role="tablist" />'],
    ["raw-tab", '<button role="tab" />'],
  ])("flags %s in %s", (recipe, source) => {
    expect(scanBlockSource(other, source)).toEqual([expect.objectContaining({ recipe, line: 1 })]);
  });

  it.each([
    ["a constant string", 'const X = "rounded focus-visible:ring-2 focus-visible:ring-ring";', "src/lib/x.ts"],
    ["a cva string", 'const v = cva("inline-flex focus-visible:ring-3", { variants: {} });', "src/lib/x.ts"],
    ["outline-none", "const X = `a ${b} outline-none`;", "src/lib/x.ts"],
    ["an important outline", '<a className="focus-visible:!outline-2" />', other],
    ["a border ring", '<input className="focus-visible:border-ring" />', other],
  ])("flags a private focus style in %s", (_name, source, file) => {
    expect(scanBlockSource(file, source)).toEqual([expect.objectContaining({ recipe: "self-ring", line: 1 })]);
  });

  it("skips an allowlisted focus file but keeps the other rules on it", () => {
    const input = "src/components/ui/input.tsx";
    expect(scanBlockSource(input, '<input className="focus-visible:border-ring" />')).toEqual([]);
    expect(scanBlockSource(input, '<label htmlFor="x" />')).toEqual([expect.objectContaining({ recipe: "raw-label" })]);
    expect(ACCEPTED_FOCUS_EXCEPTIONS.map((e) => e.file).sort()).toEqual([
      "src/components/layout/CommandPalette.tsx",
      "src/components/repo-groups/RepoDependencyGraph.tsx",
      "src/components/ui/dialog.tsx",
      "src/components/ui/dropdown-menu.tsx",
      "src/components/ui/input.tsx",
      "src/components/ui/select.tsx",
    ]);
  });

  it("reports the line of an element pattern", () => {
    expect(scanBlockSource(other, 'const a = 1;\n<label htmlFor="x" />')).toEqual([
      { file: other, line: 2, recipe: "raw-label", match: '<label htmlFor="x" />' },
    ]);
  });

  it("does not flag the shared blocks, a comment, or a raw label in its defining file", () => {
    expect(scanBlockSource(other, '<Label htmlFor="x">Name</Label>')).toEqual([]);
    expect(scanBlockSource(other, "// route:<label> is the escalation route")).toEqual([]);
    expect(scanBlockSource("src/components/ui/label.tsx", '<label htmlFor="x" />')).toEqual([]);
  });
});
