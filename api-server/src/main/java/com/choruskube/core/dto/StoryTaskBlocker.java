package com.choruskube.core.dto;

import java.util.UUID;

/**
 * Unfinished work outside a Story that one of its Tasks, or the Story or its Epic, waits on.
 * {@code taskId} and {@code title} are null when the Story or its Epic is what waits; {@code
 * blockingType} is {@code task}, {@code story} or {@code epic}; {@code blockingTitle} is null for an
 * item deleted since it was read.
 */
public record StoryTaskBlocker(UUID taskId, String title, String blockingType, UUID blockingId, String blockingTitle) {}
