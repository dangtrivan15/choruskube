/** Scans for a canvas's dot grid and a fit without `maxZoom` (an options object with a nested literal before `maxZoom`
 * reads as uncapped, so a padding goes through a helper, `flowFitPadding`), hand-built relative times, outlined boxes,
 * pills and project chips, list regions, shared-block recipe copies, raw label/checkbox/tab/button/table elements,
 * hand-built back links, a drag context outside `Board`, motion-class clashes and private focus styles. Not a test file;
 * `block-hygiene.test.ts` and downstream builds call `findBlockCopies`, so its name and signature are a contract. */
import fs from "fs";
import { listScannableFiles } from "./palette-hygiene";

export interface BlockFinding {
  file: string;
  line: number;
  recipe: string;
  match: string;
}

export interface AcceptedBlockException {
  file: string;
  reason: string;
}

/** Deliberate, reviewed exceptions to the scanner. Any new one needs a deliberate edit here. */
export const ACCEPTED_BLOCK_EXCEPTIONS: AcceptedBlockException[] = [
  { file: "src/components/ui/EmptyState.tsx", reason: "Defines the empty-state recipes." },
  { file: "src/components/ui/dialog.tsx", reason: "DialogBody and DialogError define the dialog recipes." },
  { file: "src/components/ui/ListState.tsx", reason: "Defines the list-state recipes." },
  { file: "src/components/ui/label.tsx", reason: "Label wraps the one raw label element." },
  { file: "src/components/ui/field.tsx", reason: "Field composes Label and defines the field layout." },
  { file: "src/components/ui/checkbox.tsx", reason: "Checkbox wraps the one raw checkbox input." },
  { file: "src/components/ui/tabs.tsx", reason: "Tabs wraps the Base UI tab primitives." },
  { file: "src/components/ui/SectionHeading.tsx", reason: "Its toggle wraps the one raw disclosure button and its recipe." },
  { file: "src/components/ui/BackLink.tsx", reason: "BackLink wraps the one ArrowLeft." },
  { file: "src/components/ui/ListRow.tsx", reason: "ListRow defines the row recipe." },
  { file: "src/components/ui/PagedList.tsx", reason: "Defines the paged-list region." },
  { file: "src/components/layout/PageShell.tsx", reason: "PageShell defines the page padding." },
];

/** Files allowed a raw `<button>`; the `raw-button` rule skips them and every other rule still runs. */
export const ACCEPTED_BUTTON_EXCEPTIONS: AcceptedBlockException[] = [
  { file: "src/components/roadmap/RoadmapGraphNode.tsx", reason: "A canvas hit area." },
  { file: "src/components/repo-groups/RepoDependencyGraph.tsx", reason: "A canvas hit area." },
  { file: "src/components/roadmap/RoadmapViewControls.tsx", reason: "The disabled twin of a chip link, sharing its variants." },
  { file: "src/components/runs/ArtifactViewerDialog.tsx", reason: "File-switcher chips." },
  { file: "src/components/OrgPicker.tsx", reason: "An auth-only chooser outside the app frame." },
];

/** Files allowed a raw `<table>`; the `raw-table` rule skips them and every other rule still runs. */
export const ACCEPTED_TABLE_EXCEPTIONS: AcceptedBlockException[] = [
  { file: "src/components/ui/table.tsx", reason: "Table wraps the one raw table element." },
  { file: "src/components/ui/MarkdownViewer.tsx", reason: "Renders a document's own tables." },
];

/** Files allowed a `DndContext`; the `board-dnd` rule skips them and every other rule still runs. */
export const ACCEPTED_DND_EXCEPTIONS: AcceptedBlockException[] = [
  { file: "src/components/ui/Board.tsx", reason: "Board wraps the one DndContext." },
];

/** Files allowed a private focus style; the `self-ring` rule skips them and every other rule still runs. */
export const ACCEPTED_FOCUS_EXCEPTIONS: AcceptedBlockException[] = [
  { file: "src/components/ui/input.tsx", reason: "Focus is marked by the border colour." },
  { file: "src/components/ui/select.tsx", reason: "Focus is marked by the border colour." },
  { file: "src/components/ui/dialog.tsx", reason: "outline-none on a popup container that takes focus but is no control." },
  { file: "src/components/ui/dropdown-menu.tsx", reason: "outline-none on a popup container that takes focus but is no control." },
  { file: "src/components/layout/CommandPalette.tsx", reason: "The always-focused search combobox; its frame marks focus." },
  { file: "src/components/repo-groups/RepoDependencyGraph.tsx", reason: "Re-asserts the global ring colour on graph handles against React Flow's stylesheet." },
];

const RECIPES: { name: string; tokens: string[] }[] = [
  { name: "empty-block", tokens: ["p-6", "text-center", "text-muted-foreground", "text-sm"] },
  { name: "empty-dashed", tokens: ["border-dashed", "text-center", "text-xs", "text-muted-foreground"] },
  { name: "dialog-scroll-body", tokens: ["min-h-0", "flex-1", "overflow-y-auto", "-mx-4", "px-4"] },
  { name: "dialog-footer-error", tokens: ["text-sm", "text-destructive", "mr-auto"] },
  { name: "section-label", tokens: ["uppercase", "tracking-wide", "text-muted-foreground"] },
  { name: "section-label", tokens: ["uppercase", "tracking-[0.04em]"] },
  { name: "list-row", tokens: ["p-3", "border-b"] },
  { name: "list-row", tokens: ["rounded-lg", "p-3", "hover:bg-wash"] },
  { name: "hand-card", tokens: ["rounded-lg", "border", "bg-card"] },
  { name: "hand-card", tokens: ["rounded-lg", "border", "bg-popover"] },
  { name: "outlined-box", tokens: ["rounded-md", "border", "p-3"] },
  { name: "outlined-box", tokens: ["rounded-md", "border", "p-2"] },
  { name: "outlined-pill", tokens: ["rounded-full", "border", "px-2"] },
  { name: "outlined-chip", tokens: ["rounded-md", "border", "bg-muted/40"] },
  { name: "paged-list", tokens: ["mt-4", "flex-1", "overflow-y-auto"] },
  { name: "page-padding", tokens: ["p-4", "md:p-6"] },
  { name: "artifact-row", tokens: ["w-full", "items-center", "gap-2", "px-3", "py-2", "text-left"] },
];

// Each of these owns its element's transition, so two together, or one beside a transition utility, fight.
const MOTION_CLASSES = new Set(["pressable", "pressable-toggle", "hover-lift"]);

// Private focus styles, matched per line in `.ts` and `.tsx` so constants, cva() and templates are read.
const FOCUS_PATTERN =
  /\boutline-none\b|focus-visible:!?ring-|focus-visible:!?outline-|focus-visible:border-ring/;

// Raw elements a shared block wraps, matched per line in `.tsx` files only.
const ELEMENT_PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: "raw-label", pattern: /<label\s/ },
  { name: "raw-checkbox", pattern: /type="checkbox"/ },
  { name: "raw-tab", pattern: /role="tab(list)?"/ },
  { name: "back-link", pattern: /<ArrowLeft\b/ },
  { name: "relative-time", pattern: /\bformatDistanceToNow\(/ },
  { name: "raw-table", pattern: /<table\b/ },
];

// A board composes `Board`, which owns the drag context and its sensors.
const DND_CONTEXT = /<DndContext\b/;

// A canvas draws no dot grid.
const DOT_GRID = /<Background\b/;

// A fit never zooms past what the page chose, so every fit's options name `maxZoom`.
const FIT_OPTIONS = /\bfitView(?:Options=\{\{|\(\{)([^}]*)\}/g;

// A button element opening, however its attributes wrap; `render={<button` hands the element to a block.
const RAW_BUTTON = /(?<!render=\{)<button(?![\w-])/;

// A comment line can name any element or class without using it.
const COMMENT_LINE = /^(\/\/|\/\*|\*|\{\/\*)/;

interface Literal {
  text: string;
  offset: number;
}

// Only whole string literals are read, each on its own. Template literals, conditional
// expressions and a recipe split across several arguments are skipped.
function quotedStrings(text: string, from: number, to: number): Literal[] {
  const out: Literal[] = [];
  const re = /"([^"\n]*)"|'([^'\n]*)'/g;
  re.lastIndex = from;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null && m.index < to) {
    out.push({ text: m[1] ?? m[2], offset: m.index });
  }
  return out;
}

function classLiterals(text: string): Literal[] {
  const out: Literal[] = [];

  const attr = /className="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = attr.exec(text)) !== null) out.push({ text: m[1], offset: m.index });

  const call = /(?<![\w.])cn\(/g;
  while ((m = call.exec(text)) !== null) {
    let depth = 1;
    let i = call.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "(") depth += 1;
      else if (text[i] === ")") depth -= 1;
    }
    out.push(...quotedStrings(text, call.lastIndex, i));
  }
  return out;
}

/** Pure: scans one file's already-read text. `relPath` is relative to the web-ui root. */
export function scanBlockSource(relPath: string, text: string): BlockFinding[] {
  if (ACCEPTED_BLOCK_EXCEPTIONS.some((exception) => exception.file === relPath)) return [];

  const findings: BlockFinding[] = [];
  for (const literal of classLiterals(text)) {
    const tokens = new Set(literal.text.split(/\s+/).filter(Boolean));
    const line = text.slice(0, literal.offset).split("\n").length;
    for (const recipe of RECIPES) {
      if (recipe.tokens.every((token) => tokens.has(token))) {
        findings.push({ file: relPath, line, recipe: recipe.name, match: literal.text });
      }
    }
    const motion = [...tokens].filter((token) => MOTION_CLASSES.has(token));
    if (motion.length > 1 || (motion.length === 1 && [...tokens].some((token) => /^transition(-|$)/.test(token)))) {
      findings.push({ file: relPath, line, recipe: "motion-clash", match: literal.text });
    }
  }
  if (!ACCEPTED_FOCUS_EXCEPTIONS.some((exception) => exception.file === relPath)) {
    text.split("\n").forEach((lineText, index) => {
      if (!COMMENT_LINE.test(lineText.trim()) && FOCUS_PATTERN.test(lineText)) {
        findings.push({ file: relPath, line: index + 1, recipe: "self-ring", match: lineText.trim() });
      }
    });
  }
  if (/\.tsx?$/.test(relPath)) {
    for (const m of text.matchAll(FIT_OPTIONS)) {
      if (/\bmaxZoom\b/.test(m[1])) continue;
      const line = text.slice(0, m.index).split("\n").length;
      findings.push({ file: relPath, line, recipe: "uncapped-fit", match: m[0].replace(/\s+/g, " ") });
    }
  }
  if (relPath.endsWith(".tsx")) {
    const dndAllowed = ACCEPTED_DND_EXCEPTIONS.some((exception) => exception.file === relPath);
    const rawTableAllowed = ACCEPTED_TABLE_EXCEPTIONS.some((exception) => exception.file === relPath);
    const rawButtonAllowed = ACCEPTED_BUTTON_EXCEPTIONS.some((exception) => exception.file === relPath);
    text.split("\n").forEach((lineText, index) => {
      if (COMMENT_LINE.test(lineText.trim())) return;
      for (const { name, pattern } of ELEMENT_PATTERNS) {
        if (name === "raw-table" && rawTableAllowed) continue;
        if (pattern.test(lineText)) {
          findings.push({ file: relPath, line: index + 1, recipe: name, match: lineText.trim() });
        }
      }
      if (!dndAllowed && DND_CONTEXT.test(lineText)) {
        findings.push({ file: relPath, line: index + 1, recipe: "board-dnd", match: lineText.trim() });
      }
      if (DOT_GRID.test(lineText)) {
        findings.push({ file: relPath, line: index + 1, recipe: "dot-grid", match: lineText.trim() });
      }
      if (!rawButtonAllowed && RAW_BUTTON.test(lineText)) {
        findings.push({ file: relPath, line: index + 1, recipe: "raw-button", match: lineText.trim() });
      }
    });
  }
  return findings.sort((a, b) => a.line - b.line);
}

/** Walks the given files/directories (via `listScannableFiles`) and reports every copied block recipe. */
export function findBlockCopies(paths: string[]): {
  findings: BlockFinding[];
  filesScanned: number;
} {
  const findings: BlockFinding[] = [];
  let filesScanned = 0;

  for (const { abs, relPath } of listScannableFiles(paths)) {
    findings.push(...scanBlockSource(relPath, fs.readFileSync(abs, "utf-8")));
    filesScanned += 1;
  }

  return { findings, filesScanned };
}
