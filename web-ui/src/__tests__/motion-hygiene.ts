/**
 * Lexical scanner for motion the design forbids: `transition-all`,
 * tw-animate-css classes, stray `animate-pulse` and `will-change-*`. A
 * helper, not a test file, so Vitest does not collect it;
 * `motion-hygiene.test.ts` and any downstream build that composes this
 * web-ui call `findMotionViolations`.
 */
import fs from "fs";
import { listScannableFiles } from "./palette-hygiene";

export type MotionCategory = "transition-all" | "tw-animate" | "pulse" | "will-change";

export interface MotionFinding {
  file: string;
  line: number;
  match: string;
  category: MotionCategory;
}

export interface AcceptedMotionException {
  file: string;
  pattern: string;
  reason: string;
}

/** Deliberate, reviewed exceptions to the scanner. Any new one needs a deliberate edit here. */
export const ACCEPTED_MOTION_EXCEPTIONS: AcceptedMotionException[] = [
  {
    file: "src/components/ui/skeleton.tsx",
    pattern: "animate-pulse",
    reason: "Skeleton loading placeholders are the one pulse.",
  },
];

// `(?<![\w-])` keeps a match firing behind any variant chain (`data-open:`, `group-hover/row:`).
const PATTERNS: { category: MotionCategory; re: RegExp }[] = [
  { category: "transition-all", re: /(?<![\w-])transition-all(?![\w-])/g },
  {
    category: "tw-animate",
    re: /(?<![\w-])(?:animate-(?:in|out)(?![\w-])|(?:fade|zoom)-(?:in|out)-[^\s"'`]+|slide-(?:in|out)-(?:from|to)-[^\s"'`]+)/g,
  },
  { category: "pulse", re: /(?<![\w-])animate-pulse(?![\w-])/g },
  { category: "will-change", re: /(?<![\w-])will-change-[a-z-]+/g },
];

function isAcceptedException(relPath: string, match: string): boolean {
  return ACCEPTED_MOTION_EXCEPTIONS.some(
    (exception) => exception.file === relPath && new RegExp(exception.pattern).test(match),
  );
}

/** Pure: scans one file's already-read text. `relPath` is relative to the web-ui root. */
export function scanMotionSource(relPath: string, text: string): MotionFinding[] {
  const findings: MotionFinding[] = [];

  text.split("\n").forEach((line, idx) => {
    for (const { category, re } of PATTERNS) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = re.exec(line)) !== null) {
        if (isAcceptedException(relPath, match[0])) continue;
        findings.push({ file: relPath, line: idx + 1, match: match[0], category });
      }
    }
  });

  return findings;
}

/** Walks the given files/directories (via `listScannableFiles`) and reports every motion violation. */
export function findMotionViolations(paths: string[]): {
  findings: MotionFinding[];
  filesScanned: number;
} {
  const findings: MotionFinding[] = [];
  let filesScanned = 0;

  for (const { abs, relPath } of listScannableFiles(paths)) {
    findings.push(...scanMotionSource(relPath, fs.readFileSync(abs, "utf-8")));
    filesScanned += 1;
  }

  return { findings, filesScanned };
}
