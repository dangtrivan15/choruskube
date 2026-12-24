package com.choruskube.core.service;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.credential.CredentialPreflightChecker;
import com.choruskube.core.dto.*;
import com.choruskube.core.event.MappableCreated;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.exception.ServiceUnavailableException;
import com.choruskube.core.exception.UnknownAgentRuntimeException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.*;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.PullRequestMergeMethod;
import com.choruskube.core.model.enums.RoadmapMaterializeMode;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.observability.UsageSink;
import com.choruskube.core.repository.*;
import com.choruskube.core.runtime.AgentRuntime;
import com.choruskube.core.runtime.AgentRuntimeCatalog;
import com.choruskube.core.runtime.RuntimeCapabilityPreflight;
import com.choruskube.core.scope.ScopeProvider;
import com.choruskube.core.specification.LikePatterns;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.temporal.client.WorkflowNotFoundException;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import jakarta.annotation.Nullable;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.Optional;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

@Service
public class RunService {

    private static final Logger logger = LoggerFactory.getLogger(RunService.class);

    static final int RUN_NAME_MAX_LENGTH = 30;
    static final String ASYNC_FINALIZE = "async";
    static final String RUN_NAME_TRUNCATION_MARKER = "…";

    private static final String ATTACHMENT_REFS_NOT_AN_OBJECT =
            "attachmentRefs must be a JSON object of file names to object keys";
    private static final String ATTACHMENT_REFS_NOT_CONTAINED =
            "attachmentRefs must name objects inside this run's storage";
    private static final String ATTACHMENT_REFS_NOT_PLAIN = "attachmentRefs must name each file by a plain file name";
    static final String DELETIONS_NEED_PLAN_APPROVAL =
            "Only the approval of a Story run's plan lists Tasks to delete or waits to confirm";

    private static final String REJECTION_NEEDS_FEEDBACK =
            "A rejection needs feedback: say what the next pass should change";

    // A gate's workflow refuses its update once past the accept-by time, which is what lets a reply
    // after it say nothing was recorded. A workflow task that started before accept-by may still accept
    // the update up to one workflow-task timeout later (Temporal's default, which no run here changes).
    static final Duration UPDATE_ACCEPT_WAIT = Duration.ofSeconds(10);
    static final Duration UPDATE_WORKFLOW_TASK_TIMEOUT = Duration.ofSeconds(10);
    static final Duration UPDATE_CLOCK_MARGIN = Duration.ofSeconds(2);
    static final Duration UPDATE_ACCEPT_GRACE = UPDATE_WORKFLOW_TASK_TIMEOUT.plus(UPDATE_CLOCK_MARGIN);
    // Every reply must leave before the proxy's 60 s request timeout, or a recorded decision reads as failed.
    static final Duration UPDATE_REPLY_BUDGET = Duration.ofSeconds(45);
    static final Duration UPDATE_RESEND_INTERVAL = Duration.ofMillis(250);
    // Temporal rejects a larger update payload outright, and it is kept in the run's history.
    static final int UPDATE_MAX_BYTES = 256 * 1024;

    static final String UPDATE_NOT_ACCEPTED =
            "The run's workflow did not take the decision in time, so nothing was recorded. Decide again.";
    static final String UPDATE_TOO_LARGE =
            "The decision is too large to record: shorten the feedback or the edited roadmap and decide again";
    static final String UPDATE_CLAIM_REFUSED =
            "The decision could not be recorded and the gate is still open. Review it and decide again.";
    static final String UPDATE_CLAIM_FAILED =
            "The decision was taken but could not be recorded, so the gate's step failed. Retry the step.";
    static final String UPDATE_WORKFLOW_GONE = "Cannot decide: the run's workflow has already ended";

    private final WorkflowRunRepository runRepo;
    private final NodeExecutionRepository execRepo;
    private final TemplateEdgeRepository edgeRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final GraphTemplateRepository graphTemplateRepo;
    private final TemplateNodeRepository templateNodeRepo;
    private final GraphValidationService validationService;
    private final ExecutionLogRepository executionLogRepo;
    private final ObjectMapper objectMapper;
    private final RunEventPublisher eventPublisher;
    private final GitRepoRepository gitRepoRepo;
    private final AuthorizationService authService;
    private final Optional<QuotaChecker> quotaService;
    private final RunPlacementService placements;
    private final WorkflowClientRegistry workflowClients;
    private final UsageSink usageSink;
    private final AuditSink auditSink;
    private final StoragePrefixResolver storagePrefixResolver;
    private final RunStorageScope runStorageScope;
    private final RunPullRequestService runPullRequestService;
    private final SoftwareProjectRepository softwareProjectRepo;
    private final RepoGroupMemberRepository repoGroupMemberRepo;
    private final CredentialPreflightChecker credentialPreflightChecker;
    private final UploadService uploadService;
    private final TaskRepository taskRepo;
    private final StoryRepository storyRepo;
    private final EpicRepository epicRepo;
    private final ArtifactResolutionService artifactResolutionService;
    private final ApplicationEventPublisher applicationEventPublisher;
    private final ScopeProvider scopeProvider;
    private final DecisionOptionsResolver decisionOptionsResolver;
    private final RoadmapCandidateMaterializer roadmapCandidateMaterializer;
    private final RoadmapCandidatesArtifactResolver roadmapCandidatesArtifactResolver;
    private final NodeExecutionClaimService nodeExecutionClaimService;
    private final EscalationContextResolver escalationContextResolver;
    private final RoadmapProposalValidator roadmapProposalValidator;
    private final TaskSettlementService taskSettlement;
    private final GateRecheckService gateRecheck;
    private final GateFinalizeService gateFinalize;
    private final AgentRuntimeCatalog runtimeCatalog;
    private final RuntimeCapabilityPreflight runtimeCapabilityPreflight;
    private final StoryRunTaskService storyRunTasks;
    private final GateDecisionClaimService decisionClaims;
    private final GateDecisionUpdateSender decisionUpdates;
    private Duration updateAcceptWait = UPDATE_ACCEPT_WAIT;
    private Duration updateAcceptGrace = UPDATE_ACCEPT_GRACE;

    @Value("${temporal.task-queue}")
    private String taskQueue;

    public RunService(
            WorkflowRunRepository runRepo,
            NodeExecutionRepository execRepo,
            TemplateEdgeRepository edgeRepo,
            GraphSnapshotBuilder snapshotBuilder,
            GraphTemplateRepository graphTemplateRepo,
            TemplateNodeRepository templateNodeRepo,
            GraphValidationService validationService,
            ExecutionLogRepository executionLogRepo,
            ObjectMapper objectMapper,
            RunEventPublisher eventPublisher,
            GitRepoRepository gitRepoRepo,
            AuthorizationService authService,
            Optional<QuotaChecker> quotaService,
            RunPlacementService placements,
            WorkflowClientRegistry workflowClients,
            UsageSink usageSink,
            AuditSink auditSink,
            StoragePrefixResolver storagePrefixResolver,
            RunStorageScope runStorageScope,
            RunPullRequestService runPullRequestService,
            SoftwareProjectRepository softwareProjectRepo,
            RepoGroupMemberRepository repoGroupMemberRepo,
            CredentialPreflightChecker credentialPreflightChecker,
            UploadService uploadService,
            TaskRepository taskRepo,
            StoryRepository storyRepo,
            EpicRepository epicRepo,
            ArtifactResolutionService artifactResolutionService,
            ApplicationEventPublisher applicationEventPublisher,
            ScopeProvider scopeProvider,
            DecisionOptionsResolver decisionOptionsResolver,
            @Lazy RoadmapCandidateMaterializer roadmapCandidateMaterializer,
            RoadmapCandidatesArtifactResolver roadmapCandidatesArtifactResolver,
            NodeExecutionClaimService nodeExecutionClaimService,
            EscalationContextResolver escalationContextResolver,
            @Lazy RoadmapProposalValidator roadmapProposalValidator,
            TaskSettlementService taskSettlement,
            GateRecheckService gateRecheck,
            @Lazy GateFinalizeService gateFinalize,
            AgentRuntimeCatalog runtimeCatalog,
            RuntimeCapabilityPreflight runtimeCapabilityPreflight,
            StoryRunTaskService storyRunTasks,
            GateDecisionClaimService decisionClaims,
            GateDecisionUpdateSender decisionUpdates) {
        this.runRepo = runRepo;
        this.execRepo = execRepo;
        this.edgeRepo = edgeRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.graphTemplateRepo = graphTemplateRepo;
        this.templateNodeRepo = templateNodeRepo;
        this.validationService = validationService;
        this.executionLogRepo = executionLogRepo;
        this.objectMapper = objectMapper;
        this.eventPublisher = eventPublisher;
        this.gitRepoRepo = gitRepoRepo;
        this.authService = authService;
        this.quotaService = quotaService;
        this.placements = placements;
        this.workflowClients = workflowClients;
        this.usageSink = usageSink;
        this.auditSink = auditSink;
        this.storagePrefixResolver = storagePrefixResolver;
        this.runStorageScope = runStorageScope;
        this.runPullRequestService = runPullRequestService;
        this.softwareProjectRepo = softwareProjectRepo;
        this.repoGroupMemberRepo = repoGroupMemberRepo;
        this.credentialPreflightChecker = credentialPreflightChecker;
        this.uploadService = uploadService;
        this.taskRepo = taskRepo;
        this.storyRepo = storyRepo;
        this.epicRepo = epicRepo;
        this.artifactResolutionService = artifactResolutionService;
        this.applicationEventPublisher = applicationEventPublisher;
        this.scopeProvider = scopeProvider;
        this.decisionOptionsResolver = decisionOptionsResolver;
        this.roadmapCandidateMaterializer = roadmapCandidateMaterializer;
        this.roadmapCandidatesArtifactResolver = roadmapCandidatesArtifactResolver;
        this.nodeExecutionClaimService = nodeExecutionClaimService;
        this.escalationContextResolver = escalationContextResolver;
        this.roadmapProposalValidator = roadmapProposalValidator;
        this.taskSettlement = taskSettlement;
        this.gateRecheck = gateRecheck;
        this.gateFinalize = gateFinalize;
        this.runtimeCatalog = runtimeCatalog;
        this.runtimeCapabilityPreflight = runtimeCapabilityPreflight;
        this.storyRunTasks = storyRunTasks;
        this.decisionClaims = decisionClaims;
        this.decisionUpdates = decisionUpdates;
    }

    @Transactional
    public RunResponse startRun(CreateRunRequest request) {
        return startRun(request, QuotaChecker::checkRunQuota);
    }

    /**
     * {@link #startRun} without the concurrent-run cap; every other run-start limit still applies.
     * Only for a system start that unblocks runs already holding concurrent-run slots — see
     * {@link QuotaChecker#checkRunQuotaExceptConcurrency()}. A start a human asks for never uses it.
     */
    @Transactional
    public RunResponse startRunExemptFromConcurrentQuota(CreateRunRequest request) {
        return startRun(request, QuotaChecker::checkRunQuotaExceptConcurrency);
    }

    private RunResponse startRun(CreateRunRequest request, Consumer<QuotaChecker> runQuotaCheck) {
        GraphTemplate template = graphTemplateRepo
                .findById(request.graphTemplateId())
                .orElseThrow(() -> new NotFoundException("Template not found"));
        // Template is exposed in run detail response and will be executed; verify read access.
        authService.checkTemplateReadAccess(template.isSystem(), template.getId());

        List<TemplateNode> templateNodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        List<TemplateEdge> edges = edgeRepo.findByGraphTemplateId(template.getId());
        ValidationResponse validation = validationService.validate(templateNodes, edges);
        if (!validation.valid()) {
            throw new ValidationException(validation.errors());
        }

        Map<String, Object> mergedInputs = mergeInputs(template, request.inputs());

        validateInputs(template.getInputSchema(), mergedInputs);

        // Admitted before the run row exists or any object-store call is made, so a forged ref
        // leaves nothing to roll back. uploadService.copyStagingToRun below is handed exactly
        // this map and never re-reads request.inputAttachmentRefs() itself.
        Map<String, String> admittedInputRefs = uploadService.admitStagingRefs(request.inputAttachmentRefs());

        // Always overwritten: a client-supplied runtime must never reach the snapshot. Refused here,
        // before the run row exists, so a bad runtime leaves nothing to roll back.
        SoftwareProject project = snapshotBuilder.projectFor(template.getId(), mergedInputs);
        AgentRuntime runtime = resolveRuntime(project);
        mergedInputs.put("runtime", runtime.name());
        mergedInputs.put("model_vendor", runtime.modelVendor());
        runtimeCapabilityPreflight.check(template.getId(), runtime);

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(request.graphTemplateId());
        run.setName(trimName(request.name()));
        try {
            run.setInputs(objectMapper.writeValueAsString(mergedInputs));
        } catch (Exception e) {
            throw new RuntimeException("Failed to serialize inputs", e);
        }

        // input_artifact_refs is intentionally left at the entity default ("{}") here.
        // Staged attachments live under {orgSlug}/staging/{stagingId}/, which is outside
        // the agent's per-execution presign scope. We move the admitted refs into the run-scoped
        // prefix below — once we have a runId — and persist the rewritten refs as part
        // of the second save (alongside externalRunId) so the column never holds a
        // staging path the agent would later be forbidden from reading.

        quotaService.ifPresent(runQuotaCheck); // throws QuotaExceededException (429)

        run = runRepo.save(run);

        // Publish ownership immediately after the first save so the ownership row exists before
        // any downstream seam resolves the run's org (checkPreflight, storagePrefixForRun).
        // startRun is @Transactional and the listener runs in the same tx (REQUIRED/MANDATORY),
        // so TenantContext is available on this thread and the row is visible within the tx.
        // A failed check below rolls back everything — no orphan run row or ownership row is left.
        applicationEventPublisher.publishEvent(MappableCreated.of("workflow_run", run.getId()));

        // Placed before the preflight so a seam deciding by where the run executes (e.g. a Fleet
        // pin) can read that answer; a refusal below rolls the placement back with the run.
        RunPlacement placement = placements.placeFor(run.getId());

        credentialPreflightChecker.checkPreflight(run.getId()); // throws InvalidCredentialException (400)

        if (!admittedInputRefs.isEmpty()) {
            String orgSlug = storagePrefixResolver.storagePrefixForRun(run.getId());
            try {
                run.setInputArtifactRefs(uploadService.copyStagingToRun(orgSlug, run.getId(), admittedInputRefs));
            } catch (Exception e) {
                throw new RuntimeException("Failed to move staged attachments into run scope: " + e.getMessage(), e);
            }
        }

        String workflowId = "choruskube-run-" + run.getId();
        run.setExternalRunId(workflowId);
        // Saved with the workflow id, not derived later: the pair is the workflow's address, and
        // deleting an organization cascades away the rows a later lookup would read.
        run.setTemporalNamespace(placement.namespace());
        run = runRepo.save(run);

        WorkflowOptions options = WorkflowOptions.newBuilder()
                .setWorkflowId(workflowId)
                .setTaskQueue(taskQueue)
                .build();

        final WorkflowRun committedRun = run;
        final Map<String, Object> finalWorkflowParams = buildWorkflowParams(run, placement);
        final WorkflowStub finalWorkflow =
                workflowClients.clientFor(placement.namespace()).newUntypedWorkflowStub("DAGExecutorWorkflow", options);

        Runnable sideEffects = () -> {
            finalWorkflow.start(finalWorkflowParams);
            eventPublisher.publishRunStatusChanged(committedRun.getId(), "pending");
            usageSink.record(UsageSink.RUN_STARTED, "workflow_run", committedRun.getId(), null);
        };

        TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
            @Override
            public void afterCommit() {
                sideEffects.run();
            }
        });

        return toResponse(committedRun, Collections.emptyList(), null);
    }

    public RunResponse getRun(UUID id) {
        WorkflowRun run =
                runRepo.findById(id).orElseThrow(() -> new NotFoundException("Workflow run not found: " + id));
        authService.checkOrgAccess("workflow_run", id);
        List<NodeExecution> execs = execRepo.findByWorkflowRunId(id);
        RunTaskSummary taskSummary = buildTaskSummary(run);
        return toResponse(run, execs, taskSummary);
    }

    public Page<RunSummary> listRuns(String status, String name, Pageable pageable) {
        Specification<WorkflowRun> spec = scopeProvider.scope(WorkflowRun.class);
        if (status != null && !status.isBlank()) {
            WorkflowRunStatus parsed = WorkflowRunStatus.valueOf(status);
            spec = spec.and((root, query, cb) -> cb.equal(root.get("status"), parsed));
        }
        if (name != null && !name.isBlank()) {
            String pattern = LikePatterns.containsIgnoreCase(name);
            spec = spec.and((root, query, cb) -> cb.like(cb.lower(root.get("name")), pattern));
        }
        Page<WorkflowRun> page = runRepo.findAll(spec, pageable);

        Set<UUID> templateIds =
                page.stream().map(WorkflowRun::getGraphTemplateId).collect(Collectors.toSet());
        Map<UUID, String> templateNames = graphTemplateRepo.findAllById(templateIds).stream()
                .collect(Collectors.toMap(GraphTemplate::getId, GraphTemplate::getName));

        Set<UUID> taskIds = page.stream()
                .map(WorkflowRun::getTaskId)
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        Map<UUID, Task> taskById = taskIds.isEmpty()
                ? Map.of()
                : taskRepo.findAllById(taskIds).stream().collect(Collectors.toMap(Task::getId, t -> t));

        Map<UUID, UUID> projectIdByRunId = new HashMap<>();
        for (WorkflowRun run : page.getContent()) {
            Task task = run.getTaskId() != null ? taskById.get(run.getTaskId()) : null;
            UUID projectId =
                    (task != null) ? task.getSoftwareProjectId() : extractSoftwareProjectIdFromInputs(run.getInputs());
            if (projectId != null) projectIdByRunId.put(run.getId(), projectId);
        }

        // Batch-fetch the software-project entities (soft-deleted ones are excluded by @SQLRestriction)
        Map<UUID, SoftwareProject> projectById = softwareProjectRepo.findAllById(projectIdByRunId.values()).stream()
                .collect(Collectors.toMap(SoftwareProject::getId, p -> p));

        Map<UUID, SoftwareProjectRef> softwareProjectByRunId = new HashMap<>();
        projectIdByRunId.forEach((runId, projId) -> {
            SoftwareProject sp = projectById.get(projId);
            if (sp != null) {
                softwareProjectByRunId.put(runId, toSoftwareProjectRef(sp));
            }
        });

        return page.map(run -> {
            String templateName = templateNames.getOrDefault(run.getGraphTemplateId(), "Unknown");
            return new RunSummary(
                    run.getId(),
                    run.getGraphTemplateId(),
                    templateName,
                    run.getName(),
                    run.getStatus().name(),
                    run.getStartedAt(),
                    run.getCompletedAt(),
                    run.getCreatedAt(),
                    run.getAutopilotId(),
                    softwareProjectByRunId.get(run.getId()),
                    run.getStorySpecVersion());
        });
    }

    public void renameRun(UUID id, String name) {
        WorkflowRun run = findRunOrThrow(id);
        authService.checkOrgAccess("workflow_run", id);
        run.setName(trimName(name));
        runRepo.save(run);
    }

    static @Nullable String trimName(@Nullable String name) {
        if (name == null) {
            return null;
        }
        if (name.length() <= RUN_NAME_MAX_LENGTH) {
            return name;
        }
        // Reserve one char of the budget for the truncation marker so the stored
        // name is still bounded at RUN_NAME_MAX_LENGTH and the user sees a visual
        // hint that the original was longer.
        return name.substring(0, RUN_NAME_MAX_LENGTH - RUN_NAME_TRUNCATION_MARKER.length())
                + RUN_NAME_TRUNCATION_MARKER;
    }

    public void pauseRun(UUID id) {
        WorkflowRun run = findRunOrThrow(id);
        authService.checkOrgAccess("workflow_run", id);
        rejectIfTerminal(run, "pause");
        signalWorkflowOrThrow(run, "pause");
        auditSink.record(AuditSink.RUN_PAUSED, "workflow_run", id, null);
    }

    public void resumeRun(UUID id) {
        WorkflowRun run = findRunOrThrow(id);
        authService.checkOrgAccess("workflow_run", id);
        rejectIfTerminal(run, "resume");
        signalWorkflowOrThrow(run, "resume");
        auditSink.record(AuditSink.RUN_RESUMED, "workflow_run", id, null);
    }

    @Transactional
    public void cancelRun(UUID id) {
        // Locked so rejectIfTerminal sees a finish the workflow committed first: an unlocked read
        // would let this cancel overwrite a completed or failed run.
        WorkflowRun run =
                runRepo.findByIdForUpdate(id).orElseThrow(() -> new NotFoundException("Workflow run not found: " + id));
        authService.checkOrgAccess("workflow_run", id);
        rejectIfTerminal(run, "cancel");
        signalWorkflow(run, "cancel");
        run.setStatus(WorkflowRunStatus.cancelled);
        // The only end time a cancel gets: the workflow's own "cancelled" write that follows lands
        // on a finished run and is ignored.
        run.setCompletedAt(Instant.now());
        runRepo.save(run);
        gateRecheck.voidLiveForRun(id, GateRecheckService.RUN_ENDED);
        taskSettlement.closeIfSettledBy(run);
        announceEndedStoryRun(run);
        auditSink.record(AuditSink.RUN_CANCELLED, "workflow_run", id, null);

        // Mark any non-terminal node executions as skipped so they don't
        // linger on the approvals page. This is necessary because the
        // Temporal workflow may have already completed or been cancelled
        // externally, in which case the orchestrator's cleanup never runs.
        Set<NodeExecutionStatus> activeStatuses = Set.of(
                NodeExecutionStatus.pending,
                NodeExecutionStatus.running,
                NodeExecutionStatus.awaiting_human,
                NodeExecutionStatus.finalizing);
        for (NodeExecution exec : execRepo.findByWorkflowRunId(id)) {
            if (activeStatuses.contains(exec.getStatus())) {
                exec.setStatus(NodeExecutionStatus.skipped);
                execRepo.save(exec);
                eventPublisher.publishNodeStatusChanged(id, exec.getId(), "skipped");
            }
        }
    }

    /**
     * A Story's pages read its open run and its newest story run's status, and a run that fails, is
     * cancelled or ends blocked changes them with no Story write to announce it. A completed one is
     * announced when its version is recorded, or now when it has no approved plan to record.
     */
    void announceEndedStoryRun(WorkflowRun run) {
        if (run.getStoryId() == null || !announcedOnEnd(run)) {
            return;
        }
        storyRepo
                .findById(run.getStoryId())
                .ifPresent(story -> eventPublisher.publishRoadmapItemChanged(
                        "story", story.getId(), story.getStage().name()));
    }

    private boolean announcedOnEnd(WorkflowRun run) {
        return switch (run.getStatus()) {
            case failed, cancelled, blocked -> true;
            case completed -> execRepo.findApprovedPlanPasses(run.getId()).isEmpty();
            default -> false;
        };
    }

    public void retryNode(UUID runId, UUID nodeExecId) {
        WorkflowRun run = findRunOrThrow(runId);
        authService.checkOrgAccess("workflow_run", runId);

        if (run.getStatus() != WorkflowRunStatus.awaiting_retry) {
            throw new ValidationException(
                    List.of("Cannot retry node: run status is " + run.getStatus() + ", expected awaiting_retry"));
        }

        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));

        NodeExecutionUtil.requireInRun(exec, runId);

        if (exec.getStatus() != NodeExecutionStatus.failed) {
            throw new ValidationException(
                    List.of("Cannot retry node: node status is " + exec.getStatus() + ", expected failed"));
        }

        WorkflowStub stub =
                workflowClients.clientFor(run.getTemporalNamespace()).newUntypedWorkflowStub(run.getExternalRunId());
        Map<String, String> payload =
                Map.of("templateNodeId", exec.getTemplateNodeId().toString());
        stub.signal("retry-node", payload);
    }

    /**
     * Send a signal to the Temporal workflow. Returns true if the signal was sent,
     * false if the workflow has already completed (NOT_FOUND).
     * Other Temporal errors (connectivity, etc.) propagate as-is.
     */
    private boolean signalWorkflow(WorkflowRun run, String signalName) {
        try {
            WorkflowStub stub = workflowClients
                    .clientFor(run.getTemporalNamespace())
                    .newUntypedWorkflowStub(run.getExternalRunId());
            stub.signal(signalName);
            return true;
        } catch (WorkflowNotFoundException e) {
            logger.warn("Temporal workflow already completed for run {}", run.getId());
            return false;
        }
    }

    private void signalWorkflowOrThrow(WorkflowRun run, String signalName) {
        if (!signalWorkflow(run, signalName)) {
            throw new ValidationException(
                    List.of("Cannot " + signalName + " run: workflow has already completed in Temporal"));
        }
    }

    private void rejectIfTerminal(WorkflowRun run, String action) {
        if (WorkflowRunStatusGroups.TERMINAL.contains(run.getStatus())) {
            throw new ValidationException(List.of("Cannot " + action + " a run that is already " + run.getStatus()));
        }
    }

    public SignalResponse signalHumanDecision(UUID runId, UUID nodeExecId, SignalRequest request) {
        WorkflowRun run = findRunOrThrow(runId);
        authService.checkOrgAccess("workflow_run", runId);
        return decideGate(run, findGateInRun(runId, nodeExecId), request);
    }

    private NodeExecution findGateInRun(UUID runId, UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        NodeExecutionUtil.requireInRun(exec, runId);
        return exec;
    }

    private SignalResponse decideGate(WorkflowRun run, NodeExecution exec, SignalRequest request) {
        UUID runId = run.getId();
        UUID nodeExecId = exec.getId();
        // The workflow admits a marked gate's decisions only by update; one signalled there instead
        // would never be acted on, and the gate's claim would strand it.
        if (exec.getDecisionIntake() != null) {
            return decideByUpdate(run, exec, request);
        }
        PreparedDecision prepared = prepareDecision(
                run,
                exec,
                request.decision(),
                request.feedback(),
                request.attachmentRefs(),
                request.editedCandidates());

        if (prepared.finalizing()) {
            StoryRunTaskService.ListedDeletions storyTaskDeletions =
                    listedDeletions(runId, exec, prepared, request.confirmedWaits());
            return gateFinalize.requestApproval(
                    run,
                    exec,
                    request,
                    prepared.snapshot(),
                    prepared.recheck(),
                    prepared.approvedCandidates(),
                    storyTaskDeletions);
        }

        // Of two concurrent submissions (double-click, two open tabs, a client retry), only the one
        // that wins the claim's atomic UPDATE ... WHERE status = awaiting_human may signal the
        // workflow; the other is refused rather than told a decision the workflow never acts on was
        // applied. Each click is its own claim, so a second one is refused, not answered.
        GateDecisionClaimService.Claim claim = decisionClaims.claim(new GateDecisionClaimService.Command(
                runId,
                exec,
                UUID.randomUUID().toString(),
                prepared.decision(),
                withReviewerFeedback(exec.getResult(), request.feedback()),
                request.attachmentRefs(),
                null));

        // A failed signal releases the claim, or the gate is stranded with no decision applied.
        try {
            signalGate(run, nodeExecId, claim.decision(), claim.result(), claim.attachmentRefs(), null);
        } catch (RuntimeException e) {
            nodeExecutionClaimService.compareAndSetStatus(
                    nodeExecId, NodeExecutionStatus.running, NodeExecutionStatus.awaiting_human);
            throw e;
        }
        afterSignal(runId, nodeExecId);
        return SignalResponse.signaled();
    }

    /** What a Story run's plan approval deletes as the reviewer sees it; null for any other approval. */
    private StoryRunTaskService.ListedDeletions listedDeletions(
            UUID runId, NodeExecution exec, PreparedDecision prepared, List<UUID> confirmedWaits) {
        if (!prepared.finalizing() || !StoryRunConfig.seedsTaskSet(prepared.nodeConfig())) {
            return null;
        }
        StoryRunTaskService.PlanReview review = storyRunTasks.reviewAt(runId, exec.getTemplateNodeId());
        if (!review.violations().isEmpty()) {
            throw new ValidationException(review.violations());
        }
        Set<UUID> confirmed = confirmedWaits == null ? Set.of() : new HashSet<>(confirmedWaits);
        return new StoryRunTaskService.ListedDeletions(
                review.deletions().stream().map(StoryTaskDeletion::taskId).toList(),
                review.deletions().stream()
                        .flatMap(d -> d.waiting().stream())
                        .map(StoryTaskWaiter::dependencyId)
                        .filter(confirmed::contains)
                        .distinct()
                        .toList());
    }

    /**
     * Decides a gate whose workflow takes decisions by Workflow Update: the update is the decision's
     * first durable write, and its claim makes the same writes a signalled decision's claim does.
     * The update id is the gate's id and the click's key, so a resent click is answered with the
     * first one's outcome and decides nothing twice.
     */
    private SignalResponse decideByUpdate(WorkflowRun run, NodeExecution exec, SignalRequest request) {
        UUID runId = run.getId();
        UUID nodeExecId = exec.getId();
        String updateId = nodeExecId + "/" + (request.clickKey() != null ? request.clickKey() : UUID.randomUUID());
        Optional<GateDecisionClaimService.Claim> answered = decisionClaims.recorded(nodeExecId, updateId);
        if (answered.isPresent()) {
            return replyFor(answered.get().outcome());
        }
        try {
            return sendDecisionUpdate(run, exec, request, updateId);
        } catch (ConflictException e) {
            // A resend racing its own first send sees the gate that send's claim moved: it gets
            // that claim's answer, not a conflict.
            Optional<GateDecisionClaimService.Claim> own = decisionClaims.recorded(nodeExecId, updateId);
            if (own.isPresent()) {
                return replyFor(own.get().outcome());
            }
            throw e;
        }
    }

    private SignalResponse sendDecisionUpdate(
            WorkflowRun run, NodeExecution exec, SignalRequest request, String updateId) {
        UUID runId = run.getId();
        UUID nodeExecId = exec.getId();
        PreparedDecision prepared = prepareDecision(
                run,
                exec,
                request.decision(),
                request.feedback(),
                request.attachmentRefs(),
                request.editedCandidates());
        StoryRunTaskService.ListedDeletions listed = listedDeletions(runId, exec, prepared, request.confirmedWaits());
        String conflict = prepared.finalizing()
                ? GateDecisionClaimService.APPROVAL_CONFLICT
                : GateDecisionClaimService.DECISION_CONFLICT;

        Instant start = Instant.now();
        Instant acceptBy = start.plus(updateAcceptWait);
        Instant giveUpAt = acceptBy.plus(updateAcceptGrace);
        GateDecisionUpdateSender.Update update = new GateDecisionUpdateSender.Update(
                nodeExecId.toString(),
                prepared.decision(),
                request.feedback(),
                request.attachmentRefs(),
                prepared.finalizing() && prepared.approvedCandidates() != null
                        ? objectMapper.valueToTree(prepared.approvedCandidates())
                        : null,
                listed != null && !listed.taskIds().isEmpty() ? listed.taskIds() : null,
                listed != null && !listed.confirmedWaits().isEmpty() ? listed.confirmedWaits() : null,
                acceptBy.toString());
        requireWithinUpdateLimit(update);

        while (true) {
            requireAwaitingDecision(nodeExecId, conflict);
            GateDecisionUpdateSender.Outcome outcome =
                    decisionUpdates.send(run, updateId, update, giveUpAt, start.plus(UPDATE_REPLY_BUDGET));
            switch (outcome) {
                case GateDecisionUpdateSender.Completed completed -> {
                    return replyFor(completed.decided().outcome());
                }
                case GateDecisionUpdateSender.Pending pending -> {
                    // Admitted is durable: the workflow retries the claim until it lands.
                    return prepared.finalizing() ? SignalResponse.finalizing() : SignalResponse.signaled();
                }
                case GateDecisionUpdateSender.ClaimRefused refused -> {
                    logger.info("Claim of gate {} decision {} was refused: {}", nodeExecId, updateId, refused.reason());
                    requireAwaitingDecision(nodeExecId, conflict);
                    throw new ConflictException(UPDATE_CLAIM_REFUSED);
                }
                case GateDecisionUpdateSender.Failed failed -> {
                    logger.error("Claim of gate {} decision {} failed: {}", nodeExecId, updateId, failed.reason());
                    throw new ConflictException(UPDATE_CLAIM_FAILED);
                }
                case GateDecisionUpdateSender.WorkflowGone gone -> throw new ConflictException(UPDATE_WORKFLOW_GONE);
                case GateDecisionUpdateSender.Refused refused ->
                    logger.info("Gate {} decision {} not admitted yet: {}", nodeExecId, updateId, refused.reason());
                case GateDecisionUpdateSender.NotAccepted notAccepted ->
                    logger.info("Gate {} decision {} not accepted: {}", nodeExecId, updateId, notAccepted.reason());
            }
            // Refused while the gate still awaits a decision: it is opening, or another click's
            // claim is landing. The same update id is sent again until the accept-by time.
            if (!Instant.now().plus(UPDATE_RESEND_INTERVAL).isBefore(giveUpAt)) {
                Optional<GateDecisionClaimService.Claim> late = decisionClaims.recorded(nodeExecId, updateId);
                if (late.isPresent()) {
                    return replyFor(late.get().outcome());
                }
                requireAwaitingDecision(nodeExecId, conflict);
                throw new ServiceUnavailableException(UPDATE_NOT_ACCEPTED);
            }
            try {
                Thread.sleep(UPDATE_RESEND_INTERVAL.toMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ServiceUnavailableException(UPDATE_NOT_ACCEPTED);
            }
        }
    }

    private static SignalResponse replyFor(String claimOutcome) {
        return GateDecisionClaimService.FINALIZING.equals(claimOutcome)
                ? SignalResponse.finalizing()
                : SignalResponse.signaled();
    }

    private void requireAwaitingDecision(UUID nodeExecId, String conflict) {
        // The claim lands through another request, so the status must come from the row itself.
        NodeExecutionStatus current = execRepo.findStatusById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        if (current != NodeExecutionStatus.awaiting_human) {
            throw new ConflictException(conflict);
        }
    }

    private void requireWithinUpdateLimit(GateDecisionUpdateSender.Update update) {
        try {
            if (objectMapper.writeValueAsBytes(update).length > UPDATE_MAX_BYTES) {
                throw new BadRequestException(UPDATE_TOO_LARGE);
            }
        } catch (JsonProcessingException e) {
            throw new BadRequestException(UPDATE_TOO_LARGE);
        }
    }

    /**
     * The orchestrator's claim of a gate decision: the same checks and the same writes as a
     * reviewer's click, without telling the workflow. A repeat of a claim id answers with what it
     * claimed first, before anything is checked again.
     */
    public GateDecisionClaimService.Claim claimGateDecision(
            UUID runId, UUID nodeExecId, ClaimGateDecisionRequest request) {
        WorkflowRun run = findRunOrThrow(runId);
        NodeExecution exec = findGateInRun(runId, nodeExecId);
        Optional<GateDecisionClaimService.Claim> recorded = decisionClaims.recorded(nodeExecId, request.claimId());
        if (recorded.isPresent()) {
            return recorded.get();
        }
        PreparedDecision prepared = prepareDecision(
                run,
                exec,
                request.decision(),
                request.feedback(),
                request.attachmentRefs(),
                request.approvedCandidates());

        List<UUID> listed = request.listedDeletions() == null ? List.of() : request.listedDeletions();
        List<UUID> waits = request.confirmedWaits() == null ? List.of() : request.confirmedWaits();
        boolean seeds = prepared.finalizing() && StoryRunConfig.seedsTaskSet(prepared.nodeConfig());
        if (!seeds && !(listed.isEmpty() && waits.isEmpty())) {
            throw new BadRequestException(DELETIONS_NEED_PLAN_APPROVAL);
        }

        GateDecisionClaimService.Command command = prepared.finalizing()
                ? new GateDecisionClaimService.Command(
                        runId,
                        exec,
                        request.claimId(),
                        "approved",
                        request.feedback(),
                        request.attachmentRefs(),
                        new GateDecisionClaimService.Finalizing(
                                nodeLabel(prepared.snapshot(), exec.getTemplateNodeId()),
                                prepared.recheck() == null
                                        ? DriftRecheckConfig.StampMode.always
                                        : prepared.recheck().stamp(),
                                prepared.approvedCandidates(),
                                seeds ? new StoryRunTaskService.ListedDeletions(listed, waits) : null))
                : new GateDecisionClaimService.Command(
                        runId,
                        exec,
                        request.claimId(),
                        prepared.decision(),
                        withReviewerFeedback(exec.getResult(), request.feedback()),
                        request.attachmentRefs(),
                        null);
        GateDecisionClaimService.Claim claim = decisionClaims.claim(command);
        // A claim made for an update is the decision's only write here; without this the page
        // learns of it only when the workflow next moves the gate.
        if (GateDecisionClaimService.FINALIZING.equals(claim.outcome())) {
            publishGateEvent(runId, nodeExecId, NodeExecutionStatus.finalizing.name());
        } else {
            publishGateEvent(runId, nodeExecId, SignalResponse.SIGNALED);
        }
        return claim;
    }

    /**
     * A decision checked as far as it can be before the gate is claimed. {@code recheck} and {@code
     * approvedCandidates} apply only to a {@code finalizing} approval; {@code approvedCandidates} is
     * null where the gate writes no roadmap.
     */
    private record PreparedDecision(
            String decision,
            JsonNode snapshot,
            JsonNode nodeConfig,
            boolean finalizing,
            DriftRecheckConfig recheck,
            RoadmapCandidatesDocument approvedCandidates) {}

    private PreparedDecision prepareDecision(
            WorkflowRun run,
            NodeExecution exec,
            String requestedDecision,
            String feedback,
            String attachmentRefs,
            RoadmapCandidatesDocument editedCandidates) {
        UUID runId = run.getId();

        // Every decision's refs are checked first, so a refusal leaves the gate as it was.
        parseAttachmentRefs(runId, attachmentRefs);

        JsonNode snapshot = readSnapshot(run);
        String decision = validateDecisionAgainstEdges(snapshot, exec.getTemplateNodeId(), requestedDecision);
        // The gate's completed write refuses a rejection without a reason; signalled anyway, the
        // workflow gives up on the gate and the run stalls with it unfinished.
        if (DecisionOptionsResolver.REJECTED_DECISION.equals(decision) && (feedback == null || feedback.isBlank())) {
            throw new BadRequestException(REJECTION_NEEDS_FEEDBACK);
        }

        if (!("approved".equalsIgnoreCase(decision) && needsFinalizing(snapshot, exec.getTemplateNodeId()))) {
            return new PreparedDecision(decision, snapshot, null, false, null, null);
        }
        // A gate opened before the workflow always marked gates async has no finalizer to drive
        // the merge, re-check or roadmap write an approval here would need; refusing it is safer
        // than signalling "approved" without ever doing that work.
        if (!ASYNC_FINALIZE.equals(exec.getFinalizeMode())) {
            throw new ConflictException(
                    "This gate was opened by a workflow that cannot finalize an approval. Cancel the run and "
                            + "start a new one.");
        }
        JsonNode nodeConfig =
                decisionOptionsResolver.findNodeConfigOverrides(snapshot.get("nodes"), exec.getTemplateNodeId());
        Optional<RoadmapMaterializeMode> mode = materializeMode(snapshot, exec.getTemplateNodeId());
        RoadmapCandidatesDocument doc = mode.isEmpty()
                ? null
                : editedCandidates != null
                        ? editedCandidates
                        : roadmapCandidatesArtifactResolver.resolve(runId, exec.getTemplateNodeId());
        // Rejected here, the reviewer's edits stay on screen to fix; refused after the claim,
        // the gate reopens with the server's document and the edits are lost.
        if (mode.isPresent()) {
            requireValidRoadmap(runId, mode.get(), doc);
        }
        return new PreparedDecision(
                decision,
                snapshot,
                nodeConfig,
                true,
                DriftRecheckConfig.fromConfigOverrides(nodeConfig).orElse(null),
                doc);
    }

    /** The gate's own result with the reviewer's feedback appended, as the workflow completes it with. */
    private static String withReviewerFeedback(String result, String feedback) {
        if (feedback == null || feedback.isBlank()) {
            return result;
        }
        if (result != null && !result.isBlank()) {
            return result + "\n\n## Reviewer Feedback\n\n" + feedback;
        }
        return feedback;
    }

    private void parseAttachmentRefs(UUID runId, String attachmentRefs) {
        if (attachmentRefs == null || attachmentRefs.isBlank()) {
            return;
        }
        JsonNode refs;
        try {
            refs = objectMapper.readTree(attachmentRefs);
        } catch (JsonProcessingException e) {
            throw new ValidationException(List.of(ATTACHMENT_REFS_NOT_AN_OBJECT));
        }
        if (!(refs instanceof ObjectNode object && allValuesAreText(object))) {
            throw new ValidationException(List.of(ATTACHMENT_REFS_NOT_AN_OBJECT));
        }
        // Checked before the claim, requestApproval or the signal, so a forged attachment never
        // reaches either gate record write. Each name becomes a path below the next agent's inputs
        // folder, so it is held to the same rule a run start applies to its input names.
        for (Map.Entry<String, JsonNode> entry : object.properties()) {
            if (!UploadService.isPlainFileName(entry.getKey())) {
                throw new ValidationException(List.of(ATTACHMENT_REFS_NOT_PLAIN));
            }
            if (!runStorageScope.contains(runId, entry.getValue().asText())) {
                throw new ValidationException(List.of(ATTACHMENT_REFS_NOT_CONTAINED));
            }
        }
    }

    private static boolean allValuesAreText(ObjectNode refs) {
        for (JsonNode value : refs) {
            if (!value.isTextual()) {
                return false;
            }
        }
        return true;
    }

    /**
     * Publishes the signal event after a decision was delivered. A failure is logged and never
     * thrown: reporting an error now would misstate a decision the workflow already received.
     */
    private void afterSignal(UUID runId, UUID nodeExecId) {
        publishGateEvent(runId, nodeExecId, SignalResponse.SIGNALED);
    }

    private void publishGateEvent(UUID runId, UUID nodeExecId, String status) {
        try {
            eventPublisher.publishNodeStatusChanged(runId, nodeExecId, status);
        } catch (RuntimeException e) {
            logger.warn("Could not publish {} of gate {} of run {}: {}", status, nodeExecId, runId, e.getMessage());
        }
    }

    /** {@code approvalId}: the approval the workflow finalizes in steps; null signals a final decision. */
    void signalGate(
            WorkflowRun run, UUID nodeExecId, String decision, String result, String attachmentRefs, UUID approvalId) {
        WorkflowStub stub =
                workflowClients.clientFor(run.getTemporalNamespace()).newUntypedWorkflowStub(run.getExternalRunId());
        HumanDecisionPayload payload = new HumanDecisionPayload(
                nodeExecId.toString(),
                decision,
                result != null ? result : "",
                attachmentRefs != null ? attachmentRefs : "{}",
                approvalId != null ? approvalId.toString() : null);
        stub.signal("human-decision-" + nodeExecId.toString(), payload);
    }

    /**
     * Whether approving this gate leaves work to finish after the click: merging or verifying pull
     * requests, a roadmap write, a re-check, or seeding a Story run's Task set.
     */
    boolean needsFinalizing(JsonNode snapshot, UUID templateNodeId) {
        JsonNode config = decisionOptionsResolver.findNodeConfigOverrides(snapshot.get("nodes"), templateNodeId);
        return config != null
                && (config.has(PullRequestMergeMethod.CONFIG_KEY)
                        || PullRequestVerificationConfig.verifiesMerged(config)
                        || config.has(RoadmapMaterializeMode.CONFIG_KEY)
                        || config.has(DriftRecheckConfig.CONFIG_KEY)
                        || StoryRunConfig.seedsTaskSet(config));
    }

    static String nodeLabel(JsonNode snapshot, UUID templateNodeId) {
        for (JsonNode node : snapshot.path("nodes")) {
            if (templateNodeId.toString().equals(node.path("template_node_id").asText())) {
                return node.path("label").asText(templateNodeId.toString());
            }
        }
        return templateNodeId.toString();
    }

    JsonNode readSnapshot(WorkflowRun run) {
        try {
            return objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));
        } catch (Exception e) {
            throw new RuntimeException("Failed to build graph snapshot", e);
        }
    }

    /**
     * Validates a decision against a node's outgoing edge conditions, via {@link DecisionOptionsResolver}.
     * Returns the canonical (case-matched) decision string.
     */
    String validateDecisionAgainstEdges(JsonNode snapshot, UUID templateNodeId, String decision) {
        try {
            List<String> validConditions = decisionOptionsResolver.resolve(snapshot, templateNodeId);
            if (validConditions.isEmpty()) {
                throw new BadRequestException("This node has no conditional edges");
            }
            String canonical = validConditions.stream()
                    .filter(c -> c.equalsIgnoreCase(decision))
                    .findFirst()
                    .orElseThrow(() -> new BadRequestException(
                            "Invalid decision: '" + decision + "'. Valid options: " + validConditions));
            return canonical;
        } catch (BadRequestException e) {
            throw e;
        } catch (Exception e) {
            throw new RuntimeException("Failed to validate decision", e);
        }
    }

    Optional<RoadmapMaterializeMode> materializeMode(JsonNode snapshot, UUID templateNodeId) {
        JsonNode nodeConfigOverrides =
                decisionOptionsResolver.findNodeConfigOverrides(snapshot.get("nodes"), templateNodeId);
        return RoadmapMaterializeMode.fromConfigOverrides(nodeConfigOverrides);
    }

    /**
     * A validated-but-not-yet-performed materialization. {@code runnable()} tells the caller
     * whether to call {@link #materializeForWorker} at all: a plan built from a null source, or one
     * whose reviewed document creates nothing, resolves to {@link #fixedNote} instead, and
     * materialization never runs for it — so the merge {@link GateFinalizeService} always completes
     * first can never be followed by a roadmap write that turns out unnecessary.
     */
    record MaterializationPlan(
            boolean runnable, String fixedNote, RoadmapMaterializeMode mode, RoadmapCandidatesDocument source) {
        static MaterializationPlan fixedNote(String note) {
            return new MaterializationPlan(false, note, null, null);
        }

        static MaterializationPlan runnable(RoadmapMaterializeMode mode, RoadmapCandidatesDocument source) {
            return new MaterializationPlan(true, null, mode, source);
        }
    }

    /**
     * Validates an approved roadmap gate's reviewed document and decides whether materialization
     * has anything to do — without writing anything. Split from the write itself ({@link
     * #materializeForWorker}) so the roadmap proposal is confirmed valid before {@link
     * GateFinalizeService} merges any pull request, while the non-idempotent write still waits
     * until the gate's materialize step: a retry after a merge failure must never risk creating the
     * roadmap items twice.
     */
    MaterializationPlan prepareMaterialization(
            UUID runId, RoadmapMaterializeMode mode, RoadmapCandidatesDocument source) {
        if (source == null) {
            // null only for roadmap_extension with no submitted document: there is nothing to
            // validate or note without one, unlike roadmap_candidates' "skipped" note below, which
            // is the pre-existing behaviour for that mode.
            return MaterializationPlan.fixedNote(
                    mode == RoadmapMaterializeMode.roadmap_candidates
                            ? "Materialization skipped: no candidate breakdown was found for this run"
                            : null);
        }

        requireValidRoadmap(runId, mode, source);

        if (mode == RoadmapMaterializeMode.roadmap_extension) {
            RoadmapProposalValidator.Summary preview = roadmapProposalValidator.summarize(source);
            if (preview.newEpics() == 0
                    && preview.newStories() == 0
                    && preview.newTasks() == 0
                    && preview.dependencies() == 0) {
                // Whether the reviewer or the agent emptied the document cannot be told apart
                // here, so the note deliberately does not say which.
                return MaterializationPlan.fixedNote("Roadmap proposal: nothing to create");
            }
        }

        return MaterializationPlan.runnable(mode, source);
    }

    /**
     * Rejects a roadmap document with a structural violation, so approval is blocked outright
     * rather than silently creating a partial tree. A null document has nothing to validate.
     */
    void requireValidRoadmap(UUID runId, RoadmapMaterializeMode mode, RoadmapCandidatesDocument source) {
        if (source == null) {
            return;
        }
        List<String> violations =
                roadmapProposalValidator.validate(runId, source, mode, RoadmapProposalValidator.Strictness.GATE);
        if (!violations.isEmpty()) {
            throw new ValidationException(violations);
        }
    }

    /** The write step's result: its note for the gate, the issues to hand the Worker and the Tasks it created. */
    record MaterializationOutcome(String note, List<TaskIssueTarget> issueTargets, List<UUID> createdTaskIds) {}

    /**
     * Performs a runnable plan's materialization and builds its result note. Not idempotent. No
     * GitHub call happens here — the returned targets are what the run's Worker must file.
     */
    MaterializationOutcome materializeForWorker(UUID runId, MaterializationPlan plan) {
        MaterializationSummary summary = roadmapCandidateMaterializer.materialize(runId, plan.source(), plan.mode());
        return new MaterializationOutcome(
                noteFor(plan.mode(), summary), summary.issueTargets(), summary.createdTaskIds());
    }

    private static String noteFor(RoadmapMaterializeMode mode, MaterializationSummary summary) {
        String note = mode == RoadmapMaterializeMode.roadmap_candidates
                ? "Materialized " + summary.materializedCount() + " Epics ("
                        + summary.createdStoryIds().size() + " Stories, "
                        + summary.createdTaskIds().size() + " Tasks, "
                        + summary.createdMilestoneIds().size() + " Milestones, "
                        + summary.createdDependencyCount() + " dependency edges, "
                        + summary.skippedCount() + " skipped)"
                : "Roadmap extension approved: created " + summary.materializedCount() + " Epics, "
                        + summary.createdStoryIds().size() + " Stories, "
                        + summary.createdTaskIds().size() + " Tasks and " + summary.createdDependencyCount()
                        + " dependency edges (" + summary.skippedCount() + " skipped)";
        if (!summary.errors().isEmpty()) {
            note += "\nSkipped: " + summary.errors().stream().limit(5).collect(Collectors.joining("; "));
        }
        return note;
    }

    /** Appends {@code note} to {@code existing} with a blank line, or returns {@code existing} unchanged if null. */
    static String appendNote(String existing, String note) {
        if (note == null) {
            return existing;
        }
        return existing != null && !existing.isBlank() ? existing + "\n\n" + note : note;
    }

    public List<ExecutionLogResponse> getExecutionLogs(UUID nodeExecId) {
        NodeExecution exec = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId));
        WorkflowRun run =
                runRepo.findById(exec.getWorkflowRunId()).orElseThrow(() -> new NotFoundException("Run not found"));
        authService.checkOrgAccess("workflow_run", run.getId());
        return executionLogRepo.findByNodeExecutionIdOrderByTimestampAsc(nodeExecId).stream()
                .map(log -> new ExecutionLogResponse(
                        log.getId(), log.getLevel().name(), log.getMessage(), log.getTimestamp()))
                .toList();
    }

    public List<RunPullRequestResponse> getPullRequests(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        authService.checkOrgAccess("workflow_run", runId);
        return runPullRequestService.getPullRequests(runId);
    }

    /**
     * Returns review history for a run, sourced from node_execution records
     * that have a loop_group set (i.e., nodes that participated in review loops).
     */
    public List<ReviewHistoryResponse> getReviewHistory(UUID runId, String loopGroup) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        authService.checkOrgAccess("workflow_run", runId);
        return getReviewHistoryInternal(runId, loopGroup);
    }

    /**
     * Package-private method for review history — no org check.
     * Called from InternalRunService (same package).
     *
     * <p>A Story's run's loop history spans all of its Story's runs, so a later run's reviewer sees
     * why earlier versions were decided and does not silently reverse them.
     */
    List<ReviewHistoryResponse> getReviewHistoryInternal(UUID runId, String loopGroup) {
        List<NodeExecution> reviews;
        if (loopGroup != null && !loopGroup.isBlank()) {
            UUID storyId = runRepo.findById(runId).map(WorkflowRun::getStoryId).orElse(null);
            reviews = storyId != null
                    ? execRepo.findStoryLoopHistory(storyId, loopGroup)
                    : execRepo.findByWorkflowRunIdAndLoopGroupOrderByIterationAsc(runId, loopGroup);
        } else {
            reviews = execRepo.findByWorkflowRunIdAndLoopGroupIsNotNullOrderByCompletedAtAsc(runId);
        }

        return reviews.stream()
                .map(e -> new ReviewHistoryResponse(
                        e.getId(),
                        e.getLoopGroup(),
                        e.getIteration(),
                        e.getReviewerType() != null ? e.getReviewerType().name() : null,
                        e.getDecision(),
                        e.getResult(),
                        e.getStatus() != null ? e.getStatus().name() : null,
                        e.getArtifactRefs(),
                        e.getLabel(),
                        e.getCompletedAt()))
                .toList();
    }

    private AgentRuntime resolveRuntime(SoftwareProject project) {
        String requested = project == null ? null : project.getRuntime();
        try {
            return runtimeCatalog.resolve(requested);
        } catch (UnknownAgentRuntimeException e) {
            throw new UnknownAgentRuntimeException(project.getName(), requested);
        }
    }

    Map<String, Object> mergeInputs(GraphTemplate template, Map<String, Object> userInputs) {
        Map<String, Object> merged = new HashMap<>();

        // Layer 1: apply schema defaults
        try {
            JsonNode schema = objectMapper.readTree(template.getInputSchema());
            for (JsonNode field : schema) {
                String name = field.get("name").asText();
                if (field.has("default") && !field.get("default").isNull()) {
                    merged.put(name, jsonNodeToObject(field.get("default")));
                }
            }
        } catch (Exception e) {
            // invalid schema — skip defaults
        }

        // Layer 2: apply user inputs (highest priority)
        if (userInputs != null) {
            merged.putAll(userInputs);
        }

        return merged;
    }

    Object jsonNodeToObject(JsonNode node) {
        if (node == null || node.isNull()) return null;
        if (node.isBoolean()) return node.booleanValue();
        if (node.isInt()) return node.intValue();
        if (node.isLong()) return node.longValue();
        if (node.isDouble() || node.isFloat()) return node.doubleValue();
        if (node.isTextual()) return node.textValue();
        try {
            return objectMapper.treeToValue(node, Object.class);
        } catch (Exception e) {
            return node.toString();
        }
    }

    void validateInputs(String inputSchemaJson, Map<String, Object> inputs) {
        try {
            JsonNode schema = objectMapper.readTree(inputSchemaJson);
            Map<String, Object> safeInputs = inputs != null ? inputs : Map.of();
            List<String> errors = new ArrayList<>();
            for (JsonNode field : schema) {
                String name = field.get("name").asText();
                String type = field.has("type") ? field.get("type").asText() : "string";
                boolean required =
                        field.has("required") && field.get("required").asBoolean();
                boolean hasDefault =
                        field.has("default") && !field.get("default").isNull();
                Object userValue = safeInputs.get(name);
                boolean userProvided =
                        userValue != null && !userValue.toString().isBlank();
                boolean explicitlyBlank =
                        userValue != null && userValue.toString().isBlank();
                if (required && !userProvided && (explicitlyBlank || !hasDefault)) {
                    errors.add("missing required input: " + name);
                }
                if ("git_repo".equals(type) && userProvided) {
                    try {
                        UUID repoId = UUID.fromString(userValue.toString());
                        if (!gitRepoRepo.existsById(repoId)) {
                            errors.add("git repo not found: " + repoId);
                        }
                    } catch (IllegalArgumentException e) {
                        errors.add("invalid git_repo_id format: " + userValue);
                    }
                }
                // Validate software_project_id type: UUID, exists, same org, resolves to >=1 repo
                if ("software_project_id".equals(type) && userProvided) {
                    try {
                        UUID projectId = UUID.fromString(userValue.toString());
                        SoftwareProject project =
                                softwareProjectRepo.findById(projectId).orElse(null);
                        if (project == null) {
                            errors.add("software project not found: " + projectId);
                        } else {
                            authService.checkOrgAccess("software_project", project.getId());
                            if (project instanceof com.choruskube.core.model.RepoGroup
                                    && repoGroupMemberRepo.countByRepoGroupId(projectId) == 0) {
                                errors.add("software project has no repositories: " + projectId);
                            }
                        }
                    } catch (IllegalArgumentException e) {
                        errors.add("invalid software_project_id format: " + userValue);
                    }
                }
            }
            if (!errors.isEmpty()) {
                throw new ValidationException(errors);
            }
        } catch (ValidationException e) {
            throw e;
        } catch (Exception e) {
            // empty or invalid schema — skip validation
        }
    }

    private WorkflowRun findRunOrThrow(UUID id) {
        return runRepo.findById(id).orElseThrow(() -> new NotFoundException("Workflow run not found: " + id));
    }

    Map<String, Object> buildWorkflowParams(WorkflowRun run, RunPlacement placement) {
        Map<String, Object> params = new HashMap<>();
        params.put("RunID", run.getId().toString());
        params.put("GraphVersion", run.getGraphVersion());

        // Resolve org slug for object storage path isolation
        params.put("OrgSlug", storagePrefixResolver.storagePrefixForRun(run.getId()));

        String inputRefs = run.getInputArtifactRefs();
        if (inputRefs != null && !inputRefs.isBlank() && !inputRefs.equals("{}")) {
            params.put("RunInputArtifactRefs", inputRefs);
        }

        params.put("WorkerTaskQueue", placement.taskQueue());

        return params;
    }

    /**
     * Builds the run's Task summary directly from {@code run.getTaskId()} — no
     * reverse lookup, since {@code task_id} is a forward FK on {@code workflow_run} itself. Also
     * walks {@code task.story_id -> story.epic_id} to surface the parent Story/Epic identity;
     * either level is independently nullable rather than failing the whole summary if a Story or
     * Epic no longer resolves.
     */
    private @Nullable RunTaskSummary buildTaskSummary(WorkflowRun run) {
        if (run.getTaskId() == null) {
            return null;
        }
        return taskRepo.findById(run.getTaskId())
                .map(task -> {
                    SoftwareProjectRef projectRef = softwareProjectRepo
                            .findById(task.getSoftwareProjectId())
                            .map(this::toSoftwareProjectRef)
                            .orElse(null);
                    Story story = storyRepo.findById(task.getStoryId()).orElse(null);
                    Epic epic =
                            story != null ? epicRepo.findById(story.getEpicId()).orElse(null) : null;
                    return new RunTaskSummary(
                            task.getId(),
                            task.getTitle(),
                            task.getStatus().name(),
                            projectRef,
                            story != null ? story.getId() : null,
                            story != null ? story.getTitle() : null,
                            epic != null ? epic.getId() : null,
                            epic != null ? epic.getTitle() : null);
                })
                .orElse(null);
    }

    private RunResponse toResponse(WorkflowRun run, List<NodeExecution> execs, @Nullable RunTaskSummary taskSummary) {
        GraphTemplate template =
                graphTemplateRepo.findById(run.getGraphTemplateId()).orElse(null);
        String templateName = template != null ? template.getName() : "Unknown";
        String promptText = extractPromptText(template, run.getInputs());

        JsonNode snapshotJson = null;
        try {
            String snapshot = snapshotBuilder.buildSnapshotForRun(run);
            snapshotJson = objectMapper.readTree(snapshot);
        } catch (Exception e) {
            logger.warn("Failed to build graph snapshot for run {}: {}", run.getId(), e.getMessage());
        }

        // Resolved once per run (not per execution) — a cheap linear scan of the snapshot's nodes
        // array, reused below to scope escalation resolution to the Supervisor's own gate
        // execution. `snapshotJson` is null when the snapshot build above failed; findRoutingHub
        // tolerates that and returns null.
        JsonNode routingHub = decisionOptionsResolver.findRoutingHub(snapshotJson);
        JsonNode snapshotNodes = snapshotJson != null ? snapshotJson.get("nodes") : null;

        List<NodeExecutionResponse> execResponses = execs.stream()
                .map(e -> {
                    UUID[] edges = e.getTraversedEdgeIds();
                    List<UUID> edgeList = edges == null ? null : java.util.Arrays.asList(edges);
                    boolean isGateStatus = e.getStatus() == NodeExecutionStatus.awaiting_human;
                    List<ResolvedArtifactGroup> requiredArtifacts = isGateStatus
                            ? artifactResolutionService.resolveRequiredArtifacts(e.getTemplateNodeId(), run.getId())
                            : null;
                    // Mirrors PendingGateService's resolution of the same artifact, reusing the
                    // requiredArtifacts already computed above — so the Run Detail page's gate
                    // surface (HumanGatePanel via DetailPanel) can render the same editable
                    // breakdown the Approvals dashboard does, instead of silently having none.
                    RoadmapCandidatesDocument candidateBreakdown = requiredArtifacts != null
                            ? roadmapCandidatesArtifactResolver.resolve(run.getId(), requiredArtifacts)
                            : null;
                    // Mirrors PendingGateService's resolution of the same context — the Supervisor
                    // has no inbound edges, so predecessorOutputs carries nothing for it; this is
                    // the Run Detail page's replacement, exactly as it is for the Approvals
                    // dashboard. Scoped to the routing-hub node so an ordinary gate never gets an
                    // unrelated escalation banner, and to gate-status executions (like
                    // requiredArtifacts above) so the resolution cost isn't paid for every
                    // execution in the run.
                    boolean isRoutingHubExec = isGateStatus
                            && routingHub != null
                            && routingHub
                                    .get("template_node_id")
                                    .asText()
                                    .equals(e.getTemplateNodeId().toString());
                    EscalationContext escalation =
                            isRoutingHubExec ? escalationContextResolver.resolve(run.getId()) : null;
                    StoryRunTaskService.PlanReview planReview = isGateStatus
                                    && StoryRunConfig.seedsTaskSet(decisionOptionsResolver.findNodeConfigOverrides(
                                            snapshotNodes, e.getTemplateNodeId()))
                            ? storyRunTasks.reviewAt(run.getId(), requiredArtifacts)
                            : null;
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
                            requiredArtifacts,
                            candidateBreakdown,
                            escalation,
                            planReview == null ? null : planReview.deletions(),
                            planReview == null ? null : planReview.blockers());
                })
                .toList();
        List<RunPullRequestResponse> pullRequests;
        try {
            pullRequests = runPullRequestService.getPullRequests(run.getId());
        } catch (Exception e) {
            logger.warn("Failed to fetch pull requests for run {}: {}", run.getId(), e.getMessage());
            pullRequests = List.of();
        }

        // Resolve the top-level softwareProject reference.
        // Task wins when present (even if its project was deleted → null is correct).
        // Fall back to inputs.software_project_id only when no Task is linked.
        SoftwareProjectRef softwareProjectRef;
        if (taskSummary != null) {
            softwareProjectRef = taskSummary.softwareProject();
        } else {
            UUID fromInputs = extractSoftwareProjectIdFromInputs(run.getInputs());
            softwareProjectRef = (fromInputs == null)
                    ? null
                    : softwareProjectRepo
                            .findById(fromInputs)
                            .map(this::toSoftwareProjectRef)
                            .orElse(null);
        }

        return new RunResponse(
                run.getId(),
                run.getGraphTemplateId(),
                templateName,
                run.getName(),
                run.getStatus().name(),
                run.getExternalRunId(),
                run.getGraphVersion(),
                snapshotJson,
                run.getStartedAt(),
                run.getCompletedAt(),
                run.getCreatedAt(),
                execResponses,
                pullRequests,
                run.getInputArtifactRefs(),
                promptText,
                taskSummary,
                run.getAutopilotId(),
                softwareProjectRef,
                run.getStorySpecVersion(),
                run.getArtifactsExpiredAt(),
                parseEdgeStates(run),
                buildStorySummary(run));
    }

    private @Nullable RunStorySummary buildStorySummary(WorkflowRun run) {
        if (run.getStoryId() == null || run.getTaskId() != null) {
            return null;
        }
        return storyRepo
                .findById(run.getStoryId())
                .flatMap(story -> epicRepo.findById(story.getEpicId())
                        .map(epic ->
                                new RunStorySummary(story.getId(), story.getTitle(), epic.getId(), epic.getTitle())))
                .orElse(null);
    }

    private List<EdgeStateEntry> parseEdgeStates(WorkflowRun run) {
        if (run.getEdgeStates() == null) return List.of();
        try {
            return objectMapper.readValue(run.getEdgeStates(), new TypeReference<List<EdgeStateEntry>>() {});
        } catch (JsonProcessingException e) {
            logger.warn("Unreadable edge states on run {}: {}", run.getId(), e.getMessage());
            return List.of();
        }
    }

    private @Nullable String extractPromptText(@Nullable GraphTemplate template, @Nullable String inputsJson) {
        if (template == null || template.getPromptInputKey() == null || inputsJson == null || inputsJson.isBlank()) {
            return null;
        }
        try {
            JsonNode node = objectMapper.readTree(inputsJson).get(template.getPromptInputKey());
            if (node == null || node.isNull()) {
                return null;
            }
            return node.isTextual() ? node.asText() : node.toString();
        } catch (Exception e) {
            logger.warn(
                    "Failed to extract promptText for run inputs (template {}): {}", template.getId(), e.getMessage());
            return null;
        }
    }

    private SoftwareProjectRef toSoftwareProjectRef(SoftwareProject sp) {
        String type = (sp instanceof RepoGroup) ? "repo_group" : "git_repo";
        return new SoftwareProjectRef(sp.getId(), type, sp.getName());
    }

    private @Nullable UUID extractSoftwareProjectIdFromInputs(@Nullable String inputsJson) {
        if (inputsJson == null || inputsJson.isBlank() || "{}".equals(inputsJson)) return null;
        try {
            JsonNode node = objectMapper.readTree(inputsJson).get("software_project_id");
            if (node == null || node.isNull() || !node.isTextual()) return null;
            return UUID.fromString(node.asText());
        } catch (Exception e) {
            return null;
        }
    }

    // Temporal signal payload — not a REST DTO; not exposed outside RunService.
    private record HumanDecisionPayload(
            @JsonProperty("nodeExecutionId") String nodeExecutionId,
            @JsonProperty("decision") String decision,
            @JsonProperty("feedback") String feedback,
            @JsonProperty("attachmentRefs") String attachmentRefs,

            @JsonProperty("approvalId") @JsonInclude(JsonInclude.Include.NON_NULL)
            String approvalId) {}
}
