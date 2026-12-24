/** Scans for copies of the class recipes that live in a shared block (`EmptyState`, `DialogBody`,
 * `DialogError`). Not a test file, so Vitest skips it; `block-hygiene.test.ts` and downstream builds
 * call `findBlockCopies`, so its name and signature are a contract. */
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
];

const RECIPES: { name: string; tokens: string[] }[] = [
  { name: "empty-block", tokens: ["p-6", "text-center", "text-muted-foreground", "text-sm"] },
  { name: "empty-dashed", tokens: ["border-dashed", "text-center", "text-xs", "text-muted-foreground"] },
  { name: "dialog-scroll-body", tokens: ["min-h-0", "flex-1", "overflow-y-auto", "-mx-4", "px-4"] },
  { name: "dialog-footer-error", tokens: ["text-sm", "text-destructive", "mr-auto"] },
];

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
