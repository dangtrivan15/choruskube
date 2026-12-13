package com.choruskube.core.service;

import com.choruskube.core.dto.StoryRunTaskResponse;
import com.choruskube.core.dto.StoryRunTaskUpdateRequest;
import com.choruskube.core.dto.StoryTaskBranch;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.StoryRunTask;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.BlockableItemType;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.StoryRunTaskRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * A Story run's Task set: the rows that say where each of the Story's Tasks stands in the run, and
 * the agent's moves of them. Reads the run snapshot itself rather than through {@code RunService},
 * which depends on this bean.
 */
@Service
public class StoryRunTaskService {

    private static final Pattern SHA = Pattern.compile("^[0-9a-f]{40}([0-9a-f]{24})?$");
    private static final Pattern BRANCH = Pattern.compile("^\\S{1,255}$");
    private static final Map<StoryTaskState, Set<StoryTaskState>> MOVES = Map.of(
            StoryTaskState.planned, Set.of(StoryTaskState.started),
            StoryTaskState.started, Set.of(StoryTaskState.built),
            StoryTaskState.built, Set.of(StoryTaskState.merged, StoryTaskState.started),
            StoryTaskState.merged, Set.of(StoryTaskState.merged, StoryTaskState.started));

    private final StoryRunTaskRepository rowRepo;
    private final TaskRepository taskRepo;
    private final WorkflowRunRepository runRepo;
    private final NodeExecutionRepository execRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final AuthorizationService authService;
    private final RunEventPublisher eventPublisher;
    private final ObjectMapper objectMapper;
    private final EntityManager entityManager;
    private final EpicReadinessAssembler readinessAssembler;
    private final StoryRepository storyRepo;
    private final EpicRepository epicRepo;

    public StoryRunTaskService(
            StoryRunTaskRepository rowRepo,
            TaskRepository taskRepo,
            WorkflowRunRepository runRepo,
            NodeExecutionRepository execRepo,
            GraphSnapshotBuilder snapshotBuilder,
            AuthorizationService authService,
            RunEventPublisher eventPublisher,
            ObjectMapper objectMapper,
            EntityManager entityManager,
            EpicReadinessAssembler readinessAssembler,
            StoryRepository storyRepo,
            EpicRepository epicRepo) {
        this.rowRepo = rowRepo;
        this.taskRepo = taskRepo;
        this.runRepo = runRepo;
        this.execRepo = execRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.authService = authService;
        this.eventPublisher = eventPublisher;
        this.objectMapper = objectMapper;
        this.entityManager = entityManager;
        this.readinessAssembler = readinessAssembler;
        this.storyRepo = storyRepo;
        this.epicRepo = epicRepo;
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
        authService.checkOrgAccess("workflow_run", runId);
        return list(runId);
    }

    /** Adds the Task to the run's set as {@code planned}; the caller's transaction owns the row. */
    @Transactional(propagation = Propagation.MANDATORY)
    public void join(UUID runId, UUID taskId) {
        StoryRunTask row = new StoryRunTask();
        row.setRunId(runId);
        row.setTaskId(taskId);
        rowRepo.save(row);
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
        if (!WorkflowRunStatusGroups.ACTIVE.contains(run.getStatus())) {
            throw new ForbiddenException("Run " + runId + " is " + run.getStatus() + " and takes no more moves");
        }
        JsonNode snapshot = readSnapshot(run);
        if (!ExecutorType.launchesAgent(executorType(snapshot, exec.getTemplateNodeId()))) {
            throw new ForbiddenException("Only an agent node moves a Task of the run's set");
        }

        StoryRunTask row = rowRepo.findLocked(runId, taskId)
                .orElseThrow(() -> new NotFoundException("Task " + taskId + " is not in run " + runId + "'s set"));
        Task task =
                taskRepo.findWithLockById(taskId).orElseThrow(() -> new NotFoundException("Task not found: " + taskId));
        entityManager.refresh(task);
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
        row.setUpdatedAt(java.time.Instant.now());
        rowRepo.save(row);

        eventPublisher.publishStoryTasksChanged(runId);
        if (statusChanged) {
            eventPublisher.publishRoadmapItemChanged(
                    "task", taskId, task.getStatus().name());
        }
        return toResponse(row, task);
    }

    /** Unfinished work outside the Story that holds back the Story, its Epic or a Task of the run's set. */
    @Transactional(readOnly = true)
    public List<StoryBlockers.OutsideBlocker> outsideBlockers(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        Story story = storyRepo
                .findById(run.getStoryId())
                .orElseThrow(() -> new NotFoundException("Story not found: " + run.getStoryId()));
        Set<UUID> taskIds =
                rowRepo.findByRunId(runId).stream().map(StoryRunTask::getTaskId).collect(Collectors.toSet());
        var candidates = readinessAssembler.loadEpicCandidates(story.getEpicId());
        var assembly = readinessAssembler.assemble(candidates, ReadinessAuthMode.INTERNAL_RUN, runId);
        return StoryBlockers.of(story, taskIds, candidates, assembly);
    }

    /** Why the run's Task set does not allow {@code decision} yet; empty when it does or the decision is not checked. */
    @Transactional(readOnly = true)
    public Optional<String> refusalOf(UUID runId, String decision) {
        if ("blocked".equals(decision)) {
            return outsideBlockers(runId).isEmpty()
                    ? Optional.of("Cannot finish with 'blocked': no Task of this run waits on unfinished work"
                            + " outside the Story")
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
        List<String> items = new java.util.ArrayList<>();
        for (StoryRunTaskResponse t : tasks) {
            if (!StoryTaskState.merged.name().equals(t.state())) {
                items.add("Task '" + t.title() + "' (" + t.taskId() + ") is " + t.state() + ", not merged");
            }
        }
        Map<UUID, String> titles =
                tasks.stream().collect(Collectors.toMap(StoryRunTaskResponse::taskId, StoryRunTaskResponse::title));
        for (StoryBlockers.OutsideBlocker b : outsideBlockers(runId)) {
            String blocker =
                    b.blockingType() + " '" + titleOf(b.blockingType(), b.blockingId()) + "' (" + b.blockingId() + ")";
            items.add(
                    b.blockedTaskId() == null
                            ? "This Story waits on " + blocker + " outside it"
                            : "Task '" + titles.get(b.blockedTaskId()) + "' (" + b.blockedTaskId() + ") waits on "
                                    + blocker + " outside this Story");
        }
        return items.isEmpty()
                ? Optional.empty()
                : Optional.of("Cannot finish with 'built': " + String.join("; ", items));
    }

    private String titleOf(BlockableItemType type, UUID id) {
        return switch (type) {
            case task -> taskRepo.findById(id).map(Task::getTitle).orElse("?");
            case story -> storyRepo.findById(id).map(Story::getTitle).orElse("?");
            case epic -> epicRepo.findById(id).map(e -> e.getTitle()).orElse("?");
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
