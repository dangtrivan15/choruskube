package com.choruskube.core.service;

import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.RepoRef;
import com.choruskube.core.dto.RoadmapGraphSnapshot;
import com.choruskube.core.dto.RunSummary;
import com.choruskube.core.dto.SoftwareProjectRef;
import com.choruskube.core.dto.StoryLatestRun;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.TaskResponse;
import com.choruskube.core.dto.TaskStoryRun;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.Readiness;
import jakarta.annotation.Nullable;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class DefaultRoadmapGraphService implements RoadmapGraphService {

    /** Cap on embedded per-Task run history — the rest is available via the
     * existing paginated {@code GET .../tasks/{id}/runs} (and its internal mirror). */
    private static final int RECENT_RUNS_LIMIT = 5;

    private final EpicService epicService;
    private final TaskService taskService;
    private final SoftwareProjectRefResolver softwareProjectRefResolver;
    // Owns dependency-edge loading, external-blocker resolution (org-checked), and the transitive
    // readiness walk — shared with DefaultStoryService/DefaultTaskService's flat list
    // endpoints so all three read paths agree on exactly one "is this item blocked" answer. Also
    // supplies this Epic's raw Story/Task set (loadEpicCandidates) so this class builds its own
    // response DTOs directly from entities, rather than composing via storyService.list()/
    // taskService.list() — since those now each independently run a full Epic-bounded
    // readiness scan of their own, calling them here (once per Story, for tasks) would multiply
    // that scan N times over just to gather base data before this class's own single pass below.
    private final EpicReadinessAssembler readinessAssembler;
    private final StorySpecService specService;
    private final StoryRunService storyRunService;
    private final StoryRunTaskService storyRunTasks;

    public DefaultRoadmapGraphService(
            EpicService epicService,
            TaskService taskService,
            SoftwareProjectRefResolver softwareProjectRefResolver,
            EpicReadinessAssembler readinessAssembler,
            StorySpecService specService,
            StoryRunService storyRunService,
            StoryRunTaskService storyRunTasks) {
        this.epicService = epicService;
        this.taskService = taskService;
        this.softwareProjectRefResolver = softwareProjectRefResolver;
        this.readinessAssembler = readinessAssembler;
        this.specService = specService;
        this.storyRunService = storyRunService;
        this.storyRunTasks = storyRunTasks;
    }

    @Override
    @Transactional(readOnly = true)
    public RoadmapGraphSnapshot getGraph(UUID epicId) {
        // epicService.get is the same org-scoped, NotFound-throwing call DefaultEpicService's own
        // Epic-detail assembly uses; a Story/Task's org is always inherited from
        // its ancestor Epic, so this one check authorizes everything loaded below it too — the
        // same trust boundary DefaultStoryService/DefaultTaskService's own list() methods already
        // rely on when they call EpicReadinessAssembler#loadEpicCandidates.
        EpicResponse epic = epicService.get(epicId);
        return assemble(epic, epicId, ReadinessAuthMode.PUBLIC, null);
    }

    @Override
    @Transactional(readOnly = true)
    public RoadmapGraphSnapshot getGraph(UUID epicId, UUID runId, UUID runSoftwareProjectId) {
        // Mirrors getGraph(UUID) above but through the *Internal variant, which validates via
        // assertSameOrg/project-match instead of checkOrgAccess (no tenant context on this path —
        // see the javadoc on EpicService#getInternal).
        EpicResponse epic = epicService.getInternal(epicId, runId, runSoftwareProjectId);
        return assemble(epic, epicId, ReadinessAuthMode.INTERNAL_RUN, runId);
    }

    /**
     * Shared assembly for both the public and internal read paths: loads this Epic's full
     * Story/Task set once, computes dependency edges, external blockers, and per-node readiness
     * (delegated to {@link EpicReadinessAssembler}), and embeds per-Task capped run
     * history.
     *
     * @param mode which authorization path cross-Epic references are resolved through
     * @param contextId the id {@code mode} authorizes against (the calling run, on the internal
     *     path); unused on the public path
     */
    private RoadmapGraphSnapshot assemble(EpicResponse epic, UUID epicId, ReadinessAuthMode mode, UUID contextId) {
        EpicReadinessAssembler.EpicCandidates candidates = readinessAssembler.loadEpicCandidates(epicId);
        EpicReadinessAssembler.Assembly assembly = readinessAssembler.assemble(candidates, mode, contextId);

        List<UUID> storyIds = candidates.stories().stream().map(Story::getId).toList();
        Map<UUID, StorySpecService.DesignState> designStates = specService.designStates(storyIds);
        Map<UUID, WorkflowRun> latestRuns = storyRunService.latestStoryRuns(storyIds);
        List<StoryResponse> stories = candidates.stories().stream()
                .map(s -> {
                    List<Task> storyTasks = candidates.tasksByStoryId().getOrDefault(s.getId(), List.of());
                    return toStoryResponse(
                            s,
                            storyTasks,
                            assembly.readinessById().get(s.getId()),
                            EpicReadinessAssembler.startableCount(storyTasks, assembly),
                            designStates.get(s.getId()),
                            latestRuns.get(s.getId()));
                })
                .toList();
        boolean useInternalRunListing = usesInternalRunListing(mode);
        List<Task> epicTasks = candidates.stories().stream()
                .flatMap(s -> candidates.tasksByStoryId().getOrDefault(s.getId(), List.of()).stream())
                .toList();
        Map<UUID, TaskStoryRun> storyRuns =
                storyRunTasks.liveRowsOf(epicTasks.stream().map(Task::getId).toList());
        List<TaskResponse> tasks = epicTasks.stream()
                .map(t -> toTaskResponse(
                        t, assembly.readinessById().get(t.getId()), useInternalRunListing, storyRuns.get(t.getId())))
                .toList();

        return new RoadmapGraphSnapshot(epic, stories, tasks, assembly.dependencies(), assembly.externalBlockers());
    }

    /**
     * Which of {@code TaskService}'s two run-listing methods the embedded run history comes from —
     * a separate concern from readiness authorization that happens to be decided by the same mode.
     * Spelled out rather than written as {@code mode == INTERNAL_RUN} because the fallback matters:
     * a boolean comparison silently maps any future mode to the REQUEST-SCOPED {@code listRuns},
     * which is precisely the trap {@link ReadinessAuthMode#AUTOPILOT} exists to avoid. This graph
     * has no Autopilot caller today, so that mode is rejected rather than guessed at.
     */
    private static boolean usesInternalRunListing(ReadinessAuthMode mode) {
        return switch (mode) {
            case PUBLIC -> false;
            case INTERNAL_RUN -> true;
            case AUTOPILOT ->
                throw new IllegalArgumentException(
                        "The roadmap graph has no Autopilot caller; run history would fall back to the "
                                + "request-scoped listing, which has no tenant context on a timer thread");
        };
    }

    private static StoryResponse toStoryResponse(
            Story s,
            List<Task> tasks,
            Readiness readiness,
            Long readyTaskCount,
            StorySpecService.DesignState design,
            WorkflowRun latestRun) {
        RollupCalculator.Rollup rollup = RollupCalculator.compute(tasks);
        return new StoryResponse(
                s.getId(),
                s.getEpicId(),
                s.getTitle(),
                s.getDescription(),
                s.getStage().name(),
                s.getPriority().name(),
                s.getTargetDate(),
                readiness,
                readyTaskCount,
                new EpicResponse.Progress(rollup.totalTasks(), rollup.doneTasks(), rollup.startedTasks()),
                s.getCreatedAt(),
                s.getUpdatedAt(),
                design.specVersion(),
                design.underRevision(),
                design.openDesignRunId(),
                latestRun == null
                        ? null
                        : new StoryLatestRun(
                                latestRun.getId(), latestRun.getStatus().name()));
    }

    private TaskResponse toTaskResponse(
            Task t, Readiness readiness, boolean internal, @Nullable TaskStoryRun storyRun) {
        // Tolerates a soft-deleted project: its row is kept so linked Tasks stay readable, so one
        // such Task must not 404 the whole roadmap graph.
        SoftwareProjectRefResolver.Resolved project = softwareProjectRefResolver.resolve(t.getSoftwareProjectId());
        SoftwareProjectRef projectRef = project.ref();
        List<RepoRef> repos = project.repos();

        // A single newest-first page serves both the embedded recentRuns and
        // latestRunId/latestRunStatus (its first element) — one query instead of the two separate
        // ones DefaultTaskService#toResponse issues for the single-item read paths, which this
        // Epic-wide pass would otherwise pay per Task.
        Page<RunSummary> page = internal
                ? taskService.listRunsInternal(t.getId(), PageRequest.of(0, RECENT_RUNS_LIMIT))
                : taskService.listRuns(t.getId(), PageRequest.of(0, RECENT_RUNS_LIMIT));
        List<RunSummary> recentRuns = page.getContent();
        UUID latestRunId = recentRuns.isEmpty() ? null : recentRuns.get(0).id();
        String latestRunStatus = recentRuns.isEmpty() ? null : recentRuns.get(0).status();

        return new TaskResponse(
                t.getId(),
                t.getStoryId(),
                t.getTitle(),
                t.getDescription(),
                t.getStatus().name(),
                projectRef,
                repos,
                latestRunId,
                latestRunStatus,
                readiness,
                recentRuns,
                page.getTotalElements(),
                t.getCreatedAt(),
                t.getUpdatedAt(),
                t.getPriority().name(),
                storyRun);
    }
}
