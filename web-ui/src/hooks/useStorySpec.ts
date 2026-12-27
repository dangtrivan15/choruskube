import { useQuery } from "@tanstack/react-query";
import { api, ApiError, apiPath } from "@/lib/api";
import type { StorySpecResponse, StorySpecVersionSummary } from "@/lib/types";

// Every key sits under `["stories", id]`. Roadmap pages refresh them through
// useRoadmapSubscription's `["stories"]` invalidation; any other page reading them must
// subscribe to the roadmap topic itself, or they go stale until remounted.

/** The Story's current approved spec, or `null` when it has none (the endpoint's 404). */
export function useStorySpec(storyId: string | undefined) {
  return useQuery<StorySpecResponse | null>({
    queryKey: ["stories", storyId, "spec"],
    queryFn: async () => {
      try {
        return await api.get<StorySpecResponse>(apiPath`/stories/${storyId ?? ""}/spec`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: !!storyId,
  });
}

export function useStorySpecVersions(storyId: string | undefined) {
  return useQuery({
    queryKey: ["stories", storyId, "spec", "versions"],
    queryFn: () => api.get<StorySpecVersionSummary[]>(apiPath`/stories/${storyId ?? ""}/spec/versions`),
    enabled: !!storyId,
  });
}

/** One approved version; disabled until `version` is chosen. */
export function useStorySpecVersion(storyId: string | undefined, version: number | null) {
  return useQuery({
    queryKey: ["stories", storyId, "spec", "versions", version],
    queryFn: () => api.get<StorySpecResponse>(apiPath`/stories/${storyId ?? ""}/spec/versions/${version ?? ""}`),
    enabled: !!storyId && version != null,
  });
}
