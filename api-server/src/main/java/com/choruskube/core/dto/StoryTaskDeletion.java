package com.choruskube.core.dto;

import java.util.UUID;

/** A Task approving a Story run's plan would delete, with the plan's reason or {@code not mentioned by the plan}. */
public record StoryTaskDeletion(UUID taskId, String title, String reason) {}
