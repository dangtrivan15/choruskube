package com.choruskube.core.dto;

import java.util.UUID;

/**
 * {@code id} is nullable: only the orchestrator's internal route honours a caller-fixed log-row
 * id (see {@code InternalRunController}); the Worker route drops it (see
 * {@code WorkerNodeExecutionController}), since a tenant-operated Worker's own id must never be
 * able to suppress a log line the orchestrator later writes under that id.
 */
public record InternalWriteLogRequest(UUID id, String level, String message) {}
