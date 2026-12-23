package com.choruskube.core.service;

import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.dto.StoryRunTaskResponse;
import com.choruskube.core.dto.StoryRunTaskUpdateRequest;
import com.choruskube.core.dto.StoryTaskBlocker;
import com.choruskube.core.dto.StoryTaskBranch;
import com.choruskube.core.dto.StoryTaskDeletion;
import com.choruskube.core.dto.StoryTaskPlan;
import com.choruskube.core.dto.StoryTaskWaiter;
import com.choruskube.core.dto.TaskStoryRun;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.StoryRunTask;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkItemDependency;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.BlockableItemType;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.observability.AuditDetail;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.RunPullRequestRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.StoryRunTaskRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkItemDependencyRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.Nullable;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A Story run's Task set: the rows that say where each of the Story's Tasks stands in the run, the
 * agent's moves of them, the checks on the plan an approval fixes the set from, and the seed that
 * fixes it. Reads the run snapshot itself rather than through {@code RunService}, which depends on
 * this bean.
 */
@Service
public class StoryRunTaskService {

    private static final Logger log = LoggerFactory.getLogger(StoryRunTaskService.class);
    private static final Pattern SHA = Pattern.compile("^[0-9a-f]{40}([0-9a-f]{24})?$");
    private static final Pattern BRANCH = Pattern.compile("^\\S{1,255}$");
    private static final String NOT_MENTIONED = "not mentioned by the plan";
    private static final String REMOVED = "removed";
    private static final String UNREADABLE_PLAN = StoryTaskPlanResolver.FILENAME + " is missing or unreadable";
    private static final Map<StoryTaskState, Set<StoryTaskState>> MOVES = Map.of(
            StoryTaskState.planned, Set.of(StoryTaskState.started),
            StoryTaskState.started, Set.of(StoryTaskState.built),
            StoryTaskState.built, Set.of(StoryTaskState.merged, StoryTaskState.started),
            StoryTaskState.merged, Set.of(StoryTaskState.merged, StoryTaskState.started));

    private final StoryRunTaskRepository rowRepo;
    private final TaskRepository taskRepo;
    private final WorkflowRunRepository runRepo;
    private final NodeExecutionRepository execRepo;
    private final RunPullRequestRepository prRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final AuthorizationService authService;
    private final RunEventPublisher eventPublisher;
    private final ObjectMapper objectMapper;
    private final EntityManager entityManager;
    private final EpicReadinessAssembler readinessAssembler;
    private final StoryRepository storyRepo;
    private final EpicRepository epicRepo;
    private final StoryTaskPlanResolver planResolver;
    private final WorkItemDependencyService dependencies;
    private final WorkItemDependencyRepository dependencyRepo;
    private final TaskGithubIssueCloser issueCloser;
    private final AuditSink auditSink;
    private final TransactionTemplate tx;
    private final TransactionTemplate readOnlyTx;

    /** What approving the plan made of the run's set, and the open issues of the Tasks it deleted. */
    public record SeedOutcome(String note, List<TaskGithubIssueCloser.CapturedIssue> closing) {}

    /** A change the seed announces once it has committed; {@code what} names it in a failure's log line. */
    private record Announcement(String what, Runnable send) {}

    private record Seeded(SeedOutcome outcome, List<Announcement> announcements) {}

    /**
     * What a plan approval recorded when it was clicked: the Tasks it may delete, and the dependency
     * ids of the outside waits on them the reviewer confirmed deleting too.
     */
    public record ListedDeletions(List<UUID> taskIds, List<UUID> confirmedWaits) {}

    /**
     * Why approving the gate's plan would be wrong; the Tasks approving it would delete, and what it
     * would leave waiting outside the Story, both null while it is wrong.
     */
    public record PlanReview(
            List<String> violations,
            @Nullable List<StoryTaskDeletion> deletions,
            @Nullable List<StoryTaskBlocker> blockers) {}

    /** A Story run's Story, that Story's Tasks oldest first and the run's set rows: what a plan is checked against. */
    private record StorySet(@Nullable UUID storyId, List<Task> tasksOldestFirst, List<StoryRunTask> rows) {

        Set<UUID> open() {
            return tasksOldestFirst.stream()
                    .filter(t -> t.getStatus() != WorkItemStatus.done)
                    .map(Task::getId)
                    .collect(Collectors.toSet());
        }

        Set<UUID> merged() {
            return rows.stream()
                    .filter(r -> r.getState() == StoryTaskState.merged)
                    .map(StoryRunTask::getTaskId)
                    .collect(Collectors.toSet());
        }
    }

    public StoryRunTaskService(
            StoryRunTaskRepository rowRepo,
            TaskRepository taskRepo,
            WorkflowRunRepository runRepo,
            NodeExecutionRepository execRepo,
            RunPullRequestRepository prRepo,
            GraphSnapshotBuilder snapshotBuilder,
            AuthorizationService authService,
            RunEventPublisher eventPublisher,
            ObjectMapper objectMapper,
            EntityManager entityManager,
            EpicReadinessAssembler readinessAssembler,
            StoryRepository storyRepo,
            EpicRepository epicRepo,
            StoryTaskPlanResolver planResolver,
            WorkItemDependencyService dependencies,
            WorkItemDependencyRepository dependencyRepo,
            TaskGithubIssueCloser issueCloser,
            AuditSink auditSink,
            PlatformTransactionManager transactionManager) {
        this.rowRepo = rowRepo;
        this.taskRepo = taskRepo;
        this.runRepo = runRepo;
        this.execRepo = execRepo;
        this.prRepo = prRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.authService = authService;
        this.eventPublisher = eventPublisher;
        this.objectMapper = objectMapper;
        this.entityManager = entityManager;
        this.readinessAssembler = readinessAssembler;
        this.storyRepo = storyRepo;
        this.epicRepo = epicRepo;
        this.planResolver = planResolver;
        this.dependencies = dependencies;
        this.dependencyRepo = dependencyRepo;
        this.issueCloser = issueCloser;
        this.auditSink = auditSink;
        this.tx = new TransactionTemplate(transactionManager);
        this.readOnlyTx = new TransactionTemplate(transactionManager);
        this.readOnlyTx.setReadOnly(true);
    }

    @Transactional(readOnly = true)
    public List<StoryRunTaskResponse> listForAgent(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        NodeExecutionUtil.requireInRun(exec, runId);
        return list(runId);
    }

    @Transactional(readOnly = true)
    public List<StoryRunTaskResponse> listForRun(UUID runId) {
        if (!runRepo.existsById(runId)) {
            throw new NotFoundException("Workflow run not found: " + runId);
        }
        authService.checkOrgAccess("workflow_run", runId);
        return list(runId);
    }

    /**
     * Each Task's row in the live run whose set holds it; a Task no live run holds is absent. One
     * live run per Story makes that row unique; were there two, the newer run's wins.
     */
    @Transactional(readOnly = true)
    public Map<UUID, TaskStoryRun> liveRowsOf(Collection<UUID> taskIds) {
        if (taskIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, TaskStoryRun> rows = new HashMap<>();
        for (StoryRunTask row : rowRepo.findInLiveRuns(Set.copyOf(taskIds), WorkflowRunStatusGroups.ACTIVE)) {
            rows.putIfAbsent(
                    row.getTaskId(),
                    new TaskStoryRun(row.getRunId(), row.getState().name()));
        }
        return rows;
    }

    @Transactional(readOnly = true)
    public boolean inLiveRunSet(UUID taskId) {
        return rowRepo.existsInLiveRun(taskId, WorkflowRunStatusGroups.ACTIVE);
    }

    /**
     * Settles the run's Task set in the transaction that finishes the run. When the run registered at
     * least one pull request and every one merged, each Task merged in this run is done and its
     * issue closes after commit; every other started, built or merged Task goes back to the backlog.
     * Only an in-progress Task moves, rows are kept, and a run without a set or still active is left.
     *
     * <p><strong>{@code MANDATORY}</strong>, and never signals "not settled" by throwing: an
     * exception crossing this proxy would mark the finish's transaction rollback-only.
     *
     * @return whether a Task closed
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean settle(WorkflowRun run) {
        if (run.getStoryId() == null
                || run.getTaskId() != null
                || !WorkflowRunStatusGroups.TERMINAL.contains(run.getStatus())) {
            return false;
        }
        List<StoryRunTask> rows = rowRepo.findByRunId(run.getId());
        if (rows.isEmpty()) {
            return false;
        }
        boolean landed = prRepo.everyPullRequestMerged(run.getId());
        // Every row's Task, a planned one's too: a move queued on that lock then finds the run ended.
        Map<UUID, Task> locked =
                lockInIdOrder(rows.stream().map(StoryRunTask::getTaskId).toList());
        int closed = 0;
        int returned = 0;
        for (StoryRunTask row : rows) {
            Task task = locked.get(row.getTaskId());
            if (task == null) {
                continue;
            }
            // Re-read behind the lock, where a move that held it first has committed: its state read
            // before would leave the Task that move started in progress.
            entityManager.refresh(row);
            if (row.getState() == StoryTaskState.planned || task.getStatus() != WorkItemStatus.in_progress) {
                continue;
            }
            boolean done = landed && row.getState() == StoryTaskState.merged;
            task.setStatus(done ? WorkItemStatus.done : WorkItemStatus.backlog);
            taskRepo.save(task);
            eventPublisher.publishRoadmapItemChanged(
                    "task", task.getId(), task.getStatus().name());
            if (done) {
                issueCloser.closeAfterCommit(task.getId(), run.getId());
                closed++;
            } else {
                returned++;
            }
        }
        if (closed + returned > 0) {
            log.info(
                    "Story run {} ended {}: closed {} Task(s), returned {} to the backlog",
                    run.getId(),
                    run.getStatus(),
                    closed,
                    returned);
        }
        return closed > 0;
    }

    /** Adds the Task to the run's set as {@code planned}; the caller's transaction owns the row. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void join(UUID runId, UUID taskId) {
        addRow(runId, taskId);
        eventPublisher.publishTaskStoryRunChanged(taskId, StoryTaskState.planned.name());
    }

    private void addRow(UUID runId, UUID taskId) {
        StoryRunTask row = new StoryRunTask();
        row.setRunId(runId);
        row.setTaskId(taskId);
        rowRepo.save(row);
    }

    /**
     * Announces, after commit, the set rows that deleting these Tasks removes with them: to each run
     * that lists one, and to the roadmap for a Task a live run listed. Call before the delete.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void announceRemovalOf(Collection<UUID> taskIds) {
        if (taskIds.isEmpty()) {
            return;
        }
        List<StoryRunTask> rows = rowRepo.findByTaskIdIn(Set.copyOf(taskIds));
        rows.stream().map(StoryRunTask::getRunId).distinct().forEach(eventPublisher::publishStoryTasksChanged);
        liveRowsOf(rows.stream().map(StoryRunTask::getTaskId).distinct().toList())
                .keySet()
                .forEach(taskId -> eventPublisher.publishTaskStoryRunChanged(taskId, REMOVED));
    }

    @Transactional
    public StoryRunTaskResponse move(UUID runId, UUID nodeExecId, UUID taskId, StoryRunTaskUpdateRequest req) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        NodeExecutionUtil.requireInRun(exec, runId);
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        if (run.getStoryId() == null || run.getTaskId() != null) {
            throw new ForbiddenException("Run " + runId + " is not a Story run");
        }
        requireLive(run);
        JsonNode snapshot = readSnapshot(run);
        if (!ExecutorType.launchesAgent(executorType(snapshot, exec.getTemplateNodeId()))) {
            throw new ForbiddenException("Only an agent node moves a Task of the run's set");
        }

        // Task before row, the order every Task deleter takes them in through the cascade: the
        // reverse deadlocks a move against a delete.
        Task task =
                taskRepo.findWithLockById(taskId).orElseThrow(() -> new NotFoundException("Task not found: " + taskId));
        entityManager.refresh(task);
        StoryRunTask row = rowRepo.findLocked(runId, taskId)
                .orElseThrow(() -> new NotFoundException("Task " + taskId + " is not in run " + runId + "'s set"));
        // A finish holds this lock until the run's end and its settlement commit; a move let through
        // after them would start a Task that no run settles any more.
        entityManager.refresh(run);
        requireLive(run);
        if (!run.getStoryId().equals(task.getStoryId())) {
            throw new ForbiddenException("Task " + taskId + " is not a Task of the run's Story");
        }

        StoryTaskState from = row.getState();
        StoryTaskState to = req.state();
        if (!MOVES.get(from).contains(to)) {
            throw new ConflictException("A Task cannot move from " + from + " to " + to);
        }
        List<StoryTaskBranch> branches = req.branches() == null ? List.of() : req.branches();
        validateBranches(branches, to, repoNames(snapshot));

        boolean statusChanged = false;
        if (from == StoryTaskState.planned) {
            if (task.getStatus() != WorkItemStatus.backlog) {
                throw new ConflictException("Task " + taskId + " is " + task.getStatus()
                        + ", so it cannot be started; only a backlog Task can");
            }
            task.setStatus(WorkItemStatus.in_progress);
            taskRepo.save(task);
            statusChanged = true;
        }

        row.setState(to);
        row.setBranches(writeBranches(branches));
        row.setNote(req.note());
        row.setUpdatedAt(Instant.now());
        rowRepo.save(row);

        eventPublisher.publishStoryTasksChanged(runId);
        eventPublisher.publishTaskStoryRunChanged(taskId, to.name());
        if (statusChanged) {
            eventPublisher.publishRoadmapItemChanged(
                    "task", taskId, task.getStatus().name());
        }
        return toResponse(row, task);
    }

    private static void requireLive(WorkflowRun run) {
        if (!WorkflowRunStatusGroups.ACTIVE.contains(run.getStatus())) {
            throw new ForbiddenException("Run " + run.getId() + " is " + run.getStatus() + " and takes no more moves");
        }
    }

    /**
     * Unfinished work outside the Story that holds back the Story, its Epic or a Task of the run's
     * set. None for a run whose Story is gone: deleting a Story nulls its runs' Story.
     */
    @Transactional(readOnly = true)
    public List<StoryBlockers.OutsideBlocker> outsideBlockers(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        Set<UUID> taskIds =
                rowRepo.findByRunId(runId).stream().map(StoryRunTask::getTaskId).collect(Collectors.toSet());
        return outsideBlockersOf(runId, run.getStoryId(), taskIds);
    }

    /** {@link #outsideBlockers}, for the Story's {@code taskIds} as the set; none without a Story. */
    private List<StoryBlockers.OutsideBlocker> outsideBlockersOf(
            UUID runId, @Nullable UUID storyId, Set<UUID> taskIds) {
        if (storyId == null) {
            return List.of();
        }
        Story story =
                storyRepo.findById(storyId).orElseThrow(() -> new NotFoundException("Story not found: " + storyId));
        var candidates = readinessAssembler.loadEpicCandidates(story.getEpicId());
        var assembly = readinessAssembler.assemble(candidates, ReadinessAuthMode.INTERNAL_RUN, runId);
        return StoryBlockers.of(story, taskIds, candidates, assembly);
    }

    /** Why the run's Task set does not allow {@code decision} yet; empty when it does or the decision is not checked. */
    @Transactional(readOnly = true)
    public Optional<String> refusalOf(UUID runId, String decision) {
        if ("blocked".equals(decision)) {
            return outsideBlockers(runId).isEmpty()
                    ? Optional.of("Cannot finish with 'blocked': neither this Story, its Epic nor a Task of"
                            + " this run waits on unfinished work outside the Story")
                    : Optional.empty();
        }
        if (!"built".equals(decision)) {
            return Optional.empty();
        }
        List<StoryRunTaskResponse> tasks = list(runId);
        if (tasks.isEmpty()) {
            return Optional.of(
                    "Cannot finish with 'built': this run's Task set is empty," + " so nothing approved is built");
        }
        List<String> items = new ArrayList<>();
        for (StoryRunTaskResponse t : tasks) {
            if (!StoryTaskState.merged.name().equals(t.state())) {
                items.add("Task '" + t.title() + "' (" + t.taskId() + ") is " + t.state() + ", not merged");
            }
        }
        items.addAll(describe(outsideBlockers(runId), tasks));
        return items.isEmpty()
                ? Optional.empty()
                : Optional.of("Cannot finish with 'built': " + String.join("; ", items));
    }

    /** {@link #outsideBlockers}, each as a sentence naming what waits and on what; empty when nothing does. */
    @Transactional(readOnly = true)
    public List<String> outsideBlockerItems(UUID runId) {
        List<StoryBlockers.OutsideBlocker> blockers = outsideBlockers(runId);
        return blockers.isEmpty() ? List.of() : describe(blockers, list(runId));
    }

    private List<String> describe(List<StoryBlockers.OutsideBlocker> blockers, List<StoryRunTaskResponse> tasks) {
        Map<UUID, String> titles =
                tasks.stream().collect(Collectors.toMap(StoryRunTaskResponse::taskId, StoryRunTaskResponse::title));
        List<String> items = new ArrayList<>();
        for (StoryBlockers.OutsideBlocker b : blockers) {
            String blocker = named(b.blockingType().name(), b.blockingId(), titleOf(b.blockingType(), b.blockingId()));
            items.add(
                    b.blockedTaskId() == null
                            ? "This Story waits on " + blocker + " outside it"
                            : named("Task", b.blockedTaskId(), titles.get(b.blockedTaskId())) + " waits on " + blocker
                                    + " outside this Story");
        }
        return items;
    }

    private static String capitalized(String type) {
        return Character.toUpperCase(type.charAt(0)) + type.substring(1);
    }

    /** {@code <kind> '<title>' (<id>)}, or {@code <kind> <id>} for an item deleted since it was read. */
    private static String named(String kind, UUID id, @Nullable String title) {
        return title == null ? kind + " " + id : kind + " '" + title + "' (" + id + ")";
    }

    /** Why approving {@code plan} would be wrong; empty when it is valid. An empty plan is an unreadable file. */
    private static List<String> planViolations(StorySet story, Optional<StoryTaskPlan> plan) {
        if (plan.isEmpty()) {
            return List.of(UNREADABLE_PLAN);
        }
        Set<UUID> open = story.open();
        Set<UUID> merged = story.merged();
        Set<UUID> keep = new LinkedHashSet<>(plan.get().keep());
        List<String> violations = new ArrayList<>();
        for (UUID id : keep) {
            if (!open.contains(id)) {
                violations.add("keep names " + id + ", which is not an open Task of this Story");
            }
        }
        for (UUID id : dropReasons(plan.get()).keySet()) {
            if (merged.contains(id)) {
                violations.add("drop names " + id + ", which is merged in this run");
            }
            if (keep.contains(id)) {
                violations.add(id + " is in both keep and drop");
            }
        }
        return violations;
    }

    /**
     * The Story's Tasks approving {@code plan} would delete, oldest first, with the plan's reason or
     * {@link #NOT_MENTIONED}: every one {@link #leftOut}. Holds only before the approval creates any
     * Task, since one it creates is left out of the plan too; the click stores this list on the
     * approval, and the seed deletes no Task off it.
     */
    private List<StoryTaskDeletion> plannedDeletions(StorySet story, StoryTaskPlan plan) {
        Map<UUID, String> reasons = dropReasons(plan);
        List<Task> deleting = leftOut(story, plan);
        Map<UUID, List<StoryTaskWaiter>> waiting = outsideWaiters(
                story.storyId(), deleting.stream().map(Task::getId).toList());
        return deleting.stream()
                .map(t -> new StoryTaskDeletion(
                        t.getId(),
                        t.getTitle(),
                        reasons.getOrDefault(t.getId(), NOT_MENTIONED),
                        waiting.getOrDefault(t.getId(), List.of())))
                .toList();
    }

    /**
     * Per Task of {@code taskIds}, the work outside {@code storyId} that waits on it, oldest edge
     * first: a Task of another Story, another Story, or an Epic. The gate's list and the seed's check
     * both read it, so the waits a reviewer confirmed are the ones the seed compares against.
     */
    private Map<UUID, List<StoryTaskWaiter>> outsideWaiters(@Nullable UUID storyId, Collection<UUID> taskIds) {
        if (storyId == null || taskIds.isEmpty()) {
            return Map.of();
        }
        Map<UUID, List<StoryTaskWaiter>> waiting = new HashMap<>();
        dependencyRepo.findByBlockingItemTypeAndBlockingItemIdIn(BlockableItemType.task, taskIds).stream()
                .sorted(Comparator.comparing(
                                WorkItemDependency::getCreatedAt, Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(WorkItemDependency::getId))
                .forEach(edge -> waiterOf(storyId, edge)
                        .ifPresent(w -> waiting.computeIfAbsent(edge.getBlockingItemId(), id -> new ArrayList<>())
                                .add(w)));
        return waiting;
    }

    /** What {@code edge} holds back, unless it sits inside {@code storyId} or no longer exists. */
    private Optional<StoryTaskWaiter> waiterOf(UUID storyId, WorkItemDependency edge) {
        UUID id = edge.getBlockedItemId();
        return switch (edge.getBlockedItemType()) {
            case task ->
                taskRepo.findById(id)
                        .filter(t -> !storyId.equals(t.getStoryId()))
                        .map(t -> {
                            Optional<Story> in =
                                    Optional.ofNullable(t.getStoryId()).flatMap(storyRepo::findById);
                            return new StoryTaskWaiter(
                                    edge.getId(),
                                    BlockableItemType.task.name(),
                                    id,
                                    t.getTitle(),
                                    in.map(x -> BlockableItemType.story.name()).orElse(null),
                                    in.map(Story::getId).orElse(null),
                                    in.map(Story::getTitle).orElse(null));
                        });
            case story ->
                storyId.equals(id)
                        ? Optional.empty()
                        : storyRepo.findById(id).map(st -> {
                            Optional<Epic> in =
                                    Optional.ofNullable(st.getEpicId()).flatMap(epicRepo::findById);
                            return new StoryTaskWaiter(
                                    edge.getId(),
                                    BlockableItemType.story.name(),
                                    id,
                                    st.getTitle(),
                                    in.map(x -> BlockableItemType.epic.name()).orElse(null),
                                    in.map(Epic::getId).orElse(null),
                                    in.map(Epic::getTitle).orElse(null));
                        });
            case epic ->
                epicRepo.findById(id)
                        .map(e -> new StoryTaskWaiter(
                                edge.getId(), BlockableItemType.epic.name(), id, e.getTitle(), null, null, null));
        };
    }

    /**
     * The outside blockers of the set the seed would leave: each row it does not delete, and each kept
     * Task that {@link #joinsTheSet} would join. A Task the approval's proposal creates does not exist
     * yet, so the dependencies it brings are not counted.
     */
    private List<StoryTaskBlocker> plannedBlockers(
            UUID runId, StorySet story, StoryTaskPlan plan, List<StoryTaskDeletion> deletions) {
        Set<UUID> deleted = deletions.stream().map(StoryTaskDeletion::taskId).collect(Collectors.toSet());
        Set<UUID> left = story.rows().stream()
                .map(StoryRunTask::getTaskId)
                .filter(id -> !deleted.contains(id))
                .collect(Collectors.toCollection(HashSet::new));
        Map<UUID, Task> tasks =
                story.tasksOldestFirst().stream().collect(Collectors.toMap(Task::getId, Function.identity()));
        for (UUID id : plan.keep()) {
            Task task = tasks.get(id);
            if (task != null && joinsTheSet(task)) {
                left.add(id);
            }
        }
        Map<UUID, String> titles =
                story.tasksOldestFirst().stream().collect(Collectors.toMap(Task::getId, Task::getTitle));
        return outsideBlockersOf(runId, story.storyId(), left).stream()
                .map(b -> new StoryTaskBlocker(
                        b.blockedTaskId(),
                        b.blockedTaskId() == null ? null : titles.get(b.blockedTaskId()),
                        b.blockingType().name(),
                        b.blockingId(),
                        titleOf(b.blockingType(), b.blockingId())))
                .toList();
    }

    /** {@link #planViolations} of the plan the gate would approve. */
    public List<String> planViolationsAt(UUID runId, UUID gateTemplateNodeId) {
        return reviewAt(runId, gateTemplateNodeId).violations();
    }

    /** The plan the gate would approve, checked, and what approving it would do; see {@link PlanReview}. */
    public PlanReview reviewAt(UUID runId, UUID gateTemplateNodeId) {
        return review(runId, planAt(runId, gateTemplateNodeId));
    }

    /** {@link #reviewAt(UUID, UUID)} from the gate's required artifacts a caller already resolved. */
    public PlanReview reviewAt(UUID runId, List<ResolvedArtifactGroup> requiredArtifacts) {
        return review(runId, planAt(runId, requiredArtifacts));
    }

    /**
     * In one read-only transaction, whose statements each read the latest commit. The plan file is
     * fetched before it opens, so no connection waits on storage.
     */
    private PlanReview review(UUID runId, Optional<StoryTaskPlan> plan) {
        return readOnlyTx.execute(status -> {
            StorySet story = readStorySet(runId);
            List<String> violations = planViolations(story, plan);
            if (!violations.isEmpty()) {
                return new PlanReview(violations, null, null);
            }
            List<StoryTaskDeletion> deletions = plannedDeletions(story, plan.orElseThrow());
            return new PlanReview(violations, deletions, plannedBlockers(runId, story, plan.orElseThrow(), deletions));
        });
    }

    /**
     * Fixes the run's Task set from the plan the gate approved, in one transaction. Each kept Task,
     * and each Task this approval created under the Story, joins as {@code planned} only if it is in
     * the backlog when locked, since a run starts only a backlog Task; a row already there stays as
     * it is. Of the Tasks the click listed for deletion, each one still deletable is deleted with its
     * dependency edges, unless work outside the Story waits on it through an edge the click did not
     * confirm; with no list ({@code null}), nothing is deleted. After commit, a deleted
     * Task's open GitHub issue is closed and the changes are announced, each on its own.
     *
     * @throws IllegalStateException when the plan is no longer valid; nothing is then written
     */
    public SeedOutcome seedAtPlanApproval(
            UUID runId, UUID gateTemplateNodeId, List<UUID> createdTaskIds, @Nullable ListedDeletions listed) {
        Optional<StoryTaskPlan> approved = planAt(runId, gateTemplateNodeId);
        Seeded seeded = tx.execute(status -> seed(runId, approved, createdTaskIds, listed));
        // Sent here, not from the transaction's after-commit hooks: thrown there, one failed send
        // skips every hook after it and fails the seed that has committed.
        for (Announcement announcement : seeded.announcements()) {
            try {
                announcement.send().run();
            } catch (RuntimeException e) {
                log.warn("Seeded the Task set of run {}, but announcing {} failed", runId, announcement.what(), e);
            }
        }
        return seeded.outcome();
    }

    private Seeded seed(
            UUID runId, Optional<StoryTaskPlan> approved, List<UUID> createdTaskIds, @Nullable ListedDeletions listed) {
        List<String> violations = planViolations(readStorySet(runId), approved);
        if (!violations.isEmpty()) {
            throw new IllegalStateException("The approved Task plan is invalid: " + String.join("; ", violations));
        }
        StoryTaskPlan plan = approved.orElseThrow();
        UUID storyId = storyOf(runId);

        Set<UUID> set = rowRepo.findByRunId(runId).stream()
                .map(StoryRunTask::getTaskId)
                .collect(Collectors.toCollection(HashSet::new));
        Set<UUID> joining = new LinkedHashSet<>(plan.keep());
        List<Task> created = taskRepo.findAllById(Set.copyOf(createdTaskIds));
        created.stream()
                .filter(t -> storyId.equals(t.getStoryId()))
                .map(Task::getId)
                .forEach(joining::add);
        List<UUID> gone = createdTaskIds.stream()
                .filter(id -> created.stream().noneMatch(t -> t.getId().equals(id)))
                .collect(Collectors.toCollection(ArrayList::new));
        joining.removeAll(set);
        List<UUID> deletable = listed == null ? List.of() : listed.taskIds();
        Map<UUID, Task> locked = lockInIdOrder(
                Stream.concat(joining.stream(), deletable.stream()).toList());
        Set<UUID> busy = withLiveRunsOfTheirOwn(locked.keySet());
        List<Announcement> announcements = new ArrayList<>();
        List<String> notJoined = new ArrayList<>();
        for (UUID taskId : joining) {
            Task task = locked.get(taskId);
            if (task == null) {
                gone.add(taskId);
                continue;
            }
            if (!joinsTheSet(task)) {
                notJoined.add("'" + task.getTitle() + "' (" + task.getStatus() + ")");
                continue;
            }
            set.add(taskId);
            addRow(runId, taskId);
            announcements.add(new Announcement(
                    "that Task " + taskId + " joined it",
                    () -> eventPublisher.publishTaskStoryRunChanged(taskId, StoryTaskState.planned.name())));
        }

        List<Task> deleting = new ArrayList<>();
        List<String> unconfirmed = new ArrayList<>();
        Set<UUID> confirmed = listed == null ? Set.of() : new HashSet<>(listed.confirmedWaits());
        List<Task> candidates = stillDeletable(runId, storyId, plan, deletable, locked, busy);
        Map<UUID, List<StoryTaskWaiter>> waiting =
                outsideWaiters(storyId, candidates.stream().map(Task::getId).toList());
        for (Task task : candidates) {
            List<String> waits = waiting.getOrDefault(task.getId(), List.of()).stream()
                    .filter(w -> !confirmed.contains(w.dependencyId()))
                    .map(w -> named(capitalized(w.type()), w.id(), w.title()))
                    .toList();
            if (waits.isEmpty()) {
                deleting.add(task);
            } else {
                unconfirmed.add("'" + task.getTitle() + "' (" + String.join(", ", waits) + " waits on it)");
            }
        }
        List<TaskGithubIssueCloser.CapturedIssue> closing =
                issueCloser.capture(deleting.stream().map(Task::getId).toList());
        Map<UUID, String> reasons = dropReasons(plan);
        List<String> named = new ArrayList<>();
        for (Task task : deleting) {
            auditSink.record(
                    AuditSink.TASK_DELETED,
                    "task",
                    task.getId(),
                    AuditDetail.json(objectMapper, DefaultTaskService.snapshot(task), null));
            // work_item_dependency is polymorphic with no foreign key, so nothing cascades its edges.
            dependencies.deleteAllReferencing(BlockableItemType.task, task.getId());
            taskRepo.delete(task);
            UUID taskId = task.getId();
            if (set.remove(taskId)) {
                announcements.add(new Announcement(
                        "that Task " + taskId + " left it",
                        () -> eventPublisher.publishTaskStoryRunChanged(taskId, REMOVED)));
            }
            announcements.add(new Announcement(
                    "the deletion of Task " + taskId,
                    () -> eventPublisher.publishRoadmapItemChanged("task", taskId, "deleted")));
            named.add("'" + task.getTitle() + "' (" + reasons.getOrDefault(taskId, NOT_MENTIONED) + ")");
        }
        announcements.add(new Announcement("its change", () -> eventPublisher.publishStoryTasksChanged(runId)));
        issueCloser.closeCapturedAfterCommit(closing, runId);

        String note = "Plan approved: " + set.size() + " Task(s) in this run's set";
        if (!notJoined.isEmpty()) {
            note += "; did not add " + notJoined.size() + " Task(s) that are not in the backlog: "
                    + String.join(", ", notJoined);
        }
        if (!gone.isEmpty()) {
            note += "; did not add " + gone.size() + " Task(s) deleted since the approval: "
                    + gone.stream().map(UUID::toString).collect(Collectors.joining(", "));
        }
        if (listed == null) {
            note += "; nothing deleted: this approval recorded no list of Tasks to delete";
        } else if (!named.isEmpty()) {
            note += "; deleted " + named.size() + " Task(s) the plan leaves out: " + String.join(", ", named);
        }
        if (!unconfirmed.isEmpty()) {
            note += "; did not delete " + unconfirmed.size()
                    + " Task(s) that work outside this Story waits on, which the approval did not confirm: "
                    + String.join(", ", unconfirmed);
        }
        return new Seeded(new SeedOutcome(note, closing), announcements);
    }

    /**
     * The Story's open Tasks the plan neither keeps nor has merged in this run, oldest first. A Task
     * with a live run of its own is never one: deleting it would orphan that run.
     */
    private List<Task> leftOut(StorySet story, StoryTaskPlan plan) {
        Set<UUID> merged = story.merged();
        Set<UUID> keep = Set.copyOf(plan.keep());
        List<Task> candidates = story.tasksOldestFirst().stream()
                .filter(t -> isLeftOut(t, keep, merged, Set.of()))
                .toList();
        Set<UUID> busy =
                withLiveRunsOfTheirOwn(candidates.stream().map(Task::getId).toList());
        return candidates.stream().filter(t -> isLeftOut(t, keep, merged, busy)).toList();
    }

    /**
     * Whether approving a plan that keeps {@code keep} deletes a Task of the Story: open, not merged
     * in this run, not kept, and without a live run of its own. The gate's list and the seed's
     * deletions both read it, so what a person saw listed is what the seed deletes.
     */
    private static boolean isLeftOut(Task task, Set<UUID> keep, Set<UUID> merged, Set<UUID> busy) {
        UUID id = task.getId();
        return task.getStatus() != WorkItemStatus.done
                && !merged.contains(id)
                && !keep.contains(id)
                && !busy.contains(id);
    }

    /**
     * Whether a kept Task joins the set: a run starts only a backlog Task, so one in progress (under a
     * run of its own, or left so by one that ended) would sit planned until the run is cancelled.
     * The seed and the gate's blocker list both read it.
     */
    private static boolean joinsTheSet(Task task) {
        return task.getStatus() == WorkItemStatus.backlog;
    }

    /**
     * Locks each Task as a Task start locks it and re-reads it; a Task already gone is absent. Every
     * Task a seed locks is locked here, in one id order, so two seeds of one Story cannot deadlock.
     */
    private Map<UUID, Task> lockInIdOrder(Collection<UUID> taskIds) {
        Map<UUID, Task> locked = new HashMap<>();
        for (UUID taskId : new TreeSet<>(taskIds)) {
            taskRepo.findWithLockById(taskId).ifPresent(task -> {
                entityManager.refresh(task);
                locked.put(taskId, task);
            });
        }
        return locked;
    }

    /**
     * The listed Tasks that may still be deleted, in the listed order, read under their lock: one
     * that meanwhile closed, left the Story, merged in this run, was kept or got a live run of its
     * own stays.
     */
    private List<Task> stillDeletable(
            UUID runId, UUID storyId, StoryTaskPlan plan, List<UUID> listed, Map<UUID, Task> locked, Set<UUID> busy) {
        Set<UUID> merged = mergedIn(runId);
        Set<UUID> keep = Set.copyOf(plan.keep());
        return listed.stream()
                .distinct()
                .map(locked::get)
                .filter(Objects::nonNull)
                .filter(t -> storyId.equals(t.getStoryId()) && isLeftOut(t, keep, merged, busy))
                .toList();
    }

    private Set<UUID> withLiveRunsOfTheirOwn(Collection<UUID> taskIds) {
        if (taskIds.isEmpty()) {
            return Set.of();
        }
        return runRepo.findByTaskIdInAndStatusInAndDeletedAtIsNull(taskIds, WorkflowRunStatusGroups.ACTIVE).stream()
                .map(WorkflowRun::getTaskId)
                .collect(Collectors.toSet());
    }

    private UUID storyOf(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        if (run.getStoryId() == null) {
            throw new IllegalStateException("Run " + runId + " is not a Story run");
        }
        return run.getStoryId();
    }

    private Optional<StoryTaskPlan> planAt(UUID runId, UUID gateTemplateNodeId) {
        return planAt(runId, () -> planResolver.resolve(runId, gateTemplateNodeId));
    }

    private Optional<StoryTaskPlan> planAt(UUID runId, List<ResolvedArtifactGroup> requiredArtifacts) {
        return planAt(runId, () -> planResolver.resolve(runId, requiredArtifacts));
    }

    private Optional<StoryTaskPlan> planAt(UUID runId, Supplier<Optional<StoryTaskPlan>> read) {
        try {
            return read.get();
        } catch (IllegalArgumentException e) {
            // The refusal shown on the gate cannot say why; this is the only trace of it.
            log.warn("Run {}: {}", runId, e.getMessage(), e);
            return Optional.empty();
        }
    }

    private StorySet readStorySet(UUID runId) {
        UUID storyId = runRepo.findById(runId)
                .orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId))
                .getStoryId();
        List<Task> tasks = storyId == null
                ? List.of()
                : taskRepo.findByStoryIdOrderByCreatedAtDesc(storyId).stream()
                        .sorted(Comparator.comparing(Task::getCreatedAt).thenComparing(Task::getId))
                        .toList();
        return new StorySet(storyId, tasks, rowRepo.findByRunId(runId));
    }

    private Set<UUID> mergedIn(UUID runId) {
        return rowRepo.findByRunId(runId).stream()
                .filter(r -> r.getState() == StoryTaskState.merged)
                .map(StoryRunTask::getTaskId)
                .collect(Collectors.toSet());
    }

    /** Each dropped id once, in the plan's order, with the reason it is first dropped for. */
    private static Map<UUID, String> dropReasons(StoryTaskPlan plan) {
        Map<UUID, String> reasons = new LinkedHashMap<>();
        for (StoryTaskPlan.Drop drop : plan.drop()) {
            reasons.putIfAbsent(drop.id(), drop.reason());
        }
        return reasons;
    }

    private @Nullable String titleOf(BlockableItemType type, UUID id) {
        return switch (type) {
            case task -> taskRepo.findById(id).map(Task::getTitle).orElse(null);
            case story -> storyRepo.findById(id).map(Story::getTitle).orElse(null);
            case epic -> epicRepo.findById(id).map(Epic::getTitle).orElse(null);
        };
    }

    private List<StoryRunTaskResponse> list(UUID runId) {
        List<StoryRunTask> rows = rowRepo.findByRunId(runId);
        if (rows.isEmpty()) {
            return List.of();
        }
        Map<UUID, Task> tasks = taskRepo
                .findAllById(rows.stream().map(StoryRunTask::getTaskId).toList())
                .stream()
                .collect(Collectors.toMap(Task::getId, Function.identity()));
        return rows.stream()
                .filter(r -> tasks.containsKey(r.getTaskId()))
                .sorted(Comparator.comparing(
                                (StoryRunTask r) -> tasks.get(r.getTaskId()).getCreatedAt())
                        .thenComparing(StoryRunTask::getTaskId))
                .map(r -> toResponse(r, tasks.get(r.getTaskId())))
                .toList();
    }

    private StoryRunTaskResponse toResponse(StoryRunTask row, Task task) {
        return new StoryRunTaskResponse(
                row.getTaskId(),
                task.getTitle(),
                row.getState().name(),
                readBranches(row.getBranches()),
                row.getNote(),
                row.getUpdatedAt());
    }

    private static void validateBranches(List<StoryTaskBranch> branches, StoryTaskState to, Set<String> repoNames) {
        if (to == StoryTaskState.merged && branches.isEmpty()) {
            throw new BadRequestException("A merged Task needs the branch it landed on");
        }
        for (StoryTaskBranch b : branches) {
            if (!repoNames.contains(b.repo())) {
                throw new BadRequestException("Branch repo '" + b.repo() + "' is not a repo of this run");
            }
            if (!SHA.matcher(b.sha()).matches()) {
                throw new BadRequestException("Branch sha for '" + b.repo() + "' is not a full commit hash");
            }
            if (!BRANCH.matcher(b.branch()).matches()) {
                throw new BadRequestException("Branch name for '" + b.repo() + "' must be 1-255 characters, no spaces");
            }
        }
    }

    private JsonNode readSnapshot(WorkflowRun run) {
        try {
            return objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
        } catch (Exception e) {
            throw new RuntimeException("Failed to build graph snapshot", e);
        }
    }

    private static String executorType(JsonNode snapshot, UUID templateNodeId) {
        for (JsonNode node : snapshot.path("nodes")) {
            if (templateNodeId.toString().equals(node.path("template_node_id").asText())) {
                return node.path("executor_type").asText(null);
            }
        }
        return null;
    }

    private static Set<String> repoNames(JsonNode snapshot) {
        Set<String> names = new HashSet<>();
        for (JsonNode repo : snapshot.path("repos")) {
            names.add(repo.path("name").asText());
        }
        return names;
    }

    private String writeBranches(List<StoryTaskBranch> branches) {
        try {
            return objectMapper.writeValueAsString(branches);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Cannot serialise branches", e);
        }
    }

    private List<StoryTaskBranch> readBranches(String json) {
        try {
            return objectMapper.readValue(json, new TypeReference<>() {});
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Stored branches are unreadable", e);
        }
    }
}
