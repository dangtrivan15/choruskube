package com.choruskube.core.dto;

import java.util.UUID;

/**
 * The {@code CloseTaskIssueWorkflow} input. Field names are the Go JSON tags of the orchestrator's
 * {@code CloseTaskIssueParams}: a rename here compiles, and the Go side silently reads zero values.
 * {@code skipRecord} is true for a deleted Task, whose linkage is gone and cannot be recorded closed.
 */
public record CloseTaskIssueWorkflowInput(
        UUID taskId, UUID runId, String ownerRepo, int issueNumber, String workerTaskQueue, boolean skipRecord) {}
