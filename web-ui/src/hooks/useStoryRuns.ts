import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { useActivityFeed } from "./useActivityFeed";
import type { RunResponse, StoryRunTaskResponse } from "@/lib/types";

/** Sits under `["runs", runId]`, which the run-topic subscription invalidates on every message. */
export function storyTasksQueryKey(runId: string) {
  return ["runs", runId, "story-tasks"] as const;
}

/** The Task set of a story run. */
export function useRunStoryTasks(runId: string, enabled: boolean) {
  return useQuery({
    queryKey: storyTasksQueryKey(runId),
    queryFn: () => api.get<StoryRunTaskResponse[]>(`/runs/${runId}/story-tasks`),
    enabled: enabled && !!runId,
    refetchInterval: 10_000,
  });
}

/** Starts a story run; the mutation variable is the story id. */
export function useStartStoryRun() {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { addEntry } = useActivityFeed();

  return useMutation({
    mutationFn: (storyId: string) => api.post<RunResponse>(`/stories/${storyId}/run`),
    onSuccess: (data) => {
      for (const key of ["stories", "tasks", "epics", "runs"])
        queryClient.invalidateQueries({ queryKey: [key] });
      addEntry(showMutationToast("Story run started", "success", `/runs/${data.id}`));
      navigate(`/runs/${data.id}`);
    },
  });
}
