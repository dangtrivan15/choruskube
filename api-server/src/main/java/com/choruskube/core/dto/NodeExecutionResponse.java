package com.choruskube.core.dto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public record NodeExecutionResponse(
        UUID id,
        UUID templateNodeId,
        String status,
        String result,
        String decision,
        String podName,
        int iteration,
        Instant startedAt,
        Instant completedAt,
        String errorMessage,
        int graphVersion,
        String artifactRefs,
        String label,
        String loopGroup,
        String reviewerType,
        List<UUID> traversedEdgeIds,
        List<ResolvedArtifactGroup> requiredArtifacts,
        RoadmapCandidatesDocument candidateBreakdown,
        /**
         * Why this run was escalated to the Supervisor, or {@code null} for an ordinary gate, or
         * for a gate execution that isn't the Supervisor's, or when it is the Supervisor but no
         * escalation still stands.
         */
        EscalationContext escalation,
        /**
         * The Tasks approving this gate would delete, oldest first, each with the plan's reason or
         * {@code not mentioned by the plan}; {@code null} unless this execution awaits a person at
         * a gate that seeds a Story run's Task set and its plan is valid.
         */
        List<StoryTaskDeletion> storyTaskDeletions) {}
