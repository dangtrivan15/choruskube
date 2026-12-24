package com.choruskube.core.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonUnwrapped;

/**
 * The orchestrator's status write answered: the execution, plus — only when the write asked for
 * update intake — whether the gate is marked for it. The workflow takes decisions by Workflow
 * Update only on {@code true}, so an absent field (an older server) keeps the gate on signals.
 */
public record InternalNodeExecutionStatusResponse(
        @JsonUnwrapped NodeExecutionResponse execution,
        @JsonInclude(JsonInclude.Include.NON_NULL) Boolean decisionIntakeConfirmed) {}
