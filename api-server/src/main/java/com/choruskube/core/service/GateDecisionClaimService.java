package com.choruskube.core.service;

import com.choruskube.core.dto.GateDecisionDtos.GateClaimRequest;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.dto.GateDecisionDtos.StorySpecMove;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.DriftRecheckConfig;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The orchestrator's claim step for a gate-decision Workflow Update: the only place that writes the
 * database for a {@code decisionIntake = "update"} gate, called back after Temporal has durably
 * accepted the update. Every write below mirrors what the signal path's {@link RunService#decideGate}
 * (final decision) or {@link GateFinalizeService#requestApproval} (approval) already does — this
 * class only changes <em>when</em> the write happens, not what it writes.
 */
@Service
public class GateDecisionClaimService {

    private static final Logger log = LoggerFactory.getLogger(GateDecisionClaimService.class);
    private static final String SIGNALED_EVENT = "signaled";

    private final WorkflowRunRepository runRepo;
    private final NodeExecutionRepository execRepo;
    private final TaskRepository taskRepo;
    private final RunService runService;
    private final GateFinalizeService gateFinalize;
    private final GateRecheckService gateRecheck;
    private final StorySpecService storySpecService;
    private final NodeExecutionClaimService claims;
    private final UploadService uploads;
    private final StoragePrefixResolver storagePrefixes;
    private final DecisionOptionsResolver decisionOptions;
    private final RunEventPublisher events;
    private final TransactionTemplate tx;

    public GateDecisionClaimService(
            WorkflowRunRepository runRepo,
            NodeExecutionRepository execRepo,
            TaskRepository taskRepo,
            RunService runService,
            GateFinalizeService gateFinalize,
            GateRecheckService gateRecheck,
            StorySpecService storySpecService,
            NodeExecutionClaimService claims,
            UploadService uploads,
            StoragePrefixResolver storagePrefixes,
            DecisionOptionsResolver decisionOptions,
            RunEventPublisher events,
            PlatformTransactionManager transactionManager) {
        this.runRepo = runRepo;
        this.execRepo = execRepo;
        this.taskRepo = taskRepo;
        this.runService = runService;
        this.gateFinalize = gateFinalize;
        this.gateRecheck = gateRecheck;
        this.storySpecService = storySpecService;
        this.claims = claims;
        this.uploads = uploads;
        this.storagePrefixes = storagePrefixes;
        this.decisionOptions = decisionOptions;
        this.events = events;
        this.tx = new TransactionTemplate(transactionManager);
    }

    /** The execution is checked against the run before any scope binds, mirroring {@link GateFinalizeService#requireGate}. */
    public NodeExecution requireGate(UUID runId, UUID gateExecId) {
        NodeExecution gate = execRepo.findById(gateExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + gateExecId));
        NodeExecutionUtil.requireInRun(gate, runId);
        return gate;
    }

    public GateClaimResponse claim(UUID runId, UUID gateExecId, GateClaimRequest req) {
        NodeExecution gate = requireUpdateIntakeGate(runId, gateExecId);
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));

        // Checked before any write, so a forged attachment ref never reaches storage or the row.
        ObjectNode reviewerRefs = runService.parseAttachmentRefs(runId, req.attachmentRefs());

        String attachmentRefs = req.attachmentRefs();
        if (req.storySpecMove() != null) {
            attachmentRefs = applyStorySpecMove(run, gate, req, reviewerRefs);
        }

        JsonNode snapshot = runService.readSnapshot(run);
        boolean isApproval = "approved".equalsIgnoreCase(req.decision())
                && runService.needsFinalizing(snapshot, gate.getTemplateNodeId());

        GateClaimResponse response = isApproval
                ? claimApproval(run, gate, req, snapshot, attachmentRefs)
                : claimFinalDecision(run, gate, req, attachmentRefs);

        // A final decision sends the signal path's own "signaled" event: RunEventPublisher passes no
        // "running" to the pending-gates feed, so other reviewers' inboxes would keep the gate.
        publish(runId, gate.getId(), isApproval ? NodeExecutionStatus.finalizing.name() : SIGNALED_EVENT);
        return response;
    }

    /** Writes the Story's spec and guidance under this decision's id, idempotent to a repeat with the same content. */
    private String applyStorySpecMove(
            WorkflowRun run, NodeExecution gate, GateClaimRequest req, ObjectNode reviewerRefs) {
        StorySpecMove move = req.storySpecMove();
        UUID storyId = taskRepo.findById(run.getTaskId())
                .map(Task::getStoryId)
                .orElseThrow(() -> new ConflictException(
                        "Run " + run.getId() + " has no Task, so it cannot carry a Story-spec move"));
        String content = storySpecService.version(storyId, move.toVersion()).getContent();
        uploads.overwriteRunInput(run.getId(), StorySpecLifecycleService.SPEC_FILE, content);
        String guidanceRefs = uploads.uploadGateText(
                storagePrefixes.storagePrefixForRun(run.getId()),
                run.getId(),
                gate.getId(),
                req.decisionId(),
                StorySpecLifecycleService.GUIDANCE_FILE,
                move.guidance());
        return runService.mergeAttachmentRefs(guidanceRefs, reviewerRefs);
    }

    private GateClaimResponse claimApproval(
            WorkflowRun run, NodeExecution gate, GateClaimRequest req, JsonNode snapshot, String attachmentRefs) {
        UUID runId = run.getId();
        // A repeat of this exact decision answers with the approval it already claimed, rather than
        // re-claiming (the CAS below would simply fail) or erroring.
        GateStamp already = gateRecheck
                .findFinalizingFor(runId, gate.getTemplateNodeId())
                .filter(s -> req.decisionId().equals(s.getId()))
                .orElse(null);
        if (already != null) {
            return new GateClaimResponse(already.getId(), null, null);
        }
        JsonNode nodeConfig = decisionOptions.findNodeConfigOverrides(snapshot.get("nodes"), gate.getTemplateNodeId());
        DriftRecheckConfig recheck =
                DriftRecheckConfig.fromConfigOverrides(nodeConfig).orElse(null);
        GateStamp stamp = gateFinalize.claimApproval(
                run, gate, snapshot, req.feedback(), attachmentRefs, req.editedCandidates(), recheck, req.decisionId());
        return new GateClaimResponse(stamp.getId(), null, null);
    }

    private GateClaimResponse claimFinalDecision(
            WorkflowRun run, NodeExecution gate, GateClaimRequest req, String attachmentRefs) {
        UUID runId = run.getId();
        UUID gateExecId = gate.getId();
        String refs = attachmentRefs != null ? attachmentRefs : "{}";
        return tx.execute(status -> {
            int claimed = claims.compareAndSetStatus(
                    gateExecId, NodeExecutionStatus.awaiting_human, NodeExecutionStatus.running);
            NodeExecution fresh = execRepo.findById(gateExecId)
                    .orElseThrow(() -> new NotFoundException("Node execution not found: " + gateExecId));
            if (claimed == 1) {
                gateRecheck.voidPendingFor(runId, fresh.getTemplateNodeId(), GateRecheckService.REVIEWER_DECIDED);
                fresh.setDecision(req.decision());
                execRepo.save(fresh);
                if (req.storySpecMove() != null) {
                    runRepo.setStorySpecVersion(runId, req.storySpecMove().toVersion());
                }
            } else if (fresh.getStatus() != NodeExecutionStatus.running
                    || !"update".equals(fresh.getDecisionIntake())) {
                throw new ConflictException("Cannot record this decision: node execution " + gateExecId
                        + " is not awaiting a human decision (already decided, or a concurrent request already"
                        + " claimed it)");
            }
            // The gate's result/artifactRefs are written later, once the orchestrator's own
            // completion call runs — exactly as on the signal path, where neither is persisted here.
            String assembledResult = RunService.withFeedback(fresh.getResult(), req.feedback());
            return new GateClaimResponse(null, assembledResult, refs);
        });
    }

    private NodeExecution requireUpdateIntakeGate(UUID runId, UUID gateExecId) {
        NodeExecution gate = execRepo.findById(gateExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + gateExecId));
        if (!runId.equals(gate.getWorkflowRunId()) || !"update".equals(gate.getDecisionIntake())) {
            throw new ConflictException(
                    "Node execution " + gateExecId + " is not an update-intake gate of run " + runId);
        }
        return gate;
    }

    private void publish(UUID runId, UUID gateExecId, String status) {
        try {
            events.publishNodeStatusChanged(runId, gateExecId, status);
        } catch (RuntimeException e) {
            log.warn("Could not publish {} for gate {} of run {}: {}", status, gateExecId, runId, e.getMessage());
        }
    }
}
