package com.choruskube.core.dto;

import com.choruskube.core.model.enums.StoryTaskState;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.util.List;

/** An agent's move of one Task of the run's set; {@code branches} replaces the stored list. */
public record StoryRunTaskUpdateRequest(
        @NotNull StoryTaskState state,
        List<@Valid StoryTaskBranch> branches,
        @Size(max = 4000) String note) {}
