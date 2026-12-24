package com.choruskube.core.dto;

import java.util.UUID;

/**
 * {@code id} is a caller-fixed row id that makes a repeated write insert nothing; null lets the
 * database pick one. {@code WorkerNodeExecutionController} always drops it.
 */
public record InternalWriteLogRequest(UUID id, String level, String message) {}
