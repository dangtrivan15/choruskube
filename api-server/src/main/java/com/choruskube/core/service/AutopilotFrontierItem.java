package com.choruskube.core.service;

import com.choruskube.core.model.Story;
import java.util.UUID;

/** One thing the Autopilot can start: a story run on a startable Story. */
sealed interface AutopilotFrontierItem {

    /** The id a start is recorded under. */
    UUID id();

    record StoryRunItem(Story story) implements AutopilotFrontierItem {

        @Override
        public UUID id() {
            return story.getId();
        }
    }
}
