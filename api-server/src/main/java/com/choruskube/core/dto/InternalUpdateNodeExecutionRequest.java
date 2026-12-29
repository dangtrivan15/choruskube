package com.choruskube.core.dto;

/**
 * A node execution's status write. {@code requestsUpdateIntake} is the orchestrator's ask, on
 * opening a human gate, that its decisions arrive as Workflow Updates.
 */
public record InternalUpdateNodeExecutionRequest(
        String status,
        String result,
        String artifactRefs,
        String podName,
        String jobSecretHash,
        String errorMessage,
        String finalizeMode,
        boolean requestsUpdateIntake) {

    public InternalUpdateNodeExecutionRequest(
            String status,
            String result,
            String artifactRefs,
            String podName,
            String jobSecretHash,
            String errorMessage,
            String finalizeMode) {
        this(status, result, artifactRefs, podName, jobSecretHash, errorMessage, finalizeMode, false);
    }
}
