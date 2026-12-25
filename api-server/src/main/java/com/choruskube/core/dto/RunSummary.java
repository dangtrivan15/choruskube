package com.choruskube.core.dto;

import jakarta.annotation.Nullable;
import java.time.Instant;
import java.util.UUID;

/**
 * @param autopilotId set when the Autopilot started this run, null when a person did
 * @param storySpecVersion the Story spec version an older per-Task run planned against; no run started now
 *     sets it
 * @param story set when the run has a Story and no Task; null otherwise, and null when that Story or its
 *     Epic no longer resolves
 */
public record RunSummary(
        UUID id,
        UUID graphTemplateId,
        String templateName,
        String name,
        String status,
        Instant startedAt,
        Instant completedAt,
        Instant createdAt,
        @Nullable UUID autopilotId,
        @Nullable SoftwareProjectRef softwareProject,
        @Nullable Integer storySpecVersion,
        @Nullable RunStorySummary story) {}
