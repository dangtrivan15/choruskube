package com.choruskube.core.dto;

import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * A Story run plan's {@code story_tasks.json}: the existing Tasks it keeps, and those it drops with
 * each one's reason. Every list and field is required; a file that omits one is not a plan.
 */
public record StoryTaskPlan(List<UUID> keep, List<Drop> drop) {

    public StoryTaskPlan {
        keep = List.copyOf(keep);
        drop = List.copyOf(drop);
    }

    /** A Task the plan leaves out on purpose, and why. */
    public record Drop(UUID id, String reason) {

        public Drop {
            Objects.requireNonNull(id, "id");
            Objects.requireNonNull(reason, "reason");
        }
    }
}
