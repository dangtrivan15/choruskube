/** Scans for motion the design forbids: `transition-all`, tw-animate classes, stray `animate-pulse`,
 * `will-change-*`, a literal smooth scroll and inline `animation:`/`transition:`/`@keyframes` in `.tsx`. Not a test file, so Vitest skips it; `motion-hygiene.test.ts` and downstream builds
 * call `findMotionViolations`, so its name and signature are a contract. */
import fs from "fs";
import { listScannableFiles } from "./palette-hygiene";

export type MotionCategory = "transition-all" | "tw-animate" | "pulse" | "will-change" | "inline-motion" | "smooth-scroll";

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

// In a `.tsx` file an `animation:` or `transition:` declaration, or a `@keyframes` rule, is motion
// outside the `index.css` recipes, where reduced motion cannot reach it.
const INLINE_MOTION = /(?<![\w-])(?:animation|transition)\s*:|@keyframes\s/g;

// Scroll motion goes through `scrollBehavior()`, where reduced motion and the keyboard reach it.
const SMOOTH_SCROLL = /(?<![\w-])behavior:\s*["']smooth["']/g;

// A comment line can name any property without declaring it.
const COMMENT_LINE = /^(\/\/|\/\*|\*|\{\/\*)/;

function isAcceptedException(relPath: string, match: string): boolean {
  return ACCEPTED_MOTION_EXCEPTIONS.some(
    (exception) => exception.file === relPath && new RegExp(exception.pattern).test(match),
  );
}

/** Pure: scans one file's already-read text. `relPath` is relative to the web-ui root. */
export function scanMotionSource(relPath: string, text: string): MotionFinding[] {
  const findings: MotionFinding[] = [];

  const tsx = relPath.endsWith(".tsx");
  const patterns = [
    ...PATTERNS,
    { category: "smooth-scroll" as const, re: SMOOTH_SCROLL },
    ...(tsx ? [{ category: "inline-motion" as const, re: INLINE_MOTION }] : []),
  ];

  text.split("\n").forEach((line, idx) => {
    for (const { category, re } of patterns) {
      if ((category === "inline-motion" || category === "smooth-scroll") && COMMENT_LINE.test(line.trim())) continue;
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
