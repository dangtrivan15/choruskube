package com.choruskube.core.model;

import java.io.Serializable;
import java.util.UUID;

/** Composite key of {@link StoryRunTask}; field names must match the entity's {@code @Id} fields. */
public record StoryRunTaskId(UUID runId, UUID taskId) implements Serializable {}
