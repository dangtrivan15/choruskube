package com.choruskube.core.dto;

import com.choruskube.core.model.enums.ExecutorType;
import com.fasterxml.jackson.annotation.JsonIgnore;
import jakarta.validation.constraints.AssertTrue;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;

public record NodeDefinitionRequest(
        @NotBlank String name,
        @NotBlank String executorType,
        String image,
        String promptTemplate,
        String skills,
        String inputSpec,
        String outputSpec,

        @Min(value = 60, message = "timeoutSeconds must be at least 60 (1 minute)")
        Integer timeoutSeconds,

        String secrets) {

    @JsonIgnore
    @AssertTrue(message = "timeoutSeconds must be at most 86400 (24 hours), or 604800 (7 days) for a human node")
    public boolean isTimeoutSecondsWithinCap() {
        return timeoutSeconds == null || timeoutSeconds <= ExecutorType.maxTimeoutSeconds(executorType);
    }
}
