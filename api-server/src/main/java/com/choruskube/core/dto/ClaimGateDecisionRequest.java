package com.choruskube.core.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/**
 * The orchestrator's claim of a human-gate decision. {@code claimId} is the caller's idempotency
 * key: a repeat under the same id answers with the first claim and writes nothing.
 *
 * <p>{@code approvedCandidates} is the roadmap document an approval writes; null approves the one
 * the gate's node produced. {@code listedDeletions} and {@code confirmedWaits} are, on a Story
 * run's plan approval only, the Tasks the plan listed for deletion when the reviewer decided and
 * the outside waits on them the reviewer confirmed — taken as given, not recomputed, so they
 * describe what the reviewer saw rather than the Task set at claim time. The seed still deletes
 * only listed Tasks that remain deletable then.
 */
public record ClaimGateDecisionRequest(
        @NotBlank @Size(max = 200) String claimId,
        @NotBlank String decision,
        @Size(max = 20000) String feedback,
        String attachmentRefs,
        @Valid RoadmapCandidatesDocument approvedCandidates,
        List<UUID> listedDeletions,
        List<UUID> confirmedWaits) {}
