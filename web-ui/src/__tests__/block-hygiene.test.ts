import { describe, it, expect } from "vitest";
import path from "path";
import {
  ACCEPTED_BLOCK_EXCEPTIONS,
  ACCEPTED_BUTTON_EXCEPTIONS,
  ACCEPTED_DND_EXCEPTIONS,
  ACCEPTED_FOCUS_EXCEPTIONS,
  ACCEPTED_TABLE_EXCEPTIONS,
  findBlockCopies,
  scanBlockSource,
} from "./block-hygiene";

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
    ["page-padding", '<div className="flex p-4 md:p-6" />'],
    ["artifact-row", '<li className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm" />'],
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
    expect(scanBlockSource(other, '<div className="p-4" />')).toEqual([]);
    expect(scanBlockSource(other, '<div className="md:p-6" />')).toEqual([]);
    expect(scanBlockSource(other, '<li className="w-full px-3 py-2" />')).toEqual([]);
  });

  it("does not fire in the ui file that defines a recipe, but fires elsewhere", () => {
    const source = '<div className="min-h-0 flex-1 overflow-y-auto -mx-4 px-4" />';
    expect(scanBlockSource("src/components/ui/dialog.tsx", source)).toEqual([]);
    expect(scanBlockSource(other, source)).toHaveLength(1);
    expect(ACCEPTED_BLOCK_EXCEPTIONS.map((e) => e.file).sort()).toEqual([
      "src/components/layout/PageShell.tsx",
      "src/components/ui/BackLink.tsx",
      "src/components/ui/EmptyState.tsx",
      "src/components/ui/ListRow.tsx",
      "src/components/ui/ListState.tsx",
      "src/components/ui/PagedList.tsx",
      "src/components/ui/SectionHeading.tsx",
      "src/components/ui/checkbox.tsx",
      "src/components/ui/dialog.tsx",
      "src/components/ui/field.tsx",
      "src/components/ui/label.tsx",
      "src/components/ui/tabs.tsx",
    ]);
  });

  it.each([
    ["section-label", '<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground" />'],
    ["section-label", '<span className="text-[11px] uppercase tracking-[0.04em]" />'],
    ["list-row", '<li className="flex p-3 border-b" />'],
    ["list-row", '<li className="rounded-lg p-3 hover:bg-wash" />'],
    ["hand-card", '<div className="rounded-lg border bg-card p-4" />'],
    ["hand-card", '<div className="rounded-lg border bg-popover" />'],
    ["motion-clash", 'cn("pressable transition-colors")'],
    ["motion-clash", '<div className="hover-lift transition-transform" />'],
    ["motion-clash", '<div className="hover-lift pressable" />'],
    ["back-link", '<ArrowLeft className="size-4" />'],
    ["raw-button", '<button type="button">'],
    ["raw-button", "  <button"],
    ["relative-time", "<span>{formatDistanceToNow(d)}</span>"],
    ["outlined-box", '<div className="space-y-2 rounded-md border p-3" />'],
    ["outlined-box", '<div className="rounded-md border p-2" />'],
    ["paged-list", '<div className="mt-4 flex-1 overflow-y-auto" />'],
    ["outlined-pill", '<span className="rounded-full border px-2 py-0.5 text-xs" />'],
    ["outlined-chip", '<span className="inline-flex rounded-md border bg-muted/40 px-2 py-1" />'],
    ["dot-grid", '<Background gap={16} size={1} />'],
    ["uncapped-fit", "fitViewOptions={{ padding: 0.2 }}"],
    ["uncapped-fit", "void fitView({ padding: 0.2 });"],
    ["uncapped-fit", "fitViewOptions={{\n  padding: 0.2,\n}}"],
    ["uncapped-fit", "fitViewOptions={{ padding: { top: 24 }, maxZoom: 1 }}"],
  ])("flags the %s rule in %s", (recipe, source) => {
    expect(scanBlockSource(other, source)).toEqual([expect.objectContaining({ recipe, line: 1 })]);
  });

  it("flags a raw button whose attributes wrap onto the next lines", () => {
    expect(scanBlockSource(other, '<button\n  type="button"\n  onClick={go}\n>')).toEqual([
      expect.objectContaining({ recipe: "raw-button", line: 1 }),
    ]);
  });

  it.each([
    ["a render prop", '<Tooltip render={<button type="button" />} />'],
    ["the shared Button", "<Button>Go</Button>"],
    ["the shared BackLink", '<BackLink to="/">Back</BackLink>'],
    ["a comment naming a button", "// a native <button> receives no pointer events"],
    ["a block comment naming a button", " * a native <button> receives no pointer events"],
    ["a JSX comment naming a button", "{/* a native <button> here */}"],
    ["a lift beside no transition", '<div className="hover-lift p-4" />'],
    ["a transition beside no motion class", '<div className="transition-colors hover:bg-wash" />'],
    ["a label that only starts like a button", "<buttonGroup />"],
    ["a relative time that names its base", "<span>{formatDistance(d, now)}</span>"],
    ["a comment naming the live clock call", "// not formatDistanceToNow( here"],
    ["a rounded border with row padding", '<div className="rounded-md border px-2 py-1" />'],
    ["the Badge base recipe, whose padding is in its size variant", '<span className="rounded-full border border-transparent py-0.5" />'],
    ["a graph handle", '<Handle className="rounded-full border bg-background" />'],
    ["a capped fit", "fitViewOptions={{ padding: 0.2, maxZoom: 1 }}"],
    ["a capped fit whose padding a helper builds", "fitViewOptions={{ padding: flowFitPadding(insetRight), maxZoom: 1 }}"],
    ["a capped fit call", "void fitView({ padding: 0.2, maxZoom: 1 });"],
    ["a comment naming a dot grid", "// <Background /> once drew a dot grid"],
  ])("does not flag %s", (_name, source) => {
    expect(scanBlockSource(other, source)).toEqual([]);
  });

  it("reads an uncapped fit in a .ts file too, and a dot grid only in .tsx", () => {
    expect(scanBlockSource("src/lib/x.ts", "void flow.fitView({ padding: 0.2 });")).toEqual([
      expect.objectContaining({ recipe: "uncapped-fit", line: 1 }),
    ]);
    expect(scanBlockSource("src/lib/x.ts", "const a = `<Background />`;")).toEqual([]);
  });

  it("reports an uncapped fit on the line it opens", () => {
    expect(scanBlockSource(other, "const a = 1;\n<ReactFlow\n  fitViewOptions={{\n    padding: 0.2,\n  }}\n/>")).toEqual([
      expect.objectContaining({ recipe: "uncapped-fit", line: 3 }),
    ]);
  });

  it("flags a muted outlined box as an outlined box", () => {
    const found = scanBlockSource(other, '<div className="rounded-md border bg-muted/30 p-3" />');
    expect(found.map((f) => f.recipe)).toEqual(["outlined-box"]);
  });

  it("lets PagedList define the paged-list region and nothing else", () => {
    const source = '<div className="mt-4 flex-1 overflow-y-auto" />';
    expect(scanBlockSource("src/components/ui/PagedList.tsx", source)).toEqual([]);
    expect(scanBlockSource(other, source)).toHaveLength(1);
  });

  it("skips a commented line for the focus rule too", () => {
    expect(scanBlockSource(other, "// never add focus-visible:ring-2 here")).toEqual([]);
  });

  it("lets an allowlisted button file keep its raw button but still fails its back link", () => {
    const file = "src/components/runs/ArtifactViewerDialog.tsx";
    expect(scanBlockSource(file, '<button type="button">')).toEqual([]);
    expect(scanBlockSource(file, '<ArrowLeft className="size-4" />')).toEqual([
      expect.objectContaining({ recipe: "back-link" }),
    ]);
    expect(ACCEPTED_BUTTON_EXCEPTIONS.map((e) => e.file).sort()).toEqual([
      "src/components/repo-groups/RepoDependencyGraph.tsx",
      "src/components/roadmap/RoadmapGraphNode.tsx",
      "src/components/roadmap/RoadmapViewControls.tsx",
      "src/components/runs/ArtifactViewerDialog.tsx",
    ]);
  });

  it.each([
    ["self-ring", '<a className="focus-visible:ring-3 focus-visible:ring-ring" />'],
    ["raw-label", '<label htmlFor="x">Name</label>'],
    ["raw-checkbox", '<input type="checkbox" checked />'],
    ["raw-tab", '<div role="tablist" />'],
    ["raw-tab", '<div role="tab" />'],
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
      "src/components/ui/popover.tsx",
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

  it("flags a DndContext outside Board, and lets Board and a comment name it", () => {
    expect(scanBlockSource("src/pages/X.tsx", "<DndContext sensors={s}>")).toEqual([
      expect.objectContaining({ recipe: "board-dnd", line: 1 }),
    ]);
    expect(scanBlockSource("src/components/ui/Board.tsx", "<DndContext sensors={s}>")).toEqual([]);
    expect(scanBlockSource("src/pages/X.tsx", "// a board wraps <DndContext> once")).toEqual([]);
    expect(scanBlockSource("src/lib/x.ts", "const a = `<DndContext`;")).toEqual([]);
  });

  it("keeps the DndContext exception to Board alone, and leaves the other rules on it", () => {
    expect(ACCEPTED_DND_EXCEPTIONS).toEqual([
      { file: "src/components/ui/Board.tsx", reason: "Board wraps the one DndContext." },
    ]);
    expect(scanBlockSource("src/components/ui/Board.tsx", '<label htmlFor="x" />')).toEqual([
      expect.objectContaining({ recipe: "raw-label" }),
    ]);
  });
});

describe("the raw-table rule", () => {
  const other = "src/components/Other.tsx";

  it("flags a raw table in another file", () => {
    expect(scanBlockSource(other, '<table className="w-full">')).toEqual([
      expect.objectContaining({ recipe: "raw-table", line: 1 }),
    ]);
  });

  it("flags a raw table whose attributes wrap, and ignores a comment naming one", () => {
    expect(scanBlockSource(other, "<table\n  className=\"w-full\"\n>")).toEqual([
      expect.objectContaining({ recipe: "raw-table", line: 1 }),
    ]);
    expect(scanBlockSource(other, "// a native <table> scrolls its page")).toEqual([]);
    expect(scanBlockSource(other, "<TableBody>")).toEqual([]);
  });

  it("the two files that define tables skip it, but every other rule still runs there", () => {
    for (const file of ["src/components/ui/table.tsx", "src/components/ui/MarkdownViewer.tsx"]) {
      expect(scanBlockSource(file, "<table>")).toEqual([]);
      expect(scanBlockSource(file, "<button>Go</button>")).toEqual([
        expect.objectContaining({ recipe: "raw-button" }),
      ]);
    }
  });

  it("the allowlist is exactly those two files", () => {
    expect(ACCEPTED_TABLE_EXCEPTIONS.map((e) => e.file).sort()).toEqual([
      "src/components/ui/MarkdownViewer.tsx",
      "src/components/ui/table.tsx",
    ]);
  });
});
