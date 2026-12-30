import type { ChangeNote, ProjectFile } from "@archcanvas/react";

/** The Plan node's optional output holding each repo's architecture map before and after the plan. */
export const MAPS_ARTIFACT = "maps.json";

export interface RepoMaps {
  repo: string;
  before: ProjectFile[];
  after: ProjectFile[];
  notes: ChangeNote[];
}

export type PlanMapsParse = { ok: true; repos: RepoMaps[] } | { ok: false; error: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFile(value: unknown): value is ProjectFile {
  return isObject(value) && typeof value.path === "string" && typeof value.content === "string";
}

function isNote(value: unknown): value is ChangeNote {
  return isObject(value) && typeof value.address === "string" && typeof value.why === "string";
}

/**
 * Reads maps.json as the plan agent wrote it. File contents are passed on exactly as written: a
 * vendored base is checked against its blob hashes, so any change to a byte breaks it in the box.
 */
export function parsePlanMaps(text: string): PlanMapsParse {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ok: false, error: "maps.json is not JSON." };
  }
  if (!isObject(doc) || !isObject(doc.repos)) {
    return { ok: false, error: "maps.json has no \"repos\" object." };
  }

  const repos: RepoMaps[] = [];
  for (const [repo, entry] of Object.entries(doc.repos)) {
    if (!isObject(entry)) return { ok: false, error: `maps.json: "${repo}" is not an object.` };
    for (const side of ["before", "after"] as const) {
      const files = entry[side];
      if (!Array.isArray(files) || !files.every(isFile)) {
        return { ok: false, error: `maps.json: "${repo}" ${side} is not a list of {path, content} files.` };
      }
    }
    const notes = entry.notes ?? [];
    if (!Array.isArray(notes) || !notes.every(isNote)) {
      return { ok: false, error: `maps.json: "${repo}" notes is not a list of {address, why} notes.` };
    }
    repos.push({ repo, before: entry.before as ProjectFile[], after: entry.after as ProjectFile[], notes });
  }
  return { ok: true, repos };
}
