import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { api, apiPath } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { useResolveFeedTopic } from "@/FeedTopicContext";
import { useActivityFeed } from "./useActivityFeed";
import { useStompSubscription } from "./useStompSubscription";
import type { RunResponse, StoryRunTaskResponse } from "@/lib/types";

/** Sits under `["runs", runId]`, which the run-topic subscription invalidates on every message. */
export function storyTasksQueryKey(runId: string) {
  return ["runs", runId, "story-tasks"] as const;
}

/** The Task set of a story run. */
export function useRunStoryTasks(runId: string, enabled: boolean) {
  return useQuery({
    queryKey: storyTasksQueryKey(runId),
    queryFn: () => api.get<StoryRunTaskResponse[]>(apiPath`/runs/${runId}/story-tasks`),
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
    mutationFn: (storyId: string) => api.post<RunResponse>(apiPath`/stories/${storyId}/run`),
    onSuccess: (data) => {
      for (const key of ["stories", "tasks", "epics", "runs"])
        queryClient.invalidateQueries({ queryKey: [key] });
      addEntry(showMutationToast("Story run started", "success", `/runs/${data.id}`));
      navigate(`/runs/${data.id}`);
    },
  });
}

/**
 * While `enabled`, invalidates `queryKey` on every roadmap event, with no toast. The plan gate's
 * deletion list is read at click time, so anything that can change it must refresh the view.
 */
export function useRefetchOnRoadmapEvents(queryKey: QueryKey, enabled: boolean) {
  const queryClient = useQueryClient();
  const resolveFeedTopic = useResolveFeedTopic();

  const refresh = () => queryClient.invalidateQueries({ queryKey });

  useStompSubscription(enabled ? resolveFeedTopic("roadmap-items") : null, refresh, refresh);
}
