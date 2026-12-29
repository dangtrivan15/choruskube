package com.choruskube.core.service;

import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.exception.GateClaimConflictException;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateDecisionClaim;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.GateDecisionClaimRepository;
import com.choruskube.core.repository.GateStampRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Optional;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Every write a gate decision makes before its workflow is told of it, in one transaction: the
 * gate's status claim, voiding what the decision supersedes, and — for an approval the workflow
 * finalizes in steps — the approval record. Both the reviewer's click and the orchestrator's
 * claim step write through {@link #claim}; neither path signals Temporal from here.
 *
 * <p>Idempotent on the caller's claim id: a repeat answers with the claim already recorded under
 * it and writes nothing, however the gate has moved on since.
 */
@Service
public class GateDecisionClaimService {

    /** The gate moved to {@code running}; the workflow is told the decision as given. */
    public static final String DECIDED = "decided";

    /** The gate moved to {@code finalizing}; the workflow is told the approval to finalize. */
    public static final String FINALIZING = "finalizing";

    static final String DECISION_CONFLICT = "Cannot signal decision: node execution is not awaiting a human decision "
            + "(already decided, or a concurrent request already claimed it)";
    static final String APPROVAL_CONFLICT =
            "Cannot approve: the gate is not awaiting a decision (already deciding or decided)";

    /**
     * What a claim recorded, and what its workflow is to be told: {@code result} is the node result
     * a plain decision completes the gate with, or an approval's feedback; {@code approvalId} names
     * the approval for {@link #FINALIZING}, and is null for {@link #DECIDED}.
     */
    public record Claim(
            String claimId,
            String outcome,
            String decision,
            String result,
            String attachmentRefs,
            @Nullable UUID approvalId) {}

    /**
     * An approval the workflow finalizes in steps. {@code storyTaskDeletions} is the deletion list a
     * Story run's plan showed and the outside waits on it the reviewer confirmed; null for any other
     * gate.
     */
    public record Finalizing(
            String gateLabel,
            StampMode stampMode,
            @Nullable RoadmapCandidatesDocument approvedCandidates,
            @Nullable StoryRunTaskService.ListedDeletions storyTaskDeletions) {}

    /**
     * One claim to make. For a plain decision ({@code finalizing} null) {@code result} is the node
     * result to complete the gate with; for an approval it is the reviewer's feedback.
     */
    public record Command(
            UUID runId,
            NodeExecution gate,
            String claimId,
            String decision,
            @Nullable String result,
            @Nullable String attachmentRefs,
            @Nullable Finalizing finalizing) {}

    private final NodeExecutionClaimService claims;
    private final GateRecheckService gateRecheck;
    private final GateStampRepository stampRepo;
    private final GateDecisionClaimRepository claimRepo;
    private final ObjectMapper objectMapper;
    private final TransactionTemplate tx;

    public GateDecisionClaimService(
            NodeExecutionClaimService claims,
            GateRecheckService gateRecheck,
            GateStampRepository stampRepo,
            GateDecisionClaimRepository claimRepo,
            ObjectMapper objectMapper,
            PlatformTransactionManager transactionManager) {
        this.claims = claims;
        this.gateRecheck = gateRecheck;
        this.stampRepo = stampRepo;
        this.claimRepo = claimRepo;
        this.objectMapper = objectMapper;
        this.tx = new TransactionTemplate(transactionManager);
    }

    /**
     * Claims the gate for {@code command}'s decision, or answers a repeat of its claim id with the
     * claim recorded under it.
     *
     * @throws GateClaimConflictException when the gate is not awaiting a decision and no claim under
     *     this claim id moved it
     */
    public Claim claim(Command command) {
        Optional<Claim> recorded = find(command.gate().getId(), command.claimId());
        if (recorded.isPresent()) {
            return recorded.get();
        }
        Claim made;
        try {
            // A lost claim returns null rather than throwing, so a caller's enclosing transaction
            // is not marked rollback-only by a refusal that wrote nothing.
            made = tx.execute(status -> write(command));
        } catch (DataIntegrityViolationException raceLoss) {
            return find(command.gate().getId(), command.claimId()).orElseThrow(() -> raceLoss);
        }
        if (made != null) {
            return made;
        }
        // A concurrent request under the same claim id may have won the gate; the status claim
        // blocks on its row lock until that winner commits, so its record is readable now.
        return find(command.gate().getId(), command.claimId())
                .orElseThrow(() -> new GateClaimConflictException(
                        command.finalizing() == null ? DECISION_CONFLICT : APPROVAL_CONFLICT));
    }

    private Claim write(Command command) {
        NodeExecution gate = command.gate();
        UUID runId = command.runId();
        Finalizing finalizing = command.finalizing();
        NodeExecutionStatus claimedAs =
                finalizing == null ? NodeExecutionStatus.running : NodeExecutionStatus.finalizing;
        if (claims.compareAndSetStatus(gate.getId(), NodeExecutionStatus.awaiting_human, claimedAs) == 0) {
            return null;
        }
        gateRecheck.voidPendingFor(runId, gate.getTemplateNodeId(), GateRecheckService.REVIEWER_DECIDED);
        UUID approvalId = null;
        if (finalizing != null) {
            gateRecheck.voidLeftBehind(runId, gate.getTemplateNodeId(), gate.getId());
            // Hibernate flushes inserts before updates, and only one live approval per gate may exist.
            stampRepo.flush();
            GateStamp begun = gateRecheck.begin(
                    runId,
                    gate,
                    finalizing.gateLabel(),
                    finalizing.stampMode(),
                    command.result(),
                    command.attachmentRefs(),
                    finalizing.approvedCandidates());
            StoryRunTaskService.ListedDeletions deletions = finalizing.storyTaskDeletions();
            if (deletions != null) {
                begun.setStoryTaskDeletions(writeJson(deletions.taskIds()));
                begun.setStoryTaskWaits(writeJson(deletions.confirmedWaits()));
                stampRepo.save(begun);
            }
            approvalId = begun.getId();
        }
        Claim made = new Claim(
                command.claimId(),
                finalizing == null ? DECIDED : FINALIZING,
                command.decision(),
                command.result(),
                command.attachmentRefs(),
                approvalId);
        claimRepo.insertIfAbsent(
                gate.getId(),
                made.claimId(),
                made.outcome(),
                made.decision(),
                made.result(),
                made.attachmentRefs(),
                made.approvalId());
        return made;
    }

    /** The claim recorded on the gate under {@code claimId}, if any. */
    public Optional<Claim> recorded(UUID gateExecId, String claimId) {
        return find(gateExecId, claimId);
    }

    private Optional<Claim> find(UUID gateExecId, String claimId) {
        return claimRepo.findByNodeExecutionIdAndClaimId(gateExecId, claimId).map(GateDecisionClaimService::toClaim);
    }

    private static Claim toClaim(GateDecisionClaim row) {
        return new Claim(
                row.getClaimId(),
                row.getOutcome(),
                row.getDecision(),
                row.getResult(),
                row.getAttachmentRefs(),
                row.getApprovalId());
    }

    private String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (Exception e) {
            throw new IllegalStateException(
                    "Could not serialize " + value.getClass().getSimpleName(), e);
        }
    }
}
