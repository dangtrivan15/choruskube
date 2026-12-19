package com.choruskube.core.service;

import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.TemplateGraphIdResolver;
import com.choruskube.core.dto.CreateRunRequest;
import com.choruskube.core.dto.RunResponse;
import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import jakarta.persistence.EntityManager;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Starts a Story's story runs, which plan, build, review and test the whole Story in one run. */
@Service
public class StoryRunService {

    // The Plan prompt reads the approved plan of an earlier run from run_input/ under this name.
    static final String SPEC_INPUT = "story_spec.md";

    private final StoryRepository storyRepo;
    private final EpicRepository epicRepo;
    private final TaskRepository taskRepo;
    private final WorkflowRunRepository runRepo;
    private final GraphTemplateRepository graphTemplateRepo;
    private final RunService runService;
    private final AuthorizationService authService;
    private final StorySpecService specService;
    private final UploadService uploadService;
    private final TemplateGraphIdResolver graphIdResolver;
    private final RunEventPublisher eventPublisher;
    private final EpicReadinessAssembler readinessAssembler;
    // The locking finder returns the instance already in this persistence context, carrying state
    // read before the lock was granted; the run must be composed from the locked state.
    private final EntityManager entityManager;

    public StoryRunService(
            StoryRepository storyRepo,
            EpicRepository epicRepo,
            TaskRepository taskRepo,
            WorkflowRunRepository runRepo,
            GraphTemplateRepository graphTemplateRepo,
            RunService runService,
            AuthorizationService authService,
            StorySpecService specService,
            UploadService uploadService,
            TemplateGraphIdResolver graphIdResolver,
            RunEventPublisher eventPublisher,
            EpicReadinessAssembler readinessAssembler,
            EntityManager entityManager) {
        this.storyRepo = storyRepo;
        this.epicRepo = epicRepo;
        this.taskRepo = taskRepo;
        this.runRepo = runRepo;
        this.graphTemplateRepo = graphTemplateRepo;
        this.runService = runService;
        this.authService = authService;
        this.specService = specService;
        this.uploadService = uploadService;
        this.graphIdResolver = graphIdResolver;
        this.eventPublisher = eventPublisher;
        this.readinessAssembler = readinessAssembler;
        this.entityManager = entityManager;
    }

    @Transactional
    public RunResponse start(UUID storyId) {
        requireStory(storyId);
        authService.checkOrgAccess("story", storyId);
        return start(storyId, null);
    }

    @Transactional
    public RunResponse startForAutopilot(UUID storyId, UUID autopilotId) {
        requireStory(storyId);
        authService.assertSameOrg("story", storyId, "autopilot", autopilotId);
        return start(storyId, autopilotId);
    }

    /**
     * The Stories with an unfinished run of their own, of any template. Read with the predicate of
     * the per-Story live-run index, so it names exactly the Stories a second start would be refused.
     */
    @Transactional(readOnly = true)
    public Set<UUID> storiesWithLiveRun(Collection<UUID> storyIds) {
        if (storyIds.isEmpty()) {
            return Set.of();
        }
        return runRepo.findByStoryIdInAndStatusInAndDeletedAtIsNull(storyIds, WorkflowRunStatusGroups.ACTIVE).stream()
                .filter(run -> run.getTaskId() == null)
                .map(WorkflowRun::getStoryId)
                .collect(Collectors.toSet());
    }

    /**
     * Each Story's newest run of the Story Run template, any status, for the Stories that have one. A
     * soft-deleted run never counts: deleting a failed run is how a person releases its Story.
     */
    @Transactional(readOnly = true)
    public Map<UUID, WorkflowRun> latestStoryRuns(Collection<UUID> storyIds) {
        if (storyIds.isEmpty()) {
            return Map.of();
        }
        return runRepo.findNewestOfGraphPerStory(storyIds, graphIdResolver.resolve(GraphIds.STORY_RUN)).stream()
                .collect(Collectors.toMap(WorkflowRun::getStoryId, Function.identity()));
    }

    private RunResponse start(UUID storyId, UUID autopilotId) {
        // Every start serialises on the Story row, so two starters (a person and the Autopilot)
        // cannot both pass the live-run guard below.
        Story story = storyRepo
                .findWithLockById(storyId)
                .orElseThrow(() -> new NotFoundException("Story not found: " + storyId));
        entityManager.refresh(story);

        // Holds a completed run too until its spec version is recorded: a run started in that gap
        // would plan without the plan the finished run approved.
        specService.openDesignRun(storyId).ifPresent(run -> {
            throw liveRunConflict(run);
        });
        if (autopilotId != null) {
            requireStartable(story, autopilotId);
        }

        Epic epic = epicRepo.findById(story.getEpicId())
                .orElseThrow(() -> new NotFoundException("Epic not found: " + story.getEpicId()));
        GraphTemplate template = graphTemplateRepo
                .findFirstByGraphIdOrderByVersionDesc(graphIdResolver.resolve(GraphIds.STORY_RUN))
                .orElseThrow(() -> new NotFoundException("Story Run template not found"));

        Map<String, Object> inputs = new LinkedHashMap<>();
        inputs.put("software_project_id", epic.getSoftwareProjectId().toString());
        inputs.put("story_request", StoryRequests.compose(story, epic, tasksOldestFirst(storyId)));
        inputs.put("story_id", storyId.toString());
        inputs.put("epic_id", epic.getId().toString());
        String stagingRefs = specService
                .current(storyId)
                .map(spec -> uploadService.stageTexts(Map.of(SPEC_INPUT, spec.getContent())))
                .orElse(null);

        RunResponse started;
        try {
            started = runService.startRun(
                    new CreateRunRequest(template.getId(), inputs, "Story run: " + story.getTitle(), stagingRefs));
        } catch (RuntimeException e) {
            uploadService.discardStaged(stagingRefs);
            throw e;
        }

        // Stamped on the re-fetch, not carried on CreateRunRequest: other modules call its
        // positional constructor.
        WorkflowRun run = runRepo.findById(started.id())
                .orElseThrow(() -> new NotFoundException("Workflow run not found: " + started.id()));
        run.setStoryId(storyId);
        run.setAutopilotId(autopilotId);
        runRepo.save(run);

        eventPublisher.publishRoadmapItemChanged(
                "story", storyId, story.getStage().name());
        return started.withStoryStart(
                autopilotId, new RunStorySummary(story.getId(), story.getTitle(), epic.getId(), epic.getTitle()));
    }

    /**
     * The tick read the roadmap before this lock was taken. Without this re-check, a blocker or a
     * held run added since then is ignored, and the Autopilot restarts a run a person cancelled.
     */
    private void requireStartable(Story story, UUID autopilotId) {
        EpicReadinessAssembler.EpicCandidates candidates = readinessAssembler.loadEpicCandidates(story.getEpicId());
        EpicReadinessAssembler.Assembly assembly =
                readinessAssembler.assemble(candidates, ReadinessAuthMode.AUTOPILOT, autopilotId);
        Set<UUID> thisStory = Set.of(story.getId());
        if (!StoryRunEligibility.isStartable(
                story, candidates, assembly, storiesWithLiveRun(thisStory), latestStoryRuns(thisStory))) {
            throw new ConflictException("Story is no longer startable by the Autopilot: its blockers, runs or"
                    + " Tasks changed since the tick read them");
        }
    }

    private static ConflictException liveRunConflict(WorkflowRun run) {
        return new ConflictException(
                run.getStatus() == WorkflowRunStatus.completed
                        ? "Story's run " + run.getId() + " completed but its spec version is not recorded yet"
                        : "Story already has a live run: " + run.getId());
    }

    private List<Task> tasksOldestFirst(UUID storyId) {
        List<Task> tasks = new ArrayList<>(taskRepo.findByStoryIdOrderByCreatedAtDesc(storyId));
        Collections.reverse(tasks);
        return tasks;
    }

    private void requireStory(UUID storyId) {
        if (!storyRepo.existsById(storyId)) {
            throw new NotFoundException("Story not found: " + storyId);
        }
    }
}
