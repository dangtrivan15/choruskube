import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import type { AgentRuntimesResponse } from "@/lib/types";

/** The deployment's agent runtimes and which one a project without a choice uses. */
export function useAgentRuntimes() {
  return useQuery({
    queryKey: ["agent-runtimes"],
    queryFn: () => api.get<AgentRuntimesResponse>("/agent-runtimes"),
    staleTime: Infinity,
  });
}
