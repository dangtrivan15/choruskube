import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiErrorMessage, apiPath } from "@/lib/api";
import { showMutationToast } from "@/lib/toast-messages";
import { decisionToastMessage } from "@/lib/gateStamps";
import { useActivityFeed } from "./useActivityFeed";
import type {
  PendingGateResponse,
  PendingGateCountResponse,
  PageResponse,
  PaginationParams,
  AttachmentRefsResponse,
  RoadmapCandidatesDocument,
  SignalResponse,
} from "@/lib/types";
import { retryLostDecision } from "@/lib/clickKey";

export function usePendingGates(pagination?: PaginationParams) {
  return useQuery({
    queryKey: ["pending-gates", pagination],
    queryFn: () =>
      api.getPage<PageResponse<PendingGateResponse>>("/pending-gates", pagination),
    refetchInterval: 15_000,
    placeholderData: (prev) => prev,
  });
}

export function usePendingGatesCount() {
  return useQuery({
    queryKey: ["pending-gates", "count"],
    queryFn: () => api.get<PendingGateCountResponse>("/pending-gates/count"),
    refetchInterval: 15_000,
  });
}

export function useSignalFromDashboard() {
  const queryClient = useQueryClient();
  const { addEntry } = useActivityFeed();
  return useMutation({
    mutationFn: async ({
      runId,
      nodeExecId,
      decision,
      feedback,
      files,
      editedCandidates,
      confirmedWaits,
      clickKey,
    }: {
      runId: string;
      nodeExecId: string;
      decision: string;
      feedback: string;
      files?: File[];
      editedCandidates?: RoadmapCandidatesDocument;
      confirmedWaits?: string[];
      clickKey?: string;
    }) => {
      let attachmentRefs: string | undefined;
      if (files && files.length > 0) {
        const form = new FormData();
        files.forEach((f) => form.append("files", f));
        const result = await api.postForm<AttachmentRefsResponse>(
          apiPath`/runs/${runId}/nodes/${nodeExecId}/attachments`, form
        );
        attachmentRefs = result.attachmentRefs;
      }
      return api.post<SignalResponse | undefined>(apiPath`/runs/${runId}/nodes/${nodeExecId}/signal`, {
        decision,
        feedback,
        attachmentRefs,
        ...(editedCandidates !== undefined ? { editedCandidates } : {}),
        ...(confirmedWaits !== undefined ? { confirmedWaits } : {}),
        ...(clickKey !== undefined ? { clickKey } : {}),
      });
    },
    retry: retryLostDecision,
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["pending-gates"] });
      addEntry(showMutationToast(decisionToastMessage(data), "success"));
    },
    onError: (error) => {
      addEntry(showMutationToast(apiErrorMessage(error, "Failed to submit decision"), "error"));
    },
  });
}
