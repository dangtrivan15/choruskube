import { useQuery, useQueries } from "@tanstack/react-query";
import { api, encodeArtifactPath, apiPath } from "@/lib/api";
import type { ArtifactEntry, ResolvedArtifactGroup } from "@/lib/types";

export function useArtifacts(runId: string, execId: string, enabled = true) {
  return useQuery({
    queryKey: ["runs", runId, "node-executions", execId, "artifacts"],
    queryFn: () =>
      api.get<ArtifactEntry[]>(apiPath`/runs/${runId}/node-executions/${execId}/artifacts`),
    enabled,
  });
}

export function useArtifactContent(
  runId: string,
  execId: string,
  filename: string | null
) {
  return useQuery({
    queryKey: ["runs", runId, "node-executions", execId, "artifacts", filename],
    queryFn: () =>
      api.getText(
        apiPath`/runs/${runId}/node-executions/${execId}/artifacts/` + encodeArtifactPath(filename!)
      ),
    enabled: !!filename,
  });
}

// Caller must pre-filter to groups with non-null nodeExecutionId.
// Results are returned in the same stable index order as the input array.
export function useArtifactsForGroups(
  runId: string,
  groups: ResolvedArtifactGroup[]
) {
  return useQueries({
    queries: groups.map((g) => ({
      queryKey: ["runs", runId, "node-executions", g.nodeExecutionId!, "artifacts"],
      queryFn: () =>
        api.get<ArtifactEntry[]>(apiPath`/runs/${runId}/node-executions/${g.nodeExecutionId!}/artifacts`),
    })),
  });
}
