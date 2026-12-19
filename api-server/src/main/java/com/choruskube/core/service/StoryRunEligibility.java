package com.choruskube.core.service;

import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

/**
 * Whether the Autopilot may start a story run on a Story now.
 *
 * <p>A blocker is satisfied only once it is done, never by an approved spec: a run builds on what
 * its blockers merged, so dependent Stories run one after another.
 */
final class StoryRunEligibility {

    private StoryRunEligibility() {}

    /**
     * Starting such a Story again would undo a person's cancel on every tick, and retry a broken
     * run until the failure breaker trips. A {@code blocked} run is not here: the blocker rule
     * starts that Story again once what it waited on is done.
     */
    private static final Set<WorkflowRunStatus> HOLDING =
            EnumSet.of(WorkflowRunStatus.failed, WorkflowRunStatus.cancelled);

    /**
     * @param storiesWithLiveRun Stories with an unfinished run of their own, of any template — what
     *     the per-Story live-run index would refuse a second one for
     * @param latestRuns each Story's newest run of the Story Run template, from {@link
     *     StoryRunService#latestStoryRuns}
     */
    static boolean isStartable(
            Story s,
            EpicReadinessAssembler.EpicCandidates c,
            EpicReadinessAssembler.Assembly a,
            Set<UUID> storiesWithLiveRun,
            Map<UUID, WorkflowRun> latestRuns) {
        return awaitsRun(s, c, storiesWithLiveRun)
                && holdingRun(s, latestRuns).isEmpty()
                && StoryBlockers.of(s, openTaskIds(s, c), c, a).isEmpty();
    }

    /**
     * The finished run that keeps the Autopilot from starting {@code s}: its newest run of the Story
     * Run template, when that failed or was cancelled. A person releases it by starting the Story
     * by hand or by deleting the run.
     *
     * @param latestRuns from {@link StoryRunService#latestStoryRuns}, so a run of any other template
     *     never holds
     */
    static Optional<WorkflowRun> holdingRun(Story s, Map<UUID, WorkflowRun> latestRuns) {
        return Optional.ofNullable(latestRuns.get(s.getId())).filter(run -> HOLDING.contains(run.getStatus()));
    }

    /**
     * Open, with backlog work, and no run of its own going: a Story a start would act on, whether
     * or not a blocker or a hold stops it now.
     */
    static boolean awaitsRun(Story s, EpicReadinessAssembler.EpicCandidates c, Set<UUID> storiesWithLiveRun) {
        return !storiesWithLiveRun.contains(s.getId())
                && s.getStage() != WorkItemStatus.rolled_out
                && !isDone(c.statusById().get(s.getId()))
                && hasBacklogWork(s, c);
    }

    /** A Story with no Tasks gets them from its run's plan. */
    private static boolean hasBacklogWork(Story s, EpicReadinessAssembler.EpicCandidates c) {
        List<Task> tasks = tasksOf(s, c);
        return tasks.isEmpty() || tasks.stream().anyMatch(t -> t.getStatus() == WorkItemStatus.backlog);
    }

    /** A done Task waits on nothing, so its own blockers no longer hold the Story back. */
    private static Set<UUID> openTaskIds(Story s, EpicReadinessAssembler.EpicCandidates c) {
        return tasksOf(s, c).stream()
                .filter(t -> t.getStatus() != WorkItemStatus.done)
                .map(Task::getId)
                .collect(Collectors.toSet());
    }

    private static List<Task> tasksOf(Story s, EpicReadinessAssembler.EpicCandidates c) {
        return c.tasksByStoryId().getOrDefault(s.getId(), List.of());
    }

    private static boolean isDone(String status) {
        return WorkItemStatus.done.name().equals(status)
                || WorkItemStatus.rolled_out.name().equals(status);
    }
}
