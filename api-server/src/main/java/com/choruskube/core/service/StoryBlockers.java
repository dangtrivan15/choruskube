package com.choruskube.core.service;

import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkItemDependency;
import com.choruskube.core.model.enums.BlockableItemType;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/** The unfinished work outside a Story that holds back the Story, its Epic or a Task of a run's set. */
final class StoryBlockers {

    /** {@code blockedTaskId} is null when the Story or its Epic is the blocked item. */
    record OutsideBlocker(UUID blockedTaskId, BlockableItemType blockingType, UUID blockingId) {}

    private StoryBlockers() {}

    static List<OutsideBlocker> of(
            Story story,
            Set<UUID> taskIds,
            EpicReadinessAssembler.EpicCandidates candidates,
            EpicReadinessAssembler.Assembly assembly) {
        Set<UUID> inside = new HashSet<>();
        inside.add(story.getId());
        for (Task t : candidates.tasksByStoryId().getOrDefault(story.getId(), List.of())) {
            inside.add(t.getId());
        }
        List<OutsideBlocker> blockers = new ArrayList<>();
        for (WorkItemDependency edge : assembly.edges()) {
            UUID blocked = edge.getBlockedItemId();
            boolean taskBlocked = taskIds.contains(blocked);
            if (!taskBlocked && !blocked.equals(story.getId()) && !blocked.equals(story.getEpicId())) {
                continue;
            }
            UUID blocking = edge.getBlockingItemId();
            if (inside.contains(blocking)
                    || finished(assembly.effectiveStatusById().get(blocking))) {
                continue;
            }
            blockers.add(new OutsideBlocker(taskBlocked ? blocked : null, edge.getBlockingItemType(), blocking));
        }
        return blockers;
    }

    private static boolean finished(String status) {
        return "done".equals(status) || "rolled_out".equals(status);
    }
}
