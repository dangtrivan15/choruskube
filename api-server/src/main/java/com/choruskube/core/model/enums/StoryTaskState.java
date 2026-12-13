package com.choruskube.core.model.enums;

/** Where one Task of a Story run stands; a move only goes forward, planned to merged. */
public enum StoryTaskState {
    planned,
    started,
    built,
    merged
}
