package com.choruskube.core.service;

import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.StoryRepository;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;

/** The Story each run with a Story and no Task works on, read in one query for Stories and one for Epics. */
final class RunStorySummaries {

    private RunStorySummaries() {}

    /** A run whose Story or Epic no longer resolves is absent, as is every run with a Task. */
    static Map<UUID, RunStorySummary> byRunId(
            Collection<WorkflowRun> runs, StoryRepository stories, EpicRepository epics) {
        List<WorkflowRun> storyRuns = runs.stream()
                .filter(run -> run.getStoryId() != null && run.getTaskId() == null)
                .toList();
        if (storyRuns.isEmpty()) {
            return Map.of();
        }

        Set<UUID> storyIds = storyRuns.stream().map(WorkflowRun::getStoryId).collect(Collectors.toSet());
        Map<UUID, Story> storyById =
                stories.findAllById(storyIds).stream().collect(Collectors.toMap(Story::getId, Function.identity()));
        Set<UUID> epicIds = storyById.values().stream().map(Story::getEpicId).collect(Collectors.toSet());
        Map<UUID, Epic> epicById = epicIds.isEmpty()
                ? Map.of()
                : epics.findAllById(epicIds).stream().collect(Collectors.toMap(Epic::getId, Function.identity()));

        Map<UUID, RunStorySummary> byRunId = new HashMap<>();
        for (WorkflowRun run : storyRuns) {
            Story story = storyById.get(run.getStoryId());
            Epic epic = story == null ? null : epicById.get(story.getEpicId());
            if (epic != null) {
                byRunId.put(
                        run.getId(),
                        new RunStorySummary(story.getId(), story.getTitle(), epic.getId(), epic.getTitle()));
            }
        }
        return byRunId;
    }
}
