import { useQuery } from "@tanstack/react-query";
import { api, ApiError, apiPath } from "@/lib/api";
import type { UsageSummaryResponse } from "@/lib/types";

// A 404 means this build serves no quotas: read it as null, once, and stop polling.
export function useUsageSummary(orgId: string | undefined) {
  return useQuery<UsageSummaryResponse | null>({
    queryKey: ["usage", orgId],
    queryFn: async () => {
      try {
        return await api.get<UsageSummaryResponse>(apiPath`/organizations/${orgId ?? ""}/usage`);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: !!orgId,
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data === null ? false : 60_000),
  });
}
