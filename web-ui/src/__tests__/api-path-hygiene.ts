/** Scans for an `api.<verb>(` call whose path is a template literal with `${…}` that skips `apiPath`,
 * so an interpolated id could cut or climb out of its path. Not a test file, so Vitest skips it;
 * `api-path-hygiene.test.ts` and downstream builds call `findRawApiPaths`, so its name and signature are a contract. */
import fs from "fs";
import { listScannableFiles } from "./palette-hygiene";

export interface ApiPathFinding {
  file: string;
  line: number;
  match: string;
}

// The path is the first argument, a bare backtick literal; `<…>` allows one level of nested generics.
const RAW_CALL =
  /(?<![\w.])api\.(?:get|getPage|getText|post|postForm|put|patch|delete)\s*(?:<(?:[^<>]|<[^<>]*>)*>)?\s*\(\s*`[^`]*\$\{/g;

/** Pure: scans one file's already-read text. `relPath` is relative to the web-ui root. */
export function scanRawApiPaths(relPath: string, text: string): ApiPathFinding[] {
  const findings: ApiPathFinding[] = [];
  let match: RegExpExecArray | null;
  RAW_CALL.lastIndex = 0;
  while ((match = RAW_CALL.exec(text)) !== null) {
    const line = text.slice(0, match.index).split("\n").length;
    findings.push({ file: relPath, line, match: match[0].replace(/\s+/g, " ") });
  }
  return findings;
}

/** Walks the given files/directories (via `listScannableFiles`) and reports every raw interpolated API path. */
export function findRawApiPaths(paths: string[]): { findings: ApiPathFinding[]; filesScanned: number } {
  const findings: ApiPathFinding[] = [];
  let filesScanned = 0;

  for (const { abs, relPath } of listScannableFiles(paths)) {
    findings.push(...scanRawApiPaths(relPath, fs.readFileSync(abs, "utf-8")));
    filesScanned += 1;
  }

  return { findings, filesScanned };
}
