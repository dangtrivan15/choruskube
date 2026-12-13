package com.choruskube.core.dto;

import com.choruskube.core.model.enums.EdgeKind;
import jakarta.annotation.Nullable;
import jakarta.validation.constraints.NotNull;
import java.util.UUID;

public record TemplateEdgeRequest(
        @NotNull UUID sourceNodeId,
        @NotNull UUID targetNodeId,
        String condition,
        @Nullable EdgeKind kind) {}
