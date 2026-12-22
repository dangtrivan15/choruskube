package com.choruskube.core.dto;

import java.util.UUID;

/**
 * {@code itemType} is one of {@code "epic_changed"}/{@code "story_changed"}/{@code
 * "task_changed"}/{@code "run_status_changed"}/{@code "dependency_changed"}/{@code
 * "task_story_run_changed"}. For {@code "dependency_changed"}, {@code itemId} is the {@code
 * work_item_dependency} row's own id, not either endpoint's id. For {@code
 * "task_story_run_changed"}, {@code status} is the Task's new state in its live story run, or
 * {@code "removed"}.
 */
public record RoadmapItemEvent(String itemType, UUID itemId, String status) {}
