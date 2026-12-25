package com.choruskube.core.dto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public record PendingGateResponse(
        UUID nodeExecutionId,
        UUID runId,
        String runStatus,
        String runName,
        String nodeLabel,
        int iteration,
        Integer timeoutSeconds,
        Instant waitingSince,
        String status,
        List<PredecessorOutput> predecessorOutputs,
        List<ResolvedArtifactGroup> requiredArtifacts,
        List<String> decisionOptions,
        /**
         * The analyzer's structured candidate Milestone/Epic/Story/Task/dependency breakdown,
         * parsed from {@code roadmap_candidates.json}, or {@code null} if this
         * gate's template doesn't produce one, or the artifact is missing/malformed (falls back to
         * the raw-artifact display).
         */
        RoadmapCandidatesDocument candidateBreakdown,
        /**
         * Why this run was escalated to the Supervisor, or {@code null} for an ordinary gate — the
         * Supervisor has no inbound edges, so {@code predecessorOutputs} carries no context for it;
         * this is the replacement. Also {@code null} when the gate IS the Supervisor but no
         * escalation still stands.
         */
        EscalationContext escalation,
        /**
         * The Tasks approving this gate would delete, oldest first, each with the plan's reason or
         * {@code not mentioned by the plan}; {@code null} unless the gate awaits a person, seeds a
         * Story run's Task set and its plan is valid.
         */
        List<StoryTaskDeletion> storyTaskDeletions,
        /**
         * What approving this gate would leave waiting outside the Story, which ends the approval
         * {@code blocked}: the outside blockers of the Tasks the plan keeps and of those already
         * in the run's set, and of the Story and its Epic. Dependencies a person adds by editing
         * the proposal are not counted. {@code null} exactly when {@code storyTaskDeletions} is.
         */
        List<StoryTaskBlocker> storyTaskBlockers,
        /**
         * The Story the gate's run works on, with its Epic; {@code null} unless that run has a Story
         * and no Task, and {@code null} when that Story or its Epic no longer resolves.
         */
        RunStorySummary story) {}
