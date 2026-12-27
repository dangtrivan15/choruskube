import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, apiPath } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { useActivityFeed } from "./useActivityFeed";
import { moveBoardItem, undoBoardMove } from "./useBoardColumn";
import type {
  TaskResponse,
  TaskRequest,
  TaskStatusUpdateRequest,
  TaskDeliveryCheckRequest,
  PageResponse,
  PaginationParams,
} from "@/lib/types";

/**
 * Fetches the paginated `GET /api/v1/tasks` listing (all Tasks in the org,
 * optionally filtered by `status`) — distinct from `useTasks(storyId)` below,
 * which fetches just one Story's Tasks. Backs the Task list.
 */
export function useAllTasks(
  status?: "backlog" | "in_progress" | "done",
  pagination?: PaginationParams
) {
  const params: string[] = [];
  if (status) params.push(`status=${encodeURIComponent(status)}`);
  const queryString = params.length > 0 ? `?${params.join("&")}` : "";

  return useQuery({
    queryKey: ["tasks", { status, pagination }],
    queryFn: () => api.getPage<PageResponse<TaskResponse>>("/tasks" + queryString, pagination),
    refetchInterval: 15_000,
    placeholderData: (prev) => prev,
  });
}

export function useTasks(storyId: string | undefined) {
  return useQuery({
    queryKey: ["stories", storyId, "tasks"],
    queryFn: () => api.get<TaskResponse[]>(apiPath`/stories/${storyId ?? ""}/tasks`),
    enabled: !!storyId,
    refetchInterval: 15_000,
  });
}

export function useTask(id: string | undefined) {
  return useQuery({
    queryKey: ["tasks", id],
    queryFn: () => api.get<TaskResponse>(apiPath`/tasks/${id ?? ""}`),
    enabled: !!id,
    refetchInterval: 5_000,
  });
}

export function useCreateTask(storyId: string) {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (body: TaskRequest) =>
      api.post<TaskResponse>(apiPath`/stories/${storyId ?? ""}/tasks`, body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stories", storyId, "tasks"] });
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Task created", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to create task", "error"));
    },
  });
}

/**
 * Full-replace edit of a Task's title/description via `PUT /tasks/{id}` — the Task-level mirror
 * of `useUpdateEpic`/`useUpdateStory`. The body is typed against `TaskRequest` but always omits
 * `priority`: `DefaultTaskService.update` never reads that field (priority is fixed at create
 * time), so sending it would silently do nothing. Server-side, this rejects (409) once the Task
 * has left `backlog`; the caller hides the Edit affordance accordingly and surfaces that 409's
 * body text. Invalidates `["tasks"]` / `["tasks", id]` directly, plus `["stories", storyId,
 * "tasks"]`, `["stories"]`, and `["epics"]` so every ancestor list picks up the new title.
 */
export function useUpdateTask() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: Omit<TaskRequest, "priority"> }) =>
      api.put<TaskResponse>(apiPath`/tasks/${id}`, body),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
      queryClient.invalidateQueries({ queryKey: ["tasks", data.id] });
      queryClient.invalidateQueries({ queryKey: ["stories", data.storyId, "tasks"] });
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Task updated", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to update task", "error"));
    },
  });
}

export function useDeleteTask(storyId: string) {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (id: string) => api.delete(apiPath`/tasks/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["stories", storyId, "tasks"] });
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Task deleted", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to delete task", "error"));
    },
  });
}

export function useCompleteTask() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: (id: string) => api.patch<TaskResponse>(apiPath`/tasks/${id}/complete`),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["tasks", data.id] });
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(showMutationToast("Task completed", "success"));
    },
    onError: () => {
      addEntry(showMutationToast("Failed to complete task", "error"));
    },
  });
}

/**
 * Close a Task as delivered elsewhere: starts its Delivery check run, which marks the Task done
 * once every listed pull request is verified merged. Invalidates the Task, its Story and Epic,
 * since the response is a Task with a new latest run.
 */
export function useCloseTaskAsDelivered() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: TaskDeliveryCheckRequest }) =>
      api.post<TaskResponse>(apiPath`/tasks/${id}/delivery-check`, body),
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["tasks", data.id] });
      queryClient.invalidateQueries({ queryKey: ["tasks", data.id, "runs"] });
      queryClient.invalidateQueries({ queryKey: ["stories"] });
      queryClient.invalidateQueries({ queryKey: ["epics"] });
      addEntry(
        showMutationToast(
          "Delivery check started",
          "success",
          data.latestRunId ? `/runs/${data.latestRunId}` : undefined
        )
      );
    },
    onError: () => {
      addEntry(showMutationToast("Failed to start delivery check", "error"));
    },
  });
}

/**
 * Move a Task between Task Board columns (`status`), via the existing validated-transition endpoint
 * `PATCH /api/v1/tasks/{id}/status` (already enforcing `backlog->in_progress`, `in_progress->done`,
 * and `in_progress->backlog` server-side — this hook does not duplicate that whitelist). Moves,
 * rolls back and refetches exactly as `useUpdateEpicStage` does.
 */
export function useUpdateTaskStatus() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();

  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: "backlog" | "in_progress" | "done" }) =>
      api.patch<TaskResponse>(apiPath`/tasks/${id}/status`, { status } satisfies TaskStatusUpdateRequest),
    onMutate: ({ id, status }) =>
      moveBoardItem<TaskResponse>(
        queryClient,
        "tasks",
        id,
        (task) => ({ ...task, status }),
        (task) => task.status,
      ),
    onError: (_err, { id }, context) => {
      undoBoardMove(queryClient, id, context);
      addEntry(showMutationToast("Failed to move task", "error"));
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}
