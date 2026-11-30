package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.dto.InternalUpdateNodeExecutionRequest;
import com.choruskube.core.dto.InternalUpdateRunStatusRequest;
import com.choruskube.core.dto.NodeExecutionResponse;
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
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class InternalRunServiceFinalizeModeTest extends SharedContextTest {

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private GateRecheckService gateRecheck;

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
        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, "async"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getFinalizeMode())
                .isEqualTo("async");
    }

    @Test
    void statusUpdate_withoutFinalizeMode_leavesItUntouched() {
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

    @Test
    void statusUpdate_withDecisionIntakeUpdate_andAwaitingHuman_recordsIt() {
        NodeExecutionResponse resp = internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, null, "update"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getDecisionIntake())
                .isEqualTo("update");
        assertThat(resp.decisionIntake()).isEqualTo("update");
    }

    @Test
    void statusUpdate_withDecisionIntakeUpdate_butNotAwaitingHuman_recordsNothing() {
        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("running", null, null, null, null, null, null, "update"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getDecisionIntake())
                .isNull();
    }

    @Test
    void statusUpdate_withAnyOtherDecisionIntakeValue_recordsNothing() {
        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, null, "bogus"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getDecisionIntake())
                .isNull();
    }

    @Test
    void statusUpdate_withNoDecisionIntakeField_fromAnOlderOrchestrator_recordsNothing() {
        internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, null));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getDecisionIntake())
                .isNull();
    }

    @Test
    void finalizingGuardEarlyReturn_stillCarriesDecisionIntakeOnTheResponse() {
        gateExec.setDecisionIntake("update");
        gateExec.setStatus(NodeExecutionStatus.finalizing);
        gateExec = execRepo.save(gateExec);

        NodeExecutionResponse resp = internalRunService.updateNodeExecutionStatus(
                run.getId(),
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("awaiting_human", null, null, null, null, null, null));

        assertThat(resp.decisionIntake()).isEqualTo("update");
        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.finalizing);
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
