package com.choruskube.core.dto;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/** One Task of a Story run's set, with its state in that run. */
public record StoryRunTaskResponse(
        UUID taskId, String title, String state, List<StoryTaskBranch> branches, String note, Instant updatedAt) {}
