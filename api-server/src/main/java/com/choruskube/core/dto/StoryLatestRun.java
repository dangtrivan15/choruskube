package com.choruskube.core.dto;

import com.choruskube.core.model.WorkflowRun;
import jakarta.annotation.Nullable;
import java.util.UUID;

/** A Story's newest run of the Story Run template, whatever its status. */
public record StoryLatestRun(UUID id, String status) {

    /** Null for a Story that has no such run. */
    public static @Nullable StoryLatestRun of(@Nullable WorkflowRun run) {
        return run == null
                ? null
                : new StoryLatestRun(run.getId(), run.getStatus().name());
    }
}
