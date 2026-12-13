package com.choruskube.core.dto;

import com.choruskube.core.model.enums.EdgeKind;
import jakarta.annotation.Nullable;
import java.util.UUID;

public record TemplateEdgeResponse(
        UUID id,
        UUID graphTemplateId,
        UUID sourceNodeId,
        UUID targetNodeId,
        String condition,
        @Nullable EdgeKind kind) {}
