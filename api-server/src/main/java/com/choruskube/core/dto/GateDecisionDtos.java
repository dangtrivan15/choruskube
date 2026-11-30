package com.choruskube.core.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.UUID;

/**
 * Wire shapes of the Workflow Update path for a human-gate decision, shared byte-for-byte with the
 * orchestrator's {@code UpdateGateDecision} handler and its claim-step caller. A rename here
 * silently drops the field on their side.
 */
public final class GateDecisionDtos {

    private GateDecisionDtos() {}

    /** The update's single argument. {@code acceptBy} is this server's own deadline, set right before sending. */
    public record GateDecisionUpdateInput(
            String nodeExecutionId,
            String decision,
            String feedback,
            String attachmentRefs,
            @JsonInclude(JsonInclude.Include.NON_NULL) RoadmapCandidatesDocument editedCandidates,
            @JsonInclude(JsonInclude.Include.NON_NULL) StorySpecMove storySpecMove,
            Instant acceptBy) {}

    public record StorySpecMove(int fromVersion, int toVersion, String guidance) {}

    /** {@code decisionId}: the orchestrator's deterministic id for this update, taken as an opaque row id here. */
    public record GateClaimRequest(
            String decision,
            String feedback,
            String attachmentRefs,
            RoadmapCandidatesDocument editedCandidates,
            StorySpecMove storySpecMove,
            UUID decisionId) {}

    /** {@code approvalId} is set for an approval; {@code result}/{@code attachmentRefs} for a final decision. */
    public record GateClaimResponse(UUID approvalId, String result, String attachmentRefs) {}
}
