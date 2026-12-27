import { useQuery } from "@tanstack/react-query";
import { api, apiPath } from "@/lib/api";
import type { PageResponse, PaginationParams, RunSummary } from "@/lib/types";

/**
 * Full run history for a Task (its own runs and the story runs whose set held
 * it, not just the latest one). Backed by GET /api/v1/tasks/{id}/runs.
 */
export function useTaskRuns(taskId: string | undefined, pagination?: PaginationParams) {
  return useQuery({
    queryKey: ["tasks", taskId, "runs", pagination],
    queryFn: () => api.getPage<PageResponse<RunSummary>>(apiPath`/tasks/${taskId ?? ""}/runs`, pagination),
    enabled: !!taskId,
    refetchInterval: 10_000,
    placeholderData: (prev) => prev,
  });
}
