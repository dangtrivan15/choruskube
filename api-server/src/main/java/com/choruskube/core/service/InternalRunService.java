package com.choruskube.core.service;

import com.choruskube.core.dto.*;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.*;
import com.choruskube.core.model.enums.*;
import com.choruskube.core.observability.UsageSink;
import com.choruskube.core.repository.*;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.Nullable;
import java.time.Instant;
import java.util.*;
import java.util.Optional;
import org.hibernate.Hibernate;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.server.ResponseStatusException;

@Service
public class InternalRunService {

    private static final Logger log = LoggerFactory.getLogger(InternalRunService.class);
    static final String WORKFLOW_UPDATE_INTAKE = "{\"kind\":\"workflow_update\"}";

    private final WorkflowRunRepository runRepo;
    private final NodeExecutionRepository execRepo;
    private final ExecutionLogRepository logRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final RunEventPublisher eventPublisher;
    private final ObjectMapper objectMapper;
    private final EpicService epicService;
    private final StoryService storyService;
    private final TaskService taskService;
    private final RunService runService;
    private final Optional<QuotaChecker> quotaService;
    private final UsageSink usageSink;
    private final GitRepoRepository gitRepoRepo;
    private final RunPullRequestService runPullRequestService;
    private final GraphTemplateRepository graphTemplateRepo;
    private final SoftwareProjectRepository softwareProjectRepo;
    private final TemplateNodeRepository templateNodeRepo;
    private final NodeDefinitionRepository nodeDefinitionRepo;
    private final StoryRepository storyRepo;
    private final TaskRepository taskRepo;
    private final EpicRepository epicRepo;
    private final RoadmapGraphService roadmapGraphService;
    private final DecisionOptionsResolver decisionOptionsResolver;
    private final WorkItemDependencyRepository dependencyRepo;
    private final ArtifactService artifactService;
    private final WorkItemDependencyService workItemDependencyService;
    private final MilestoneService milestoneService;
    private final TaskSettlementService taskSettlement;
    private final GateRecheckService gateRecheck;
    private final RunStorageScope runStorageScope;
    private final StoryRunTaskService storyRunTasks;

    @Value("${artifact.enforcement.mode:warn}")
    private String artifactEnforcementMode;

    public InternalRunService(
            WorkflowRunRepository runRepo,
            NodeExecutionRepository execRepo,
            ExecutionLogRepository logRepo,
            GraphSnapshotBuilder snapshotBuilder,
            RunEventPublisher eventPublisher,
            ObjectMapper objectMapper,
            EpicService epicService,
            StoryService storyService,
            TaskService taskService,
            RunService runService,
            Optional<QuotaChecker> quotaService,
            UsageSink usageSink,
            GitRepoRepository gitRepoRepo,
            RunPullRequestService runPullRequestService,
            GraphTemplateRepository graphTemplateRepo,
            SoftwareProjectRepository softwareProjectRepo,
            TemplateNodeRepository templateNodeRepo,
            NodeDefinitionRepository nodeDefinitionRepo,
            StoryRepository storyRepo,
            TaskRepository taskRepo,
            EpicRepository epicRepo,
            RoadmapGraphService roadmapGraphService,
            DecisionOptionsResolver decisionOptionsResolver,
            WorkItemDependencyRepository dependencyRepo,
            ArtifactService artifactService,
            WorkItemDependencyService workItemDependencyService,
            MilestoneService milestoneService,
            TaskSettlementService taskSettlement,
            GateRecheckService gateRecheck,
            RunStorageScope runStorageScope,
            StoryRunTaskService storyRunTasks) {
        this.runRepo = runRepo;
        this.execRepo = execRepo;
        this.logRepo = logRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.eventPublisher = eventPublisher;
        this.objectMapper = objectMapper;
        this.epicService = epicService;
        this.storyService = storyService;
        this.taskService = taskService;
        this.runService = runService;
        this.quotaService = quotaService;
        this.usageSink = usageSink;
        this.gitRepoRepo = gitRepoRepo;
        this.runPullRequestService = runPullRequestService;
        this.graphTemplateRepo = graphTemplateRepo;
        this.softwareProjectRepo = softwareProjectRepo;
        this.templateNodeRepo = templateNodeRepo;
        this.nodeDefinitionRepo = nodeDefinitionRepo;
        this.storyRepo = storyRepo;
        this.taskRepo = taskRepo;
        this.epicRepo = epicRepo;
        this.roadmapGraphService = roadmapGraphService;
        this.decisionOptionsResolver = decisionOptionsResolver;
        this.dependencyRepo = dependencyRepo;
        this.artifactService = artifactService;
        this.workItemDependencyService = workItemDependencyService;
        this.milestoneService = milestoneService;
        this.taskSettlement = taskSettlement;
        this.gateRecheck = gateRecheck;
        this.runStorageScope = runStorageScope;
        this.storyRunTasks = storyRunTasks;
    }

    public NodeExecutionResponse createNodeExecution(UUID runId, InternalCreateNodeExecutionRequest req) {
        // Validate the run exists before exec creation; the quota check resolves the owning org from
        // the run id (the agent path has no TenantContext).
        runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));

        int iteration = req.iteration() > 0 ? req.iteration() : 1;

        // A Temporal retry of this step finds the row its earlier attempt inserted, still pending
        // as nothing moves it before the workflow holds its id. Checked before the quota check and
        // answered without a usage record or event: those ran once, for the insert.
        Optional<NodeExecution> existing =
                execRepo.findByWorkflowRunIdAndTemplateNodeIdAndIteration(runId, req.templateNodeId(), iteration);
        if (existing.isPresent() && existing.get().getStatus() == NodeExecutionStatus.pending) {
            return toNodeExecResponse(existing.get());
        }

        quotaService.ifPresent(svc -> svc.checkNodeExecutionQuota(runId)); // throws QuotaExceededException (429)

        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(req.templateNodeId());
        exec.setGraphVersion(req.graphVersion());
        exec.setIteration(iteration);
        exec.setLabel(req.label());
        try {
            exec = execRepo.save(exec);
        } catch (DataIntegrityViolationException raceLoss) {
            // Lost a concurrent insert of the same key: the winner's row is this repeat's own
            // only while it is still pending.
            NodeExecution raced = execRepo.findByWorkflowRunIdAndTemplateNodeIdAndIteration(
                            runId, req.templateNodeId(), iteration)
                    .orElseThrow(() -> raceLoss);
            if (raced.getStatus() != NodeExecutionStatus.pending) {
                throw raceLoss;
            }
            return toNodeExecResponse(raced);
        }

        usageSink.record(UsageSink.EXECUTION_STARTED, "node_execution", exec.getId(), null);

        eventPublisher.publishNodeStatusChanged(
                runId, exec.getId(), exec.getStatus().name());
        return toNodeExecResponse(exec);
    }

    public NodeExecutionResponse updateNodeExecutionStatus(
            UUID runId, UUID nodeExecId, InternalUpdateNodeExecutionRequest req) {
        return toNodeExecResponse(applyStatus(runId, nodeExecId, req, false));
    }

    /**
     * The orchestrator's status write. A gate-open write that asks for update intake marks the gate
     * when {@code mayMarkIntake}; the reply then says whether the gate is marked, so the workflow and
     * the API agree on which path its decisions take.
     */
    public InternalNodeExecutionStatusResponse updateNodeExecutionStatusFromOrchestrator(
            UUID runId, UUID nodeExecId, InternalUpdateNodeExecutionRequest req, boolean mayMarkIntake) {
        NodeExecution exec = applyStatus(runId, nodeExecId, req, mayMarkIntake);
        Boolean confirmed = req.requestsUpdateIntake() ? exec.getDecisionIntake() != null : null;
        return new InternalNodeExecutionStatusResponse(toNodeExecResponse(exec), confirmed);
    }

    private NodeExecution applyStatus(
            UUID runId, UUID nodeExecId, InternalUpdateNodeExecutionRequest req, boolean mayMarkIntake) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));

        // Checked before any setter or storage read below, so a refused write mutates nothing
        // and never reveals whether another run's objects exist.
        runStorageScope.requireContainedRefs(exec.getWorkflowRunId(), req.artifactRefs());

        if (exec.getStatus() == NodeExecutionStatus.invalidated) {
            log.info("Ignoring {} for node execution {} of run {}: it was replaced", req.status(), nodeExecId, runId);
            return exec;
        }

        // A retried gate-open write can land after a decision claimed the gate: finalizing (an
        // approval) or running (RunService's awaiting_human -> running claim). Applied, it would
        // reopen a gate the workflow is already past, and the next step on its path fails the node.
        if ("awaiting_human".equals(req.status())
                && (exec.getStatus() == NodeExecutionStatus.finalizing
                        || exec.getStatus() == NodeExecutionStatus.running)) {
            log.info(
                    "Ignoring awaiting_human for node execution {} of run {}: it is {}",
                    nodeExecId,
                    runId,
                    exec.getStatus());
            return exec;
        }

        // Defense-in-depth: reject completed status with empty result only on rejection,
        // where the AI node must provide a reason. Human nodes approved without feedback
        // legitimately have no result text.
        if ("completed".equals(req.status())
                && DecisionOptionsResolver.REJECTED_DECISION.equals(exec.getDecision())
                && (req.result() == null || req.result().isBlank())) {
            throw new IllegalArgumentException("Cannot mark rejected node completed with empty result");
        }

        boolean opensGate = "awaiting_human".equals(req.status()) && exec.getWaitingSince() == null;
        exec.setStatus(NodeExecutionStatus.valueOf(req.status()));
        if (req.result() != null) exec.setResult(req.result());
        if (req.artifactRefs() != null) exec.setArtifactRefs(req.artifactRefs());
        if (req.podName() != null) exec.setPodName(req.podName());
        if (req.jobSecretHash() != null) exec.setJobSecretHash(req.jobSecretHash());
        if (req.errorMessage() != null) exec.setErrorMessage(req.errorMessage());
        if (req.finalizeMode() != null) exec.setFinalizeMode(req.finalizeMode());
        if (mayMarkIntake && req.requestsUpdateIntake() && "awaiting_human".equals(req.status())) {
            exec.setDecisionIntake(WORKFLOW_UPDATE_INTAKE);
        }

        String status = req.status();
        Instant now = Instant.now();
        if ("running".equals(status) && exec.getStartedAt() == null) exec.setStartedAt(now);
        // The stamp never moves once set: a retried open write, even after a claim, must not reset the wait.
        if (opensGate) exec.setWaitingSince(now);
        if ("completed".equals(status) || "failed".equals(status)) exec.setCompletedAt(now);

        if ("completed".equals(status) && exec.getDecision() == null) {
            if (!hasConditionalEdges(runId, exec.getTemplateNodeId())) {
                exec.setDecision("no_decision");
            }
        }

        if ("completed".equals(status)) {
            enforceOutputSpec(exec, exec.getArtifactRefs());
        }

        exec = execRepo.save(exec);

        runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        if ("failed".equals(status)) {
            voidApprovalOfFailedGate(exec);
        }
        if ("invalidated".equals(status)) {
            voidApprovalsOfReplacedGate(exec);
        }
        eventPublisher.publishNodeStatusChanged(runId, nodeExecId, status);
        return exec;
    }

    /** Left live, a failed gate's approval blocks approving the retried gate: one live approval per gate. */
    private void voidApprovalOfFailedGate(NodeExecution failed) {
        try {
            gateRecheck.voidForFailedGate(failed.getWorkflowRunId(), failed.getTemplateNodeId(), failed.getId());
        } catch (RuntimeException e) {
            log.error("Could not void the approval of failed node execution {}: {}", failed.getId(), e.getMessage(), e);
        }
    }

    /** Left live, a replaced gate's claimed approval would block approving its replacement. */
    private void voidApprovalsOfReplacedGate(NodeExecution replaced) {
        try {
            gateRecheck.voidForReplacedGate(
                    replaced.getWorkflowRunId(), replaced.getTemplateNodeId(), replaced.getId());
        } catch (RuntimeException e) {
            log.error(
                    "Could not void the approvals of replaced node execution {}: {}",
                    replaced.getId(),
                    e.getMessage(),
                    e);
        }
    }

    private void requireNotReplaced(NodeExecution exec) {
        if (exec.getStatus() == NodeExecutionStatus.invalidated) {
            throw new ConflictException(
                    "Node execution " + exec.getId() + " was replaced by newer work; its decision is not recorded");
        }
    }

    private void enforceOutputSpec(NodeExecution exec, String artifactRefs) {
        // Platform contract: an `escalate` decision must be accompanied by escalation.md, so the
        // Supervisor's reviewer is never asked to act on an unexplained escalation. Enforced
        // unconditionally — unlike the legacy static required-file check below, this rule is new
        // and has no pre-existing declarations whose lenient behaviour must be preserved, so it
        // does not consult artifact.enforcement.mode.
        if (DecisionOptionsResolver.ESCALATE_DECISION.equalsIgnoreCase(exec.getDecision())) {
            List<String> names;
            try {
                // Pass the in-hand artifactRefs (already applied to `exec` above, in this same
                // method, ahead of the execRepo.save below) rather than looking the execution back
                // up by id — see ArtifactService.listArtifactNamesInternal's javadoc for why a
                // fresh repository read here would race the callback that is persisting it.
                names = artifactService.listArtifactNamesInternal(artifactRefs);
            } catch (RuntimeException e) {
                // Fail closed, deliberately: this is a security-relevant gate — an unverified
                // escalation must never reach the Supervisor's human reviewer — so a storage
                // outage must not be reported as "escalation.md is missing" (400, the wrong
                // diagnosis) and must not be swallowed into silently admitting the escalation
                // either. Surface it as a distinct status so the two failure modes stay
                // distinguishable to the caller.
                throw new ResponseStatusException(
                        HttpStatus.SERVICE_UNAVAILABLE,
                        "Could not verify escalation.md presence: object storage is unavailable",
                        e);
            }
            if (names.stream().noneMatch("escalation.md"::equals)) {
                throw new ResponseStatusException(
                        HttpStatus.BAD_REQUEST,
                        "Node execution submitted decision 'escalate' without producing escalation.md");
            }
        }

        TemplateNode templateNode =
                templateNodeRepo.findById(exec.getTemplateNodeId()).orElse(null);
        if (templateNode == null) {
            return;
        }
        NodeDefinition nodeDefinition =
                nodeDefinitionRepo.findById(templateNode.getNodeDefinitionId()).orElse(null);
        if (nodeDefinition == null) {
            return;
        }
        String outputSpecJson = nodeDefinition.getOutputSpec();
        if (outputSpecJson == null || outputSpecJson.isBlank()) {
            return;
        }
        try {
            JsonNode outputSpec = objectMapper.readTree(outputSpecJson);
            JsonNode filesNode = outputSpec.path("files");
            if (!filesNode.isArray() || filesNode.isEmpty()) {
                return;
            }
            boolean hasRequiredFiles = false;
            for (JsonNode fileNode : filesNode) {
                if (fileNode.path("required").asBoolean(false)) {
                    hasRequiredFiles = true;
                    break;
                }
            }
            if (!hasRequiredFiles) {
                return;
            }
            boolean missingArtifacts;
            try {
                missingArtifacts = artifactRefs == null
                        || objectMapper.readTree(artifactRefs).isEmpty();
            } catch (Exception parseEx) {
                missingArtifacts = false; // malformed JSON—don't penalise
            }
            if (missingArtifacts) {
                if ("enforce".equals(artifactEnforcementMode)) {
                    throw new ResponseStatusException(
                            HttpStatus.BAD_REQUEST,
                            "Node execution completed without required output artifacts for node definition: "
                                    + nodeDefinition.getName());
                } else {
                    log.warn(
                            "Node execution {} completed without required output artifacts for node definition: {}",
                            exec.getId(),
                            nodeDefinition.getName());
                }
            }
        } catch (ResponseStatusException e) {
            throw e;
        } catch (Exception e) {
            log.warn("Failed to enforce output spec for node execution {}: {}", exec.getId(), e.getMessage());
        }
    }

    public RunStatusResponse getRunStatus(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        return new RunStatusResponse(run.getStatus().name());
    }

    @Transactional
    public void updateRunStatus(UUID runId, InternalUpdateRunStatusRequest req) {
        // Locked so the terminal check serializes with a user's cancel: an unlocked read would
        // see the run still live and overwrite the cancel once it commits.
        WorkflowRun run = runRepo.findByIdForUpdate(runId)
                .orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        WorkflowRunStatus requested = WorkflowRunStatus.valueOf(req.status());
        if (WorkflowRunStatusGroups.TERMINAL.contains(run.getStatus())) {
            log.info(
                    "Ignored a late status write for finished run {}: it is {}, the write asked for {}",
                    runId,
                    run.getStatus(),
                    requested);
            // A repeat end still voids live approvals: one that committed after the run first ended
            // is voided by no other path.
            if (WorkflowRunStatusGroups.TERMINAL.contains(requested)) {
                gateRecheck.voidLiveForRun(runId, GateRecheckService.RUN_ENDED);
            }
            return;
        }
        run.setStatus(requested);

        Instant now = Instant.now();
        String status = req.status();
        if ("running".equals(status) && run.getStartedAt() == null) run.setStartedAt(now);
        if (WorkflowRunStatusGroups.TERMINAL.contains(requested)) {
            run.setCompletedAt(now);
        }

        runRepo.save(run);
        if (WorkflowRunStatusGroups.TERMINAL.contains(requested)) {
            gateRecheck.voidLiveForRun(runId, GateRecheckService.RUN_ENDED);
        }
        taskSettlement.closeIfSettledBy(run);
        runService.announceEndedStoryRun(run);
        eventPublisher.publishRunStatusChanged(runId, status);

        if ("completed".equals(status)) {
            usageSink.record(UsageSink.RUN_COMPLETED, "workflow_run", runId, null);
        } else if ("failed".equals(status)) {
            usageSink.record(UsageSink.RUN_FAILED, "workflow_run", runId, null);
        }
    }

    // Not @Transactional: publishNodeLogsUpdated sends at once, so each write must commit before
    // it, or a page refetching on the event can miss the line until the next one arrives.
    public void writeExecutionLog(UUID runId, UUID nodeExecId, InternalWriteLogRequest req) {
        LogLevel level = LogLevel.valueOf(req.level().toLowerCase());
        if (req.id() != null) {
            // A retry of the orchestrator's log step fixes the same id: its insert is dropped and
            // nothing is announced a second time.
            if (logRepo.insertIfAbsent(req.id(), nodeExecId, level.name(), req.message()) > 0) {
                eventPublisher.publishNodeLogsUpdated(runId, nodeExecId);
            }
            return;
        }
        ExecutionLog log = new ExecutionLog();
        log.setNodeExecutionId(nodeExecId);
        log.setLevel(level);
        log.setMessage(req.message());
        logRepo.save(log);
        eventPublisher.publishNodeLogsUpdated(runId, nodeExecId);
    }

    /**
     * Decision is NOT set here — it's set by submitDecision (conditional nodes)
     * or auto-set to "no_decision" by updateNodeExecutionStatus (unconditional nodes).
     */
    public void writeReviewHistory(UUID runId, InternalWriteReviewHistoryRequest req) {
        NodeExecution exec = execRepo.findById(req.nodeExecutionId())
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + req.nodeExecutionId()));

        // Checked before any setter, the same rule the status write applies.
        runStorageScope.requireContainedRefs(exec.getWorkflowRunId(), req.artifactRefs());

        exec.setLoopGroup(req.loopGroup());
        exec.setReviewerType(ReviewerType.valueOf(req.reviewerType().toLowerCase()));
        if (req.artifactRefs() != null && !req.artifactRefs().isBlank()) {
            exec.setArtifactRefs(req.artifactRefs());
        }

        execRepo.save(exec);
    }

    public List<ReviewHistoryResponse> getReviewHistory(UUID runId, String loopGroup) {
        return runService.getReviewHistoryInternal(runId, loopGroup);
    }

    public JsonNode getGraphSnapshot(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        try {
            String snapshot = snapshotBuilder.buildSnapshotForRun(run);
            return objectMapper.readTree(snapshot);
        } catch (Exception e) {
            throw new RuntimeException("Failed to build graph snapshot", e);
        }
    }

    /**
     * Builds a projected graph snapshot containing only workflow-execution fields.
     * Infrastructure fields (image, secrets, namespace, docker config) are resolved
     * by the API server during workload creation, not exposed to the orchestrator.
     */
    public GraphRuntimeSnapshotResponse getGraphRuntimeSnapshot(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        try {
            String snapshotJson = snapshotBuilder.buildSnapshotForRun(run);
            JsonNode snapshot = objectMapper.readTree(snapshotJson);

            List<GraphRuntimeSnapshotResponse.RuntimeNode> nodes = new ArrayList<>();
            for (JsonNode n : snapshot.path("nodes")) {
                Map<String, Object> configOverrides = Map.of();
                if (n.has("config_overrides") && !n.get("config_overrides").isNull()) {
                    configOverrides = objectMapper.convertValue(
                            n.get("config_overrides"), new com.fasterxml.jackson.core.type.TypeReference<>() {});
                }
                nodes.add(new GraphRuntimeSnapshotResponse.RuntimeNode(
                        UUID.fromString(n.get("template_node_id").asText()),
                        n.path("label").asText(null),
                        n.path("executor_type").asText(null),
                        n.path("prompt_template").asText(null),
                        n.path("model").asText(null),
                        n.path("timeout_seconds").asInt(0),
                        configOverrides,
                        n.path("is_entrypoint").asBoolean(false),
                        n.has("output_spec") && !n.get("output_spec").isNull()
                                ? n.get("output_spec").toString()
                                : null));
            }

            List<GraphRuntimeSnapshotResponse.RuntimeEdge> edges = new ArrayList<>();
            for (JsonNode e : snapshot.path("edges")) {
                JsonNode kind = e.path("kind");
                edges.add(new GraphRuntimeSnapshotResponse.RuntimeEdge(
                        UUID.fromString(e.get("template_edge_id").asText()),
                        UUID.fromString(e.get("source_node_id").asText()),
                        UUID.fromString(e.get("target_node_id").asText()),
                        e.path("condition").asText(null),
                        kind.isNull() || kind.isMissingNode() ? null : EdgeKind.valueOf(kind.asText())));
            }

            Map<String, Object> inputs = Map.of();
            if (snapshot.has("inputs") && !snapshot.get("inputs").isNull()) {
                inputs = objectMapper.convertValue(
                        snapshot.get("inputs"), new com.fasterxml.jackson.core.type.TypeReference<>() {});
            }

            List<GraphRuntimeSnapshotResponse.RuntimeRepo> repos = new ArrayList<>();
            if (snapshot.has("repos") && snapshot.get("repos").isArray()) {
                for (JsonNode r : snapshot.get("repos")) {
                    List<String> dependsOn = new ArrayList<>();
                    r.path("depends_on").forEach(n -> dependsOn.add(n.asText()));
                    repos.add(new GraphRuntimeSnapshotResponse.RuntimeRepo(
                            r.path("id").asText(),
                            r.path("url").asText(),
                            r.path("name").asText(),
                            r.path("test_command").asText(null),
                            r.path("agent_image").asText(null),
                            dependsOn));
                }
            }

            GraphRuntimeSnapshotResponse.TaskContext taskContext = buildTaskContext(run);

            return new GraphRuntimeSnapshotResponse(
                    nodes,
                    edges,
                    inputs,
                    repos,
                    taskContext,
                    snapshot.path("test_affected_only").asBoolean(false));
        } catch (Exception e) {
            throw new RuntimeException("Failed to build graph runtime snapshot", e);
        }
    }

    /**
     * Resolves the triggering Task's identity directly off {@code run.getTaskId()} and the
     * {@code task.story_id -> story.epic_id} FK chain, for broadcast into every
     * node execution's {@code config.json}. Reads repositories directly rather than
     * {@code TaskService}/{@code EpicService} because this internal path has no request-scoped
     * tenant context for {@code checkOrgAccess} to consult, mirroring {@code RunService
     * .buildTaskSummary}'s identical choice. Absent when the run wasn't started from a Task;
     * Story/Epic are independently nullable if either no longer resolves.
     */
    private @Nullable GraphRuntimeSnapshotResponse.TaskContext buildTaskContext(WorkflowRun run) {
        if (run.getTaskId() == null) {
            return null;
        }
        return taskRepo.findById(run.getTaskId())
                .map(task -> {
                    Story story = storyRepo.findById(task.getStoryId()).orElse(null);
                    Epic epic =
                            story != null ? epicRepo.findById(story.getEpicId()).orElse(null) : null;
                    return new GraphRuntimeSnapshotResponse.TaskContext(
                            task.getId(),
                            task.getTitle(),
                            story != null ? story.getId() : null,
                            story != null ? story.getTitle() : null,
                            epic != null ? epic.getId() : null,
                            epic != null ? epic.getTitle() : null,
                            resolveOpenBlockers(task.getId(), epic != null ? epic.getId() : null));
                })
                .orElse(null);
    }

    /**
     * The Task's actionable, root-cause open blocker(s) — not-yet-{@code done} items reachable by
     * walking the full blocking chain (not just the direct blocker) that are themselves unblocked,
     * i.e. worth acting on next (multi-step blocking chain feature). Delegates to
     * {@link TransitiveReadinessResolver#rootCauseBlockersOf}, the same shared resolver {@link
     * DefaultRoadmapGraphService} uses, so the two call sites can no longer independently drift on
     * what "blocked" means. The transitive walk is bounded to the Task's own Epic's Story/Task set
     * when {@code epicId} is known (mirrors {@link DefaultRoadmapGraphService#assemble}'s
     * candidate-set bounding) — a direct blocker outside that Epic is still reported
     * (single-hop, as before), but its own upstream chain is not walked past. {@code epicId} is
     * null only when the Task's Story/Epic no longer resolves (see {@link
     * #buildTaskContext}), in which case the walk covers just the Task's own direct edges.
     *
     * <p>Rows whose blocking item no longer resolves are silently skipped: {@code
     * work_item_dependency} has no DB-level foreign key on {@code blocking_item_id} (see {@code
     * V5__work_item_dependency.sql}), so a referenced Story/Task can be gone without the edge
     * itself being cleaned up (a race between fetching the edge and resolving it, or direct DB
     * manipulation) — the app-level delete paths clean up referencing edges defensively, but
     * nothing at the schema level guarantees it.
     */
    private List<OpenBlockerRef> resolveOpenBlockers(UUID taskId, @Nullable UUID epicId) {
        Set<UUID> candidateIds = new HashSet<>();
        candidateIds.add(taskId);
        if (epicId != null) {
            List<Story> epicStories = storyRepo.findByEpicIdOrderByCreatedAtDesc(epicId);
            List<UUID> epicStoryIds = epicStories.stream().map(Story::getId).toList();
            candidateIds.addAll(epicStoryIds);
            taskRepo.findByStoryIdIn(epicStoryIds).forEach(t -> candidateIds.add(t.getId()));
        }

        List<WorkItemDependency> rows =
                dependencyRepo.findByBlockingItemIdInOrBlockedItemIdIn(candidateIds, candidateIds);

        Map<UUID, String> titleById = new HashMap<>();
        Map<UUID, String> statusById = new HashMap<>();
        Map<UUID, BlockableItemType> typeById = new HashMap<>();
        for (WorkItemDependency row : rows) {
            resolveBlockerTitleAndStatus(
                    row.getBlockingItemType(), row.getBlockingItemId(), titleById, statusById, typeById);
        }

        List<UUID> rootCauseIds = TransitiveReadinessResolver.rootCauseBlockersOf(taskId, rows, statusById::get);

        List<OpenBlockerRef> openBlockers = new ArrayList<>();
        for (UUID blockerId : rootCauseIds) {
            String title = titleById.get(blockerId);
            if (title == null) {
                continue; // referenced item no longer resolves (see javadoc above)
            }
            openBlockers.add(
                    new OpenBlockerRef(typeById.get(blockerId).name(), blockerId, title, statusById.get(blockerId)));
        }
        return openBlockers;
    }

    /** Resolves and caches a blocking item's title/status/type by id, once per {@code id}. */
    private void resolveBlockerTitleAndStatus(
            BlockableItemType type,
            UUID id,
            Map<UUID, String> titleById,
            Map<UUID, String> statusById,
            Map<UUID, BlockableItemType> typeById) {
        if (titleById.containsKey(id)) {
            return;
        }
        if (type == BlockableItemType.story) {
            Story blockingStory = storyRepo.findById(id).orElse(null);
            if (blockingStory == null) {
                return;
            }
            titleById.put(id, blockingStory.getTitle());
            // Stage-aware, like every other reader of "is this blocker cleared?": a Story a human
            // moved to `rolled_out` is cleared even if its Tasks say otherwise.
            statusById.put(
                    id,
                    RollupCalculator.effectiveStatus(
                            blockingStory.getStage(), taskRepo.findByStoryIdOrderByCreatedAtDesc(id)));
            typeById.put(id, BlockableItemType.story);
        } else {
            Task blockingTask = taskRepo.findById(id).orElse(null);
            if (blockingTask == null) {
                return;
            }
            titleById.put(id, blockingTask.getTitle());
            statusById.put(id, blockingTask.getStatus().name());
            typeById.put(id, BlockableItemType.task);
        }
    }

    public JobSecretHashResponse getJobSecretHash(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        return new JobSecretHashResponse(exec.getJobSecretHash());
    }

    public void updateExternalRunId(UUID runId, InternalUpdateExternalRunIdRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        run.setExternalRunId(req.externalRunId());
        runRepo.save(run);
    }

    public NodeExecutionResponse getNodeExecution(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        NodeExecutionUtil.requireInRun(exec, runId);
        return toNodeExecResponse(exec);
    }

    public List<NodeExecutionResponse> getNodeExecutionsByRun(UUID runId) {
        return execRepo.findByWorkflowRunId(runId).stream()
                .map(this::toNodeExecResponse)
                .toList();
    }

    public List<PredecessorArtifactsResponse> getCompletedPredecessors(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        WorkflowRun run = runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Run not found: " + runId));

        List<NodeExecution> allExecs = execRepo.findByWorkflowRunId(runId);
        UUID targetNodeId = exec.getTemplateNodeId();

        try {
            var snapshot = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
            var edges = snapshot.get("edges");

            Set<UUID> predecessorNodeIds = new HashSet<>();
            Queue<UUID> queue = new LinkedList<>();
            queue.add(targetNodeId);
            while (!queue.isEmpty()) {
                UUID current = queue.poll();
                if (edges != null) {
                    for (var edge : edges) {
                        if (DecisionOptionsResolver.isSupervisorEdge(edge)) {
                            continue;
                        }
                        UUID tgtId = UUID.fromString(edge.get("target_node_id").asText());
                        if (tgtId.equals(current)) {
                            UUID srcId =
                                    UUID.fromString(edge.get("source_node_id").asText());
                            if (predecessorNodeIds.add(srcId)) {
                                queue.add(srcId);
                            }
                        }
                    }
                }
            }

            Map<UUID, String> nodeLabels = new HashMap<>();
            var nodesArr = snapshot.get("nodes");
            if (nodesArr != null) {
                for (var n : nodesArr) {
                    nodeLabels.put(
                            UUID.fromString(n.get("template_node_id").asText()),
                            n.get("label").asText());
                }
            }

            return predecessorNodeIds.stream()
                    .map(predNodeId -> allExecs.stream()
                            .filter(e -> e.getTemplateNodeId().equals(predNodeId)
                                    && "completed".equals(e.getStatus().name().toLowerCase()))
                            .max(Comparator.comparingInt(NodeExecution::getIteration))
                            .map(e -> new PredecessorArtifactsResponse(
                                    e.getTemplateNodeId(),
                                    nodeLabels.getOrDefault(predNodeId, ""),
                                    e.getArtifactRefs(),
                                    e.getResult()))
                            .orElse(null))
                    .filter(Objects::nonNull)
                    .toList();
        } catch (Exception e) {
            return List.of();
        }
    }

    public String submitDecision(UUID runId, UUID nodeExecId, String decision) {
        return submitDecision(runId, nodeExecId, decision, null);
    }

    /**
     * Stores the node's decision. {@code storyCommitCheck} is the driver's report that a Story run's
     * commit check passed for this execution; a commit-check node's {@code passed} needs it.
     */
    public String submitDecision(UUID runId, UUID nodeExecId, String decision, @Nullable String storyCommitCheck) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));

        requireNotReplaced(exec);
        DecisionsWithSnapshot dws = buildValidDecisionsWithSnapshot(runId, exec);
        List<String> validConditions = dws.validConditions();

        if (validConditions.isEmpty()) {
            throw new BadRequestException("This node has no conditional edges");
        }

        boolean matches = validConditions.stream().anyMatch(c -> c.equalsIgnoreCase(decision));
        if (!matches) {
            throw new BadRequestException("Invalid decision: '" + decision + "'. Valid options: " + validConditions);
        }

        // Store the canonical form matching the edge condition
        String canonical = validConditions.stream()
                .filter(c -> c.equalsIgnoreCase(decision))
                .findFirst()
                .orElse(decision);

        refuseIfTaskCheckFails(runId, exec, dws.snapshot(), canonical);
        refuseUncheckedPass(runId, exec, dws.snapshot(), canonical, storyCommitCheck);
        exec.setDecision(canonical);
        execRepo.save(exec);

        return canonical;
    }

    /**
     * Retracts a decision the agent already submitted, returning the decision that was withdrawn
     * (or {@code null} if none was outstanding).
     *
     * <p>Exists because a decision is written the moment {@code report-result} is called, but the
     * node keeps running afterwards: the entrypoint's verification phases can resume the session,
     * and a resumed agent can resolve the very blocker it escalated over. Without a way to take
     * the decision back, that agent finishes on the happy path carrying an {@code escalate} it no
     * longer means, and {@link #enforceOutputSpec} rejects the completion for a missing
     * escalation.md it was never going to write.
     *
     * <p>The withdrawal is <em>recorded</em>, not erased. An escalation is a request for a human;
     * an agent silently taking one back would remove the only evidence it ever wanted one. The
     * audit entry goes to the node's execution log at {@code warn}, which the run view already
     * renders, so a reviewer can still see that the agent asked and then stood down.
     */
    public String withdrawDecision(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        if (!runId.equals(exec.getWorkflowRunId())) {
            throw new NotFoundException("Node execution not found in run " + runId + ": " + nodeExecId);
        }

        requireNotReplaced(exec);
        String previous = exec.getDecision();
        if (previous == null) {
            return null;
        }

        exec.setDecision(null);
        execRepo.save(exec);

        ExecutionLog log = new ExecutionLog();
        log.setNodeExecutionId(nodeExecId);
        log.setLevel(LogLevel.warn);
        log.setMessage("Decision '" + previous + "' withdrawn by the agent");
        logRepo.save(log);
        eventPublisher.publishNodeLogsUpdated(runId, nodeExecId);

        return previous;
    }

    public List<String> getValidDecisions(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        return buildValidDecisionsWithSnapshot(runId, exec).validConditions();
    }

    private record DecisionsWithSnapshot(
            List<String> validConditions, com.fasterxml.jackson.databind.JsonNode snapshot) {}

    private DecisionsWithSnapshot buildValidDecisionsWithSnapshot(UUID runId, NodeExecution exec) {
        try {
            WorkflowRun run =
                    runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Run not found: " + runId));
            var snapshot = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
            List<String> validConditions = decisionOptionsResolver.resolve(snapshot, exec.getTemplateNodeId());
            return new DecisionsWithSnapshot(validConditions, snapshot);
        } catch (Exception e) {
            throw new RuntimeException("Failed to build graph snapshot", e);
        }
    }

    /**
     * The stored decision. With {@code enforce}, a stored decision the run's Task set no longer
     * allows is refused: a blocker can appear between the write and the orchestrator's read, and
     * only the orchestrator's read may fail the node on it.
     */
    public String getDecision(UUID runId, UUID nodeExecId, boolean enforce) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        String decision = exec.getDecision();
        if (enforce && decision != null) {
            refuseIfTaskCheckFails(
                    runId, exec, buildValidDecisionsWithSnapshot(runId, exec).snapshot(), decision);
        }
        return decision;
    }

    /**
     * A driver or Worker older than the commit check reports {@code passed} without running it, so
     * the pass is refused unless the check reported one. Logged on the node too: an older driver
     * does not print the refusal.
     */
    private void refuseUncheckedPass(
            UUID runId, NodeExecution exec, JsonNode snapshot, String decision, @Nullable String storyCommitCheck) {
        JsonNode config =
                decisionOptionsResolver.findNodeConfigOverrides(snapshot.get("nodes"), exec.getTemplateNodeId());
        if (!StoryRunConfig.checksCommits(config) || !"passed".equals(decision) || "passed".equals(storyCommitCheck)) {
            return;
        }
        String refusal = "Cannot finish with 'passed': the story commit check reported no pass for this execution,"
                + " so the agent image or the Worker that ran it predates the check. Upgrade the agent image and the"
                + " Worker, then retry this node.";
        ExecutionLog log = new ExecutionLog();
        log.setNodeExecutionId(exec.getId());
        log.setLevel(LogLevel.error);
        log.setMessage(refusal);
        logRepo.save(log);
        eventPublisher.publishNodeLogsUpdated(runId, exec.getId());
        throw new ConflictException(refusal);
    }

    private void refuseIfTaskCheckFails(UUID runId, NodeExecution exec, JsonNode snapshot, String decision) {
        JsonNode config =
                decisionOptionsResolver.findNodeConfigOverrides(snapshot.get("nodes"), exec.getTemplateNodeId());
        if (StoryRunConfig.checksTasks(config)) {
            storyRunTasks.refusalOf(runId, decision).ifPresent(refusal -> {
                throw new ConflictException(refusal);
            });
        }
    }

    /**
     * Creates an Epic on behalf of an agent pod. The Epic's target is resolved from the run's
     * {@code software_project_id} input; agents do not pick a target directly.
     *
     * <p>These internal endpoints exist because agent pods authenticate with JOB_SECRET (scoped
     * per-execution) and use /internal/ routes, whereas the public /api/v1/ endpoints use
     * different auth. Removing these would break deployed agent images that depend on the
     * create-proposal and list-proposals CLI scripts.
     */
    @Transactional
    public EpicResponse createEpic(UUID runId, InternalCreateEpicRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        EpicRequest epicRequest =
                new EpicRequest(req.title(), req.description(), req.motivation(), softwareProjectId, req.priority());
        EpicResponse epic = epicService.create(epicRequest, runId);
        if (req.milestoneId() != null) {
            // Reuses updateInternal's already-internal-safe (assertSameOrg + direct project-match,
            // no checkOrgAccess) milestone-assignment branch rather than EpicService#assignMilestone,
            // which reads a request-scoped tenant context that does not exist on this JOB_SECRET
            // path — see updateInternal's own javadoc.
            epic = epicService.updateInternal(
                    epic.id(),
                    softwareProjectId,
                    runId,
                    new InternalUpdateEpicRequest(null, null, null, req.milestoneId()));
        }
        return epic;
    }

    /**
     * Updates an Epic on behalf of an agent pod. The Epic's ownership is validated against the
     * run's resolved {@code software_project_id} and {@code organization_id} before delegating to
     * {@link EpicService#updateInternal}.
     */
    @Transactional
    public EpicResponse updateEpic(UUID runId, UUID epicId, InternalUpdateEpicRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        return epicService.updateInternal(epicId, softwareProjectId, runId, req);
    }

    /**
     * Lists Epics targeting the run's resolved software project.
     */
    @Transactional(readOnly = true)
    public List<EpicResponse> listEpics(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        return epicService.listInternal(softwareProjectId, runId);
    }

    /**
     * Creates a Story under an Epic on behalf of an agent pod.
     *
     * <p>The Epic's ownership is validated against the run's resolved {@code software_project_id}
     * (see {@link #createEpic}) before delegating to {@link StoryService#create(UUID, StoryRequest,
     * UUID, UUID)} — an org-only check isn't enough, since an org can span multiple
     * SoftwareProjects and the URL's {@code epicId} could otherwise belong to one outside this run.
     */
    @Transactional
    public StoryResponse createStory(UUID runId, UUID epicId, InternalCreateStoryRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        return storyService.create(
                epicId, new StoryRequest(req.title(), req.description(), req.priority()), runId, softwareProjectId);
    }

    /**
     * Creates a Task under a Story on behalf of an agent pod. See {@link #createStory}.
     *
     * <p>{@code epicId} comes from the URL's nested {@code .../{epicId}/stories/{storyId}/tasks}
     * segment purely to mirror {@link #createStory}'s shape; the Task itself is parented on
     * {@code storyId} alone. Validated against the Story's actual parent so a caller
     * can't create a Task under a {@code storyId} that doesn't belong to the {@code epicId} the
     * URL claims — a mismatch here almost certainly means the caller has a stale/wrong Epic id.
     * Also validated against the run's resolved {@code software_project_id}, same rationale as
     * {@link #createStory}.
     *
     * <p>The Story lookup goes through {@link StoryRepository} directly rather than
     * {@link StoryService#get}, because {@code get} calls {@link AuthorizationService#checkOrgAccess},
     * which reads the request-scoped tenant context. This method is reached only via the
     * {@code /internal/**} JOB_SECRET agent path (see {@link #createEpic}), which never has a
     * tenant context bound — the same reason every other internal-facing lookup in this class uses
     * {@code assertSameOrg}/repository access instead of the request-scoped {@code checkOrgAccess}.
     */
    @Transactional
    public TaskResponse createTask(UUID runId, UUID epicId, UUID storyId, InternalCreateTaskRequest req) {
        return createTask(runId, epicId, storyId, req, false);
    }

    /**
     * {@link #createTask(UUID, UUID, UUID, InternalCreateTaskRequest)}, with the new Task joining
     * the calling Story run's set as {@code planned} when {@code joinRunSet}, in the same
     * transaction.
     */
    @Transactional
    public TaskResponse createTask(
            UUID runId, UUID epicId, UUID storyId, InternalCreateTaskRequest req, boolean joinRunSet) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        Story story =
                storyRepo.findById(storyId).orElseThrow(() -> new NotFoundException("Story not found: " + storyId));
        if (!story.getEpicId().equals(epicId)) {
            throw new NotFoundException("Story " + storyId + " does not belong to epic " + epicId);
        }
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        TaskResponse created = taskService.create(
                storyId, new TaskRequest(req.title(), req.description(), req.priority()), runId, softwareProjectId);
        if (!joinRunSet) {
            return created;
        }
        storyRunTasks.join(runId, created.id());
        eventPublisher.publishStoryTasksChanged(runId);
        return created.withStoryRun(
                storyRunTasks.liveRowsOf(List.of(created.id())).get(created.id()));
    }

    /**
     * Reads an Epic's full Roadmap Graph View on behalf of an agent pod.
     * See {@link #createEpic} for why these internal endpoints exist; scoped the same way as
     * {@link #createStory}/{@link #createTask} via the run's resolved software project.
     */
    @Transactional(readOnly = true)
    public RoadmapGraphSnapshot getGraph(UUID runId, UUID nodeExecId, UUID epicId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));

        NodeExecutionUtil.requireInRun(exec, runId);

        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        return roadmapGraphService.getGraph(epicId, runId, softwareProjectId);
    }

    /**
     * Reads the Roadmap Graph View for the Epic that owns the calling run's own triggering Task
     * (or a story run's Story) — lets an agent fetch its dependency context
     * with no Epic ID at all, resolving it through {@link #resolveTriggeringEpicId} at request time rather
     * than relying on a client-side default computed once at pod start. {@code nodeExecId} is the
     * authenticated identifier on this route — {@code InternalAuthFilter} matches the caller's
     * JOB_SECRET against it — and is verified against {@code runId} before any resolution
     * proceeds; that resolution is then driven entirely by {@code runId}'s own links.
     * Mirrors {@link
     * #buildTaskContext} for the same FK chain, but throws {@link NotFoundException} on any
     * unresolved link (a 404 is the correct signal for this endpoint) instead of returning a
     * nullable summary DTO for narration — do not merge the two methods. Delegates to the same
     * {@link #getGraph(UUID, UUID, UUID)} authorization-checked path once {@code epicId} is
     * resolved, so this method adds no new org-aware code of its own.
     */
    @Transactional(readOnly = true)
    public RoadmapGraphSnapshot getGraphForTriggeringTask(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));

        NodeExecutionUtil.requireInRun(exec, runId);

        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID epicId = resolveTriggeringEpicId(runId)
                .orElseThrow(() -> new NotFoundException("Run " + runId + " was not started from a Task or Story"));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        return roadmapGraphService.getGraph(epicId, runId, softwareProjectId);
    }

    /**
     * Resolves the Epic that owns the run's triggering Task ({@code run.task_id -> Task.story_id
     * -> Story.epic_id}) or, for a run of a Story, its Story ({@code run.story_id -> Story.epic_id}).
     * Empty when the run was started from neither. Shared by {@link #getGraphForTriggeringTask} and
     * {@code RoadmapProposalValidator}'s scope rules, so both agree on which Epic a roadmap
     * extension may anchor into.
     */
    @Transactional(readOnly = true)
    public Optional<UUID> resolveTriggeringEpicId(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        Story story;
        if (run.getTaskId() != null) {
            Task task = taskRepo.findById(run.getTaskId())
                    .orElseThrow(() -> new NotFoundException("Task not found: " + run.getTaskId()));
            story = storyRepo
                    .findById(task.getStoryId())
                    .orElseThrow(() -> new NotFoundException("Story not found for task " + task.getId()));
        } else if (run.getStoryId() != null) {
            story = storyRepo
                    .findById(run.getStoryId())
                    .orElseThrow(() -> new NotFoundException("Story not found: " + run.getStoryId()));
        } else {
            return Optional.empty();
        }
        Epic epic = epicRepo.findById(story.getEpicId())
                .orElseThrow(() -> new NotFoundException("Epic not found for story " + story.getId()));
        return Optional.of(epic.getId());
    }

    @Transactional(readOnly = true)
    public UUID resolveSoftwareProjectId(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        return resolveSoftwareProjectIdFromRun(run);
    }

    /**
     * Resolves a software project's {@code GitRepo}s ({@code SoftwareProject#resolveRepos()}) —
     * exactly one for a plain {@code GitRepo} project, possibly several for a {@code RepoGroup}.
     * Used by {@link RoadmapProposalValidator} to check a new Task's {@code repoId} without giving
     * it its own {@code SoftwareProjectRepository} dependency.
     */
    @Transactional(readOnly = true)
    public List<GitRepo> resolveRepos(UUID softwareProjectId) {
        SoftwareProject project = softwareProjectRepo
                .findById(softwareProjectId)
                .orElseThrow(() -> new NotFoundException("Software project not found: " + softwareProjectId));
        // A RepoGroup's members hold lazy GitRepo proxies, and callers read their URL after this
        // transaction has closed — unproxied here, or every multi-repo caller hits
        // LazyInitializationException.
        return project.resolveRepos().stream()
                .map(repo -> (GitRepo) Hibernate.unproxy(repo))
                .toList();
    }

    /**
     * Creates a "blocking" dependency edge between two items already resolved to real database ids
     * on behalf of an agent pod — the imperative-agent counterpart to {@code
     * RoadmapCandidateMaterializer}'s direct {@code WorkItemDependencyService.create} call for
     * candidate-key edges. Unlike the materializer's batch (where both endpoints are guaranteed to
     * be items just created in this same run's project), an imperative agent supplies arbitrary
     * ids, so both endpoints are asserted to belong to the run's own resolved software project
     * before delegating — otherwise a valid JOB_SECRET for one run could wire up a dependency edge
     * between two items in a completely different project.
     */
    @Transactional
    public DependencyEdgeResponse createDependency(UUID runId, InternalCreateDependencyRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);

        BlockableItemType blockingType = parseBlockableItemType(req.blockingItemType());
        BlockableItemType blockedType = parseBlockableItemType(req.blockedItemType());
        assertItemInProject(blockingType, req.blockingItemId(), softwareProjectId);
        assertItemInProject(blockedType, req.blockedItemId(), softwareProjectId);

        // createForRun, not create: this path has no request-scoped TenantContext (JOB_SECRET, not
        // a JWT), so it must not route through create()'s checkOrgAccess — see createForRun's
        // Javadoc for why that throws 403 under a Keycloak-enabled deployment.
        return workItemDependencyService.createForRun(
                new CreateDependencyRequest(
                        req.blockingItemType(), req.blockingItemId(), req.blockedItemType(), req.blockedItemId()),
                runId);
    }

    /**
     * Creates (or reuses an existing same-named) Milestone under the run's resolved software
     * project on behalf of an agent pod — delegates to {@link
     * MilestoneService#findOrCreateInternal}, the {@code JOB_SECRET}-path counterpart of {@link
     * MilestoneService#findOrCreate} ({@code RoadmapCandidateMaterializer}'s method), so both write
     * surfaces share one Milestone dedup rule while each uses the org guard its own auth context
     * actually supports — see {@code findOrCreateInternal}'s Javadoc for why calling {@code
     * findOrCreate} here would 403 under a Keycloak-enabled deployment. No cross-item ownership
     * check is needed beyond that guard (unlike {@link #createDependency}): a Milestone is scoped
     * directly under {@code softwareProjectId}, never referencing an existing item by id.
     *
     * <p>Deliberately NOT {@code @Transactional}: {@code findOrCreateInternal}'s find-then-save is
     * not atomic (only the unique-name index backstops it), so two node executions racing the same
     * Milestone name need the retry below to run through the Spring proxy as a genuinely fresh
     * transaction — same reasoning as {@code DefaultRoadmapCandidateMaterializer}'s equivalent
     * retry. Wrapping this method would join that transaction (propagation REQUIRED) and mark it
     * rollback-only on the first attempt's exception, defeating the retry.
     */
    public MilestoneResponse createMilestone(UUID runId, InternalCreateMilestoneRequest req) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID softwareProjectId = resolveSoftwareProjectIdFromRun(run);
        try {
            return milestoneService.findOrCreateInternal(
                    softwareProjectId, req.name(), req.description(), req.targetDate(), runId);
        } catch (DataIntegrityViolationException raceLoss) {
            return milestoneService.findOrCreateInternal(
                    softwareProjectId, req.name(), req.description(), req.targetDate(), runId);
        }
    }

    private BlockableItemType parseBlockableItemType(String raw) {
        try {
            return BlockableItemType.valueOf(raw);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new BadRequestException("Invalid item type: " + raw + " (must be 'epic', 'story' or 'task')");
        }
    }

    /**
     * Asserts that the given item resolves to {@code softwareProjectId}, throwing {@link
     * NotFoundException} if it doesn't exist at all or {@link ForbiddenException} if it belongs to
     * a different project — shared by both endpoints of {@link #createDependency}. A Story has no
     * {@code software_project_id} column of its own (see {@code Story}), so its project is read off
     * its parent Epic, one hop up.
     */
    private void assertItemInProject(BlockableItemType type, UUID itemId, UUID softwareProjectId) {
        UUID itemProjectId =
                switch (type) {
                    case epic ->
                        epicRepo.findById(itemId)
                                .map(Epic::getSoftwareProjectId)
                                .orElseThrow(() -> new NotFoundException("Epic not found: " + itemId));
                    case story -> {
                        Story story = storyRepo
                                .findById(itemId)
                                .orElseThrow(() -> new NotFoundException("Story not found: " + itemId));
                        yield epicRepo.findById(story.getEpicId())
                                .map(Epic::getSoftwareProjectId)
                                .orElseThrow(() -> new NotFoundException("Epic not found for story " + itemId));
                    }
                    case task ->
                        taskRepo.findById(itemId)
                                .map(Task::getSoftwareProjectId)
                                .orElseThrow(() -> new NotFoundException("Task not found: " + itemId));
                };
        if (!itemProjectId.equals(softwareProjectId)) {
            throw new ForbiddenException(type.name() + " " + itemId + " does not belong to the run's software project");
        }
    }

    @Transactional(readOnly = true)
    UUID resolveSoftwareProjectIdFromRun(WorkflowRun run) {
        JsonNode inputs;
        try {
            inputs = objectMapper.readTree(run.getInputs());
        } catch (JsonProcessingException e) {
            throw new NotFoundException(
                    "Could not parse run inputs JSON for run: " + run.getId() + " (" + e.getOriginalMessage() + ")");
        }

        JsonNode schema = null;
        GraphTemplate template =
                graphTemplateRepo.findById(run.getGraphTemplateId()).orElse(null);
        if (template != null && template.getInputSchema() != null) {
            try {
                JsonNode parsed = objectMapper.readTree(template.getInputSchema());
                if (parsed.isArray()) schema = parsed;
            } catch (JsonProcessingException ignore) {
                // malformed schema — treat as no schema
            }
        }

        // 1. Direct software_project_id field.
        UUID resolved = tryResolveDirect(inputs, "software_project_id");
        if (resolved != null) return resolved;

        // 2. Schema-driven discovery over software_project_id-typed fields (handles renamed inputs).
        if (schema != null) {
            resolved = tryResolveBySchemaType(schema, inputs, "software_project_id");
            if (resolved != null) return resolved;
        }

        // 3. Legacy git_repo_id field. git_repo.id IS software_project.id post-V45.
        resolved = tryResolveDirect(inputs, "git_repo_id");
        if (resolved != null) return resolved;

        // 4. Schema-driven git_repo-typed fields (legacy templates with renamed inputs).
        if (schema != null) {
            resolved = tryResolveBySchemaType(schema, inputs, "git_repo");
            if (resolved != null) return resolved;
        }

        throw new NotFoundException("Could not resolve software_project_id from run inputs for run: " + run.getId());
    }

    private UUID tryResolveDirect(JsonNode inputs, String fieldName) {
        JsonNode node = inputs.get(fieldName);
        if (node == null || node.isNull() || node.asText().isBlank()) return null;
        try {
            UUID candidate = UUID.fromString(node.asText());
            return softwareProjectRepo.existsById(candidate) ? candidate : null;
        } catch (IllegalArgumentException ignore) {
            return null;
        }
    }

    private UUID tryResolveBySchemaType(JsonNode schema, JsonNode inputs, String typeName) {
        for (JsonNode field : schema) {
            if (typeName.equals(field.path("type").asText(""))) {
                String name = field.path("name").asText("");
                JsonNode val = inputs.get(name);
                if (val == null || val.isNull() || val.asText().isBlank()) continue;
                try {
                    UUID candidate = UUID.fromString(val.asText());
                    if (softwareProjectRepo.existsById(candidate)) return candidate;
                } catch (IllegalArgumentException ignore) {
                    // not a UUID — keep scanning
                }
            }
        }
        return null;
    }

    private boolean hasConditionalEdges(UUID runId, UUID templateNodeId) {
        try {
            WorkflowRun run =
                    runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Run not found: " + runId));
            var snapshot = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
            var edges = snapshot.get("edges");
            if (edges == null) return false;
            for (var edge : edges) {
                if (edge.get("source_node_id").asText().equals(templateNodeId.toString())
                        && edge.has("condition")
                        && !edge.get("condition").isNull()
                        // Taken only by escalating or routing, so not a decision the node must make.
                        && !DecisionOptionsResolver.isSupervisorEdge(edge)) {
                    return true;
                }
            }
            return false;
        } catch (Exception e) {
            return false; // fail open — don't block completion
        }
    }

    /**
     * Builds the internal/agent-facing (`/internal/**`) view of a node execution. Always leaves
     * {@code requiredArtifacts}/{@code candidateBreakdown}/{@code escalation}/{@code
     * storyTaskDeletions} null — those are human-gate UI concerns (Approvals dashboard, Run Detail
     * page); an agent reads its own inputs from the workspace, not this DTO.
     */
    private NodeExecutionResponse toNodeExecResponse(NodeExecution e) {
        UUID[] edges = e.getTraversedEdgeIds();
        List<UUID> edgeList = edges == null ? null : Arrays.asList(edges);
        return new NodeExecutionResponse(
                e.getId(),
                e.getTemplateNodeId(),
                e.getStatus().name(),
                e.getResult(),
                e.getDecision(),
                e.getPodName(),
                e.getIteration(),
                e.getStartedAt(),
                e.getCompletedAt(),
                e.getErrorMessage(),
                e.getGraphVersion(),
                e.getArtifactRefs(),
                e.getLabel(),
                e.getLoopGroup(),
                e.getReviewerType() != null ? e.getReviewerType().name() : null,
                edgeList,
                null,
                null,
                null,
                null,
                null);
    }

    private static final Set<String> EDGE_STATES = Set.of("arrived", "wont_come", "not_yet");

    @Transactional
    public void updateEdgeStates(UUID runId, InternalEdgeStatesRequest req) {
        List<EdgeStateEntry> edges = req.edges() == null ? List.of() : req.edges();
        for (EdgeStateEntry e : edges) {
            if (e == null || e.templateEdgeId() == null || e.state() == null || !EDGE_STATES.contains(e.state())) {
                throw new BadRequestException("Edge state must be one of arrived, wont_come, not_yet");
            }
        }
        String states;
        try {
            states = objectMapper.writeValueAsString(edges);
        } catch (JsonProcessingException e) {
            throw new BadRequestException("Edge states could not be serialized");
        }
        if (runRepo.setEdgeStates(runId, states) == 0) {
            throw new NotFoundException("Workflow run not found: " + runId);
        }
        eventPublisher.publishEdgeStatesChanged(runId);
    }

    public void setTraversedEdges(UUID runId, UUID nodeExecId, InternalSetTraversedEdgesRequest req) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        if (!exec.getWorkflowRunId().equals(runId)) {
            throw new NotFoundException("Node execution not found: " + nodeExecId);
        }
        List<UUID> ids = req.edgeIds() == null ? List.of() : req.edgeIds();
        exec.setTraversedEdgeIds(ids.toArray(new UUID[0]));
        execRepo.save(exec);
        // Validates the run exists.
        runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        eventPublisher.publishNodeStatusChanged(
                runId, nodeExecId, exec.getStatus().name());
    }
}
