package com.choruskube.core.dto;

import java.util.List;
import java.util.UUID;

/**
 * A Task approving a Story run's plan would delete, with the plan's reason or {@code not mentioned
 * by the plan}, and the work outside the Story that stops waiting on it.
 */
public record StoryTaskDeletion(UUID taskId, String title, String reason, List<StoryTaskWaiter> waiting) {}
