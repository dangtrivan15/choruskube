import { useMemo } from "react";
import { useArtifactContent, useArtifacts } from "@/hooks/useArtifacts";
import { MAPS_ARTIFACT, parsePlanMaps, type RepoMaps } from "@/lib/planMaps";
import type { ResolvedArtifactGroup } from "@/lib/types";

export type PlanMapsState =
  | { status: "none" }
  | { status: "loading" }
  | { status: "error"; error: string }
  | { status: "ready"; repos: RepoMaps[] };

/**
 * Whether the execution whose group declares maps.json wrote one. Its listing shares ArtifactList's
 * query, so asking costs no request of its own.
 */
export function usePlanMapsWritten(
  runId: string,
  groups: ResolvedArtifactGroup[] | null | undefined,
): { execId: string | null; written: boolean } {
  const execId =
    groups?.find((g) => g.nodeExecutionId != null && g.artifacts.some((a) => a.name === MAPS_ARTIFACT))
      ?.nodeExecutionId ?? null;
  const listing = useArtifacts(runId, execId ?? "", execId != null);
  const written = execId != null && (listing.data?.some((a) => a.name === MAPS_ARTIFACT) ?? false);
  return { execId, written };
}

/** The plan's architecture maps for a gate; quiet ("none") until the listing shows the file, since most plans write none. */
export function usePlanMaps(runId: string, groups: ResolvedArtifactGroup[] | null | undefined): PlanMapsState {
  const { execId, written } = usePlanMapsWritten(runId, groups);
  const content = useArtifactContent(runId, execId ?? "", written ? MAPS_ARTIFACT : null);
  const parsed = useMemo(() => (content.data === undefined ? null : parsePlanMaps(content.data)), [content.data]);

  if (!written) return { status: "none" };
  if (content.isError && content.data === undefined) return { status: "error", error: "Could not load maps.json." };
  if (parsed == null) return { status: "loading" };
  if (!parsed.ok) return { status: "error", error: parsed.error };
  return parsed.repos.length === 0 ? { status: "none" } : { status: "ready", repos: parsed.repos };
}
