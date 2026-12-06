package com.choruskube.core.dto;

public record InternalUpdateNodeExecutionRequest(
        String status,
        String result,
        String artifactRefs,
        String podName,
        String jobSecretHash,
        String errorMessage,
        String finalizeMode,
        String decisionIntake) {

    /** Pre-{@code decisionIntake} shape, kept so every existing caller compiles unchanged. */
    public InternalUpdateNodeExecutionRequest(
            String status,
            String result,
            String artifactRefs,
            String podName,
            String jobSecretHash,
            String errorMessage,
            String finalizeMode) {
        this(status, result, artifactRefs, podName, jobSecretHash, errorMessage, finalizeMode, null);
    }
}
