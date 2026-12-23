package com.choruskube.core.dto;

import java.util.UUID;

/**
 * Work outside a Story that waits on one of its Tasks a plan approval deletes; the edge {@code
 * dependencyId} is deleted with the Task. {@code type} is {@code task}, {@code story} or {@code
 * epic}; {@code parentType}, {@code parentId} and {@code parentTitle} name the Story a Task sits in
 * or the Epic a Story sits in, and are null for an Epic.
 */
public record StoryTaskWaiter(
        UUID dependencyId, String type, UUID id, String title, String parentType, UUID parentId, String parentTitle) {}
