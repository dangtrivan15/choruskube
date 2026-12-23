package com.choruskube.core.dto;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.List;
import java.util.UUID;

/**
 * {@code editedCandidates} carries the reviewer's (possibly edited) Roadmap Provisioner candidate
 * breakdown — transient, never persisted as its own row; consumed by
 * {@code RoadmapCandidateMaterializer} on an "approved" decision and discarded otherwise.
 * {@code @Valid} cascades into {@link RoadmapCandidatesDocument}, which in turn
 * cascades into every {@link CandidateMilestone}/{@link CandidateEpicProposal}/{@link
 * CandidateDependency}.
 *
 * <p>{@code feedback}'s {@code @Size} must equal the web-ui's {@code MAX_GATE_FEEDBACK_LENGTH}
 * (decisions.ts). Only the signal controller's {@code @Valid} applies it.
 *
 * <p>{@code confirmedWaits} is, on a Story run's plan approval, the dependency ids of the outside
 * waits the reviewer confirmed deleting with the Tasks the plan deletes; null confirms none, so a
 * Task with such a wait is kept.
 */
public record SignalRequest(
        @NotBlank String decision,
        @Size(max = 20000) String feedback,
        String attachmentRefs,
        @Valid RoadmapCandidatesDocument editedCandidates,
        List<UUID> confirmedWaits) {

    public SignalRequest(
            String decision, String feedback, String attachmentRefs, RoadmapCandidatesDocument editedCandidates) {
        this(decision, feedback, attachmentRefs, editedCandidates, null);
    }
}
