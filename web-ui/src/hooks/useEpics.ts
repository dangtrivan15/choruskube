import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, apiPath } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { useActivityFeed } from "./useActivityFeed";
import { moveBoardItem, undoBoardMove } from "./useBoardColumn";
import { boardLane } from "@/lib/boardLanes";
import type {
  EpicResponse,
  EpicRequest,
  EpicUpdateRequest,
  EpicStageUpdateRequest,
  EpicPriorityUpdateRequest,
  EpicTargetDateUpdateRequest,
  PageResponse,
  PaginationParams,
  Priority,
} from "@/lib/types";

/** The page the dependency pickers fetch every Epic with: one page large enough to hold them all. */
export const EPIC_PICKER_PAGINATION: PaginationParams = { page: 0, size: 200 };

export function useEpics(
  title?: string,
  pagination?: PaginationParams,
  readyOnly: boolean = false,
  priority?: Priority,
  milestoneId?: string
) {
  const params: string[] = [];
  if (title) params.push(`title=${encodeURIComponent(title)}`);
  if (readyOnly) params.push("readiness=READY");
  // Raw value pass-through — mirrors how `useAllStories` threads its `stage`
  // param, NOT the boolean "READY only" toggle `readyOnly` uses above. Omitting
  // it (undefined) is dropped from the query key by TanStack's JSON.stringify
  // hasher, so a caller that never filters by priority binds to the same cache entry.
  if (priority) params.push(`priority=${encodeURIComponent(priority)}`);
  // Same pass-through treatment as `priority` — backs RoadmapPage's Milestone filter
  // (`EpicController#list`'s `milestoneId` query param).
  if (milestoneId) params.push(`milestoneId=${encodeURIComponent(milestoneId)}`);
  const queryString = params.length > 0 ? `?${params.join("&")}` : "";

  return useQuery({
    queryKey: ["epics", { title, pagination, readyOnly, priority, milestoneId }],
    queryFn: () =>
      api.getPage<PageResponse<EpicResponse>>("/epics" + queryString, pagination),
    refetchInterval: 15_000,
    placeholderData: (prev) => prev,
  });
}

export function useEpic(id: string | undefined) {
  return useQuery({
    queryKey: ["epics", id],
    queryFn: () => api.get<EpicResponse>(apiPath`/epics/${id ?? ""}`),
    enabled: !!id,
  });
}

export function useCreateEpic() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (body: EpicRequest) => api.post<EpicResponse>("/epics", body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Epic created", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to create epic", "error"));
    },
  });
}

export function useUpdateEpic() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    // EpicUpdateRequest (not EpicRequest): the full PUT edit carries no
    // `priority` — that moves via `useUpdateEpicPriority` (PATCH) only, mirroring
    // how `stage` is edit-immutable on this path and moved via `useUpdateEpicStage`.
    mutationFn: ({ id, body }: { id: string; body: EpicUpdateRequest }) =>
      api.put<EpicResponse>(apiPath`/epics/${id}`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Epic updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update epic", "error"));
    },
  });
}

/**
 * Re-prioritize an Epic via `PATCH /epics/{id}/priority`, independent of the
 * content-edit guard on the full PUT edit endpoint — the priority equivalent of
 * `useUpdateEpicStage`. Invalidates the `["epics"]` query key on success (same
 * pattern as `useUpdateEpic`) so every Epic list/detail view re-fetches the new
 * priority; no optimistic update, since the inline detail-page selector is not
 * a latency-sensitive drag interaction.
 */
export function useUpdateEpicPriority() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, priority }: { id: string } & EpicPriorityUpdateRequest) =>
      api.patch<EpicResponse>(apiPath`/epics/${id}/priority`, {
        priority,
      } satisfies EpicPriorityUpdateRequest),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Epic priority updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update epic priority", "error"));
    },
  });
}

/**
 * Set or clear (via `null`) an Epic's target date via `PATCH /epics/{id}/target-date`,
 * independent of the content-edit guard on the full PUT edit endpoint — the target-date
 * equivalent of `useUpdateEpicPriority`. Invalidates the `["epics"]` query key on success so
 * every Epic list/detail view re-fetches the new date; no optimistic update, mirroring
 * `useUpdateEpicPriority`.
 */
export function useUpdateEpicTargetDate() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, targetDate }: { id: string } & EpicTargetDateUpdateRequest) =>
      api.patch<EpicResponse>(apiPath`/epics/${id}/target-date`, {
        targetDate,
      } satisfies EpicTargetDateUpdateRequest),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Epic target date updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update epic target date", "error"));
    },
  });
}

/**
 * Move an Epic between roadmap board columns (`stage`), independent of the content-edit guard on
 * the full PUT edit endpoint. The card moves between the columns' caches at once, rolls back on
 * error, and both columns refetch when the call settles.
 */
export function useUpdateEpicStage() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();

  return useMutation({
    mutationFn: ({ id, stage }: { id: string } & EpicStageUpdateRequest) =>
      api.patch<EpicResponse>(apiPath`/epics/${id}/stage`, { stage } satisfies EpicStageUpdateRequest),
    onMutate: ({ id, stage }) =>
      moveBoardItem<EpicResponse>(
        queryClient,
        "epics",
        id,
        (epic) => ({ ...epic, stage }),
        (epic) => boardLane(epic.stage, epic.progress),
      ),
    onError: (_err, { id }, context) => {
      undoBoardMove(queryClient, id, context);
      addEntry(showMutationToast("Failed to move epic", "error"));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
    },
  });
}

export function useDeleteEpic() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (id: string) => api.delete(apiPath`/epics/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Epic deleted", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to delete epic", "error"));
    },
  });
}
