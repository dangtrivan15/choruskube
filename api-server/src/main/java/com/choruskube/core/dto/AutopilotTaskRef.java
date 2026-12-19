package com.choruskube.core.dto;

import java.util.UUID;

/**
 * {@code runId} is null in {@code nextUp} — nothing has started yet — and set in
 * {@code awaitingYou}/{@code needsAttention}. {@code status} follows it: the item's own status
 * where there is no run, and the RUN's status where there is, because a parked run's work reads
 * {@code in_progress} either way and the useful distinction is {@code awaiting_human} versus
 * {@code awaiting_retry}.
 *
 * <p>{@code kind} is {@link #KIND_TASK} or {@link #KIND_STORY}. A Story item is a Story's own run:
 * it has no {@code taskId}, {@code storyId} names the Story, and its {@code status} is the Story's
 * stage until a run exists. {@code epicId} is the Story's Epic, which the web UI's only Story route
 * needs; it is null only when the Story could not be read.
 */
public record AutopilotTaskRef(
        UUID taskId, String title, UUID runId, String status, UUID storyId, UUID epicId, String kind) {

    public static final String KIND_TASK = "task";
    public static final String KIND_STORY = "story";
}
