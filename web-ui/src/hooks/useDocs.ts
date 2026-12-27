import { useQuery } from "@tanstack/react-query";
import { api, ApiError, apiPath } from "@/lib/api";
import type { DocsIndexEntry, DocsPageResponse } from "@/lib/types";

export function useDocsList() {
  return useQuery({
    queryKey: ["docs"],
    queryFn: () => api.get<DocsIndexEntry[]>("/docs"),
    staleTime: 60_000,
  });
}

export function useDocsPage(slug: string) {
  return useQuery<DocsPageResponse | null>({
    queryKey: ["docs", slug],
    queryFn: async () => {
      try {
        return await api.get<DocsPageResponse>(apiPath`/docs/${slug}`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: !!slug,
    staleTime: 60_000,
  });
}
