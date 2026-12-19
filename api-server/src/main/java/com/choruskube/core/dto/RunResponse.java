package com.choruskube.core.dto;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.annotation.Nullable;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * @param autopilotId set when the Autopilot started this run, null when a person did
 * @param storySpecVersion the Story spec version an older per-Task run planned against; no run started now
 *     sets it
 * @param artifactsExpiredAt when retention deleted the run's stored artifacts; null while they remain
 * @param edgeStates each template edge's derived state as the orchestrator last reported it; empty before any report
 * @param story set when the run has a Story and no Task; null otherwise, and null when that Story or its
 *     Epic no longer resolves
 */
public record RunResponse(
        UUID id,
        UUID graphTemplateId,
        String templateName,
        String name,
        String status,
        String externalRunId,
        int graphVersion,
        JsonNode graphSnapshot,
        Instant startedAt,
        Instant completedAt,
        Instant createdAt,
        List<NodeExecutionResponse> nodeExecutions,
        List<RunPullRequestResponse> pullRequests,
        String inputArtifactRefs,
        @Nullable String promptText,
        @Nullable RunTaskSummary task,
        @Nullable UUID autopilotId,
        @Nullable SoftwareProjectRef softwareProject,
        @Nullable Integer storySpecVersion,
        @Nullable Instant artifactsExpiredAt,
        List<EdgeStateEntry> edgeStates,
        @Nullable RunStorySummary story) {

    /**
     * A Story's start stamps its Story and Autopilot on the run after {@code RunService#startRun}
     * built this response, so without this copy the start's response names neither.
     */
    public RunResponse withStoryStart(@Nullable UUID autopilotId, RunStorySummary story) {
        return new RunResponse(
                id,
                graphTemplateId,
                templateName,
                name,
                status,
                externalRunId,
                graphVersion,
                graphSnapshot,
                startedAt,
                completedAt,
                createdAt,
                nodeExecutions,
                pullRequests,
                inputArtifactRefs,
                promptText,
                task,
                autopilotId,
                softwareProject,
                storySpecVersion,
                artifactsExpiredAt,
                edgeStates,
                story);
    }
}
