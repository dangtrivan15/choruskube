import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, apiPath } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { useActivityFeed } from "./useActivityFeed";
import { moveBoardItem, undoBoardMove } from "./useBoardColumn";
import { boardLane } from "@/lib/boardLanes";
import type {
  StoryResponse,
  StoryRequest,
  StoryUpdateRequest,
  StoryStageUpdateRequest,
  StoryPriorityUpdateRequest,
  StoryTargetDateUpdateRequest,
  PageResponse,
  PaginationParams,
  Priority,
} from "@/lib/types";

/**
 * Fetches the paginated `GET /api/v1/stories` listing (all Stories in the
 * org, optionally filtered by `stage`) — distinct from `useStories(epicId)`
 * below, which fetches just one Epic's Stories. Backs the Story list.
 */
export function useAllStories(
  stage?: "backlog" | "in_progress" | "rolled_out",
  pagination?: PaginationParams,
  priority?: Priority
) {
  const params: string[] = [];
  if (stage) params.push(`stage=${encodeURIComponent(stage)}`);
  // Raw value pass-through, exactly like `stage` above.
  if (priority) params.push(`priority=${encodeURIComponent(priority)}`);
  const queryString = params.length > 0 ? `?${params.join("&")}` : "";

  return useQuery({
    queryKey: ["stories", { stage, pagination, priority }],
    queryFn: () => api.getPage<PageResponse<StoryResponse>>("/stories" + queryString, pagination),
    refetchInterval: 15_000,
    placeholderData: (prev) => prev,
  });
}

export function useStories(epicId: string | undefined) {
  return useQuery({
    queryKey: ["epics", epicId, "stories"],
    queryFn: () => api.get<StoryResponse[]>(apiPath`/epics/${epicId ?? ""}/stories`),
    enabled: !!epicId,
    refetchInterval: 15_000,
  });
}

export function useStory(id: string | undefined) {
  return useQuery({
    queryKey: ["stories", id],
    queryFn: () => api.get<StoryResponse>(apiPath`/stories/${id ?? ""}`),
    enabled: !!id,
  });
}

export function useCreateStory(epicId: string) {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (body: StoryRequest) =>
      api.post<StoryResponse>(apiPath`/epics/${epicId}/stories`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics", epicId, "stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Story created", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to create story", "error"));
    },
  });
}

/**
 * Full-replace edit of a Story's title/description via `PUT /stories/{id}` — the Story-level
 * mirror of `useUpdateEpic`. Server-side, this rejects (409) once any descendant Task has left
 * `backlog`; the caller is responsible for hiding the Edit affordance accordingly and for
 * surfacing that 409's body text. Invalidates `["stories"]` (list/board) and `["stories", id]`
 * (detail) directly, plus `["epics"]` so an Epic's embedded Story list picks up the new title —
 * TanStack Query's prefix matching means that also covers `["epics", epicId, "stories"]` without
 * needing `epicId` threaded through here.
 */
export function useUpdateStory() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: StoryUpdateRequest }) =>
      api.put<StoryResponse>(apiPath`/stories/${id}`, body),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["stories", data.id] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Story updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update story", "error"));
    },
  });
}

/**
 * Move a Story between Story Board columns (`stage`), independent of the content-edit guard on the
 * full PUT edit endpoint. Moves, rolls back and refetches exactly as `useUpdateEpicStage` does.
 */
export function useUpdateStoryStage() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();

  return useMutation({
    mutationFn: ({ id, stage }: { id: string } & StoryStageUpdateRequest) =>
      api.patch<StoryResponse>(apiPath`/stories/${id}/stage`, { stage } satisfies StoryStageUpdateRequest),
    onMutate: ({ id, stage }) =>
      moveBoardItem<StoryResponse>(
        queryClient,
        "stories",
        id,
        (story) => ({ ...story, stage }),
        (story) => boardLane(story.stage, story.progress),
      ),
    onError: (_err, { id }, context) => {
      undoBoardMove(queryClient, id, context);
      addEntry(showMutationToast("Failed to move story", "error"));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["stories"] });
    },
  });
}

/**
 * Re-prioritize a Story via `PATCH /stories/{id}/priority` — the Story-level
 * mirror of `useUpdateEpicPriority`. Invalidates the `["stories"]` query key on
 * success (same pattern as `useUpdateStoryStage`'s onSettled) so the Story
 * detail page and any Story list re-fetch the new priority.
 */
export function useUpdateStoryPriority() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, priority }: { id: string } & StoryPriorityUpdateRequest) =>
      api.patch<StoryResponse>(apiPath`/stories/${id}/priority`, {
        priority,
      } satisfies StoryPriorityUpdateRequest),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      addEntry(showMutationToast("Story priority updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update story priority", "error"));
    },
  });
}

/**
 * Set or clear (via `null`) a Story's target date via `PATCH /stories/{id}/target-date` — the
 * Story-level mirror of `useUpdateEpicTargetDate`. Invalidates the `["stories"]` query key on
 * success (same pattern as `useUpdateStoryPriority`) so the Story detail page and any Story
 * list re-fetch the new date.
 */
export function useUpdateStoryTargetDate() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, targetDate }: { id: string } & StoryTargetDateUpdateRequest) =>
      api.patch<StoryResponse>(apiPath`/stories/${id}/target-date`, {
        targetDate,
      } satisfies StoryTargetDateUpdateRequest),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      addEntry(showMutationToast("Story target date updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update story target date", "error"));
    },
  });
}

export function useDeleteStory(epicId: string) {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (id: string) => api.delete(apiPath`/stories/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["epics", epicId, "stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Story deleted", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to delete story", "error"));
    },
  });
}
