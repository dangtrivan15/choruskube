package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.TemplateEnds;
import com.choruskube.core.dto.InternalUpdateNodeExecutionRequest;
import com.choruskube.core.dto.InternalUpdateRunStatusRequest;
import com.choruskube.core.dto.PendingGateResponse;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.GateClaimConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.GateStampStatus;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class InternalRunServiceFinalizeModeTest extends SharedContextTest {

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private GateRecheckService gateRecheck;

    @Autowired
    private RunService runService;

    @Autowired
    private GateStampRepository stampRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository templateEdgeRepo;

    @Autowired
    private NodeExecutionClaimService claimService;

    @Autowired
    private PendingGateService pendingGateService;

    @PersistenceContext
    private EntityManager entityManager;

    private WorkflowRun run;
    private TemplateNode templateNode;
    private NodeExecution gateExec;

    @BeforeEach
    void setUp() {
        GraphTemplate template = new GraphTemplate();
        template.setName("Finalize Mode Test Template");
        template.setGraphId("finalize-mode-test-" + UUID.randomUUID());
        template.setVersion(1);
        template = graphTemplateRepo.save(template);

        NodeDefinition nodeDef = new NodeDefinition();
        nodeDef.setName("finalize-mode-test-gate-" + UUID.randomUUID());
        nodeDef.setExecutorType(ExecutorType.human);
        nodeDef.setSkills("[]");
        nodeDef.setInputSpec("{}");
        nodeDef.setOutputSpec("{}");
        nodeDef.setSecrets("[]");
        nodeDef = nodeDefRepo.save(nodeDef);

        templateNode = new TemplateNode();
        templateNode.setGraphTemplateId(template.getId());
        templateNode.setNodeDefinitionId(nodeDef.getId());
        templateNode.setLabel("final_approval");
        templateNode.setConfigOverrides("{}");
        templateNode.setEntrypoint(true);
        templateNode = templateNodeRepo.save(templateNode);

        run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run = runRepo.save(run);

        gateExec = new NodeExecution();
        gateExec.setWorkflowRunId(run.getId());
        gateExec.setTemplateNodeId(templateNode.getId());
        gateExec.setGraphVersion(1);
        gateExec.setStatus(NodeExecutionStatus.running);
        gateExec = execRepo.save(gateExec);
    }

    @Test
    void statusUpdate_withFinalizeMode_storesIt() {
        // A gate's first-ever open starts from `pending`, not the shared fixture's `running` --
        // which the widened guard now reserves for a gate a final decision already claimed.
        gateExec.setStatus(NodeExecutionStatus.pending);
        gateExec = execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, "async"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getFinalizeMode())
                .isEqualTo("async");
    }

    @Test
    void statusUpdate_withoutFinalizeMode_leavesItUntouched() {
        gateExec.setStatus(NodeExecutionStatus.pending);
        gateExec = execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, "async"));
        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("running", null, null, null, null, null, null));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getFinalizeMode())
                .isEqualTo("async");
    }

    private static final Instant EARLIER = Instant.parse("2026-12-25T08:00:00Z");

    private NodeExecution reload() {
        execRepo.flush();
        entityManager.clear();
        return execRepo.findById(gateExec.getId()).orElseThrow();
    }

    @Test
    void openingAGate_stampsWaitingSince_andLeavesStartedAtNull() {
        gateExec.setStatus(NodeExecutionStatus.pending);
        execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), awaitingHuman());

        NodeExecution reloaded = reload();
        assertThat(reloaded.getWaitingSince()).isBetween(Instant.now().minusSeconds(5), Instant.now());
        assertThat(reloaded.getStartedAt()).isNull();
    }

    @Test
    void aRetriedOpenWrite_keepsTheStamp() {
        gateExec.setStatus(NodeExecutionStatus.awaiting_human);
        gateExec.setWaitingSince(EARLIER);
        execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), awaitingHuman());

        assertThat(reload().getWaitingSince()).isEqualTo(EARLIER);
    }

    @Test
    void aRetriedOpenWriteAfterAClaim_keepsTheStamp() {
        gateExec.setStatus(NodeExecutionStatus.running);
        gateExec.setWaitingSince(EARLIER);
        execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), awaitingHuman());

        NodeExecution reloaded = reload();
        assertThat(reloaded.getStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(reloaded.getWaitingSince()).isEqualTo(EARLIER);
    }

    @Test
    void theClaimAndItsRelease_keepTheStamp() {
        gateExec.setStatus(NodeExecutionStatus.awaiting_human);
        gateExec.setWaitingSince(EARLIER);
        execRepo.saveAndFlush(gateExec);

        assertThat(claimService.compareAndSetStatus(
                        gateExec.getId(), NodeExecutionStatus.awaiting_human, NodeExecutionStatus.running))
                .isEqualTo(1);
        assertThat(claimService.compareAndSetStatus(
                        gateExec.getId(), NodeExecutionStatus.running, NodeExecutionStatus.awaiting_human))
                .isEqualTo(1);

        NodeExecution reloaded = reload();
        assertThat(reloaded.getStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(reloaded.getWaitingSince()).isEqualTo(EARLIER);
    }

    @Test
    void pendingGates_areOrderedByWaitingSince_withUnstampedGatesLast() {
        NodeExecution older = openGate(2, Instant.parse("2026-12-25T07:00:00Z"));
        NodeExecution newer = openGate(3, Instant.parse("2026-12-25T09:00:00Z"));
        List<UUID> unstamped = unstampedGatesInIdOrder(openGate(4, null), openGate(5, null));
        Set<UUID> own = new HashSet<>(unstamped);
        own.add(older.getId());
        own.add(newer.getId());
        entityManager.clear();

        assertThat(pendingGateIds(Sort.Direction.ASC, own))
                .containsExactly(older.getId(), newer.getId(), unstamped.get(0), unstamped.get(1));
        assertThat(pendingGateIds(Sort.Direction.DESC, own))
                .containsExactly(newer.getId(), older.getId(), unstamped.get(0), unstamped.get(1));
    }

    @Test
    void pendingGates_pageInWaitingOrder_andCountEveryGate() {
        NodeExecution older = openGate(2, Instant.parse("2026-12-25T07:00:00Z"));
        NodeExecution newer = openGate(3, Instant.parse("2026-12-25T09:00:00Z"));
        NodeExecution unstamped = openGate(4, null);
        entityManager.clear();
        long expected =
                execRepo.count((root, query, cb) -> cb.equal(root.get("status"), NodeExecutionStatus.awaiting_human));
        Sort sort = Sort.by(Sort.Direction.ASC, "waitingSince");

        List<UUID> walked = new ArrayList<>();
        long total = -1;
        for (int page = 0; ; page++) {
            Page<PendingGateResponse> current = pendingGateService.getPendingGates(PageRequest.of(page, 2, sort));
            total = current.getTotalElements();
            current.getContent().forEach(g -> walked.add(g.nodeExecutionId()));
            if (!current.hasNext()) break;
        }

        assertThat(total).isEqualTo(expected);
        assertThat(walked).hasSize((int) total).doesNotHaveDuplicates();
        assertThat(walked.stream()
                        .filter(id ->
                                id.equals(older.getId()) || id.equals(newer.getId()) || id.equals(unstamped.getId()))
                        .toList())
                .containsExactly(older.getId(), newer.getId(), unstamped.getId());
    }

    /** Postgres orders a uuid by its unsigned bytes, which is the order of its lowercase hex text. */
    private static List<UUID> unstampedGatesInIdOrder(NodeExecution a, NodeExecution b) {
        return java.util.stream.Stream.of(a.getId(), b.getId())
                .sorted(java.util.Comparator.comparing(UUID::toString))
                .toList();
    }

    private NodeExecution openGate(int iteration, Instant waitingSince) {
        NodeExecution gate = new NodeExecution();
        gate.setWorkflowRunId(run.getId());
        gate.setTemplateNodeId(templateNode.getId());
        gate.setGraphVersion(1);
        gate.setIteration(iteration);
        gate.setStatus(NodeExecutionStatus.awaiting_human);
        gate.setWaitingSince(waitingSince);
        return execRepo.saveAndFlush(gate);
    }

    private List<UUID> pendingGateIds(Sort.Direction direction, Set<UUID> own) {
        return pendingGateService
                .getPendingGates(PageRequest.of(0, Integer.MAX_VALUE, Sort.by(direction, "waitingSince")))
                .getContent()
                .stream()
                .map(PendingGateResponse::nodeExecutionId)
                .filter(own::contains)
                .toList();
    }

    private static InternalUpdateNodeExecutionRequest awaitingHuman() {
        return new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, null);
    }

    @Test
    void getNodeExecution_otherRunsExecution_isNotFound() {
        UUID otherRunId = UUID.randomUUID();

        assertThatThrownBy(() -> internalRunService.getNodeExecution(otherRunId, gateExec.getId()))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void cancelWhileFinalizing_voidsApproval() {
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);

        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest("cancelled"));

        GateStamp reloaded = stampRepo.findById(stamp.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(reloaded.getVoidReason()).isEqualTo("The run ended before the approval was finalized.");
    }

    @ParameterizedTest
    @ValueSource(strings = {"completed", "failed", "cancelled"})
    void runEnd_voidsHeldApproval(String terminalStatus) {
        GateStamp stamp = gateRecheck.holdFromFinalizing(gateRecheck
                .begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null)
                .getId());

        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest(terminalStatus));

        GateStamp reloaded = stampRepo.findById(stamp.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(reloaded.getVoidReason()).isEqualTo("The run ended before the approval was finalized.");
    }

    @Test
    void runEnd_isIdempotentAndToleratesARunWithNoApprovals() {
        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest("failed"));

        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);
        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest("cancelled"));
        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest("cancelled"));

        assertThat(stampRepo.findById(stamp.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.voided);
    }

    @Test
    void statusUpdateShortOfTheEnd_leavesApprovalsAlone() {
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);

        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest("awaiting_human"));

        assertThat(stampRepo.findById(stamp.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);
    }

    @Test
    void gateFailure_voidsItsFinalizingApproval_onceOnly() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), failed());

        GateStamp voided = stampRepo.findById(stamp.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo("The gate failed while finalizing the approval.");
        assertThat(voided.getParkedNodeExecutionId()).isEqualTo(gateExec.getId());

        voided.setVoidReason("kept");
        stampRepo.save(voided);
        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), failed());

        GateStamp again = stampRepo.findById(stamp.getId()).orElseThrow();
        assertThat(again.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(again.getVoidReason()).isEqualTo("kept");
    }

    @Test
    void gateFailure_voidsItsHeldApproval() {
        GateStamp held = gateRecheck.holdFromFinalizing(gateRecheck
                .begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null)
                .getId());

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), failed());

        GateStamp voided = stampRepo.findById(held.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo("The gate failed while finalizing the approval.");
    }

    @Test
    void reopenedGateFailure_voidsTheHeldApprovalItClaimed() {
        gateExec.setStatus(NodeExecutionStatus.completed);
        gateExec = execRepo.save(gateExec);
        GateStamp claimed =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);
        NodeExecution reopened = reopenedGate(NodeExecutionStatus.finalizing);

        internalRunService.updateNodeExecutionStatus(run.getId(), reopened.getId(), failed());

        GateStamp voided = stampRepo.findById(claimed.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo("The gate failed while finalizing the approval.");
        assertThat(voided.getParkedNodeExecutionId()).isEqualTo(reopened.getId());
    }

    @Test
    void reopenedGateFailure_leavesAnApprovalHeldAtAnEarlierExecutionHeld() {
        gateExec.setStatus(NodeExecutionStatus.completed);
        gateExec = execRepo.save(gateExec);
        GateStamp held = gateRecheck.holdFromFinalizing(gateRecheck
                .begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null)
                .getId());
        NodeExecution reopened = reopenedGate(NodeExecutionStatus.awaiting_human);

        internalRunService.updateNodeExecutionStatus(run.getId(), reopened.getId(), failed());

        assertThat(stampRepo.findById(held.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.pending);
    }

    @Test
    void gateOpenWriteRetriedAfterTheReviewerApproved_leavesTheGateFinalizing() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, "async"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.finalizing);
        assertThat(stampRepo.findById(stamp.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);
    }

    @Test
    void gateOpenWriteRetriedAfterAFinalDecisionClaimedIt_leavesTheGateRunning() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.running);
        gateExec = execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, "async"));

        NodeExecution reloaded = execRepo.findById(gateExec.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(reloaded.getFinalizeMode()).isEqualTo("async");
    }

    @Test
    void failureOfAnExecutionWithNoApproval_leavesAnotherGatesApprovalAlone() {
        TemplateNode otherNode = new TemplateNode();
        otherNode.setGraphTemplateId(templateNode.getGraphTemplateId());
        otherNode.setNodeDefinitionId(templateNode.getNodeDefinitionId());
        otherNode.setLabel("other_gate");
        otherNode.setConfigOverrides("{}");
        otherNode = templateNodeRepo.save(otherNode);
        NodeExecution otherGate = new NodeExecution();
        otherGate.setWorkflowRunId(run.getId());
        otherGate.setTemplateNodeId(otherNode.getId());
        otherGate.setGraphVersion(1);
        otherGate.setFinalizeMode("async");
        otherGate.setStatus(NodeExecutionStatus.finalizing);
        otherGate = execRepo.save(otherGate);
        GateStamp otherStamp =
                gateRecheck.begin(run.getId(), otherGate, "other_gate", StampMode.always, null, null, null);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), failed());

        GateStamp untouched = stampRepo.findById(otherStamp.getId()).orElseThrow();
        assertThat(untouched.getStatus()).isEqualTo(GateStampStatus.finalizing);
        assertThat(untouched.getVoidReason()).isNull();
    }

    @Test
    void nonFailureStatusUpdate_leavesTheGatesApprovalAlone() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("running", null, null, null, null, null, null));

        assertThat(stampRepo.findById(stamp.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);
    }

    @Test
    void aStatusWriteToAnInvalidatedExecutionChangesNothing() {
        gateExec.setStatus(NodeExecutionStatus.invalidated);
        gateExec.setResult("kept");
        execRepo.save(gateExec);

        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("completed", "late", null, null, null, null, null));

        NodeExecution reloaded = execRepo.findById(gateExec.getId()).orElseThrow();
        assertThat(reloaded.getStatus()).isEqualTo(NodeExecutionStatus.invalidated);
        assertThat(reloaded.getResult()).isEqualTo("kept");
    }

    @Test
    void aDecisionOnAnInvalidatedExecutionIsRefused() {
        gateExec.setStatus(NodeExecutionStatus.invalidated);
        execRepo.save(gateExec);

        assertThatThrownBy(() -> internalRunService.submitDecision(run.getId(), gateExec.getId(), "approved"))
                .isInstanceOf(ConflictException.class);
        assertThatThrownBy(() -> internalRunService.withdrawDecision(run.getId(), gateExec.getId()))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void invalidatedGateVoidsItsLiveApprovals() {
        TemplateEnds.endAfter(
                templateNodeRepo,
                templateEdgeRepo,
                graphTemplateRepo.findById(templateNode.getGraphTemplateId()).orElseThrow(),
                templateNode,
                "approved");
        GateStamp held = gateRecheck.holdFromFinalizing(gateRecheck
                .begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null)
                .getId());

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), invalidated());

        GateStamp voided = stampRepo.findById(held.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo(GateRecheckService.REPLACED);
        assertThatThrownBy(() -> runService.signalHumanDecision(
                        run.getId(), gateExec.getId(), new SignalRequest("approved", null, null, null)))
                .isInstanceOf(GateClaimConflictException.class);
    }

    @Test
    void aVoidedReplacementRowLeavesTheKeptGatesFinalizingApproval() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);
        NodeExecution replacement = reopenedGate(NodeExecutionStatus.pending);

        internalRunService.updateNodeExecutionStatus(run.getId(), replacement.getId(), invalidated());

        assertThat(stampRepo.findById(stamp.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);
    }

    @Test
    void aReplacedGateWhoseFinalizeWasAbandonedHasItsClaimedApprovalVoided() {
        gateExec.setFinalizeMode("async");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);
        GateStamp stamp =
                gateRecheck.begin(run.getId(), gateExec, "final_approval", StampMode.always, null, null, null);
        reopenedGate(NodeExecutionStatus.pending);

        internalRunService.updateNodeExecutionStatus(run.getId(), gateExec.getId(), invalidated());

        GateStamp voided = stampRepo.findById(stamp.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo(GateRecheckService.REPLACED);
    }

    private static InternalUpdateNodeExecutionRequest invalidated() {
        return new InternalUpdateNodeExecutionRequest("invalidated", null, null, null, null, null, null);
    }

    private NodeExecution reopenedGate(NodeExecutionStatus status) {
        NodeExecution reopened = new NodeExecution();
        reopened.setWorkflowRunId(run.getId());
        reopened.setTemplateNodeId(templateNode.getId());
        reopened.setGraphVersion(1);
        reopened.setIteration(2);
        reopened.setFinalizeMode("async");
        reopened.setStatus(status);
        return execRepo.save(reopened);
    }

    private static InternalUpdateNodeExecutionRequest failed() {
        return new InternalUpdateNodeExecutionRequest("failed", null, null, null, null, "boom", null);
    }
}
