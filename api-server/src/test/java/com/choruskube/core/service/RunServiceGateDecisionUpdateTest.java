package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.GateDecisionDtos.GateDecisionUpdateInput;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.dto.SignalResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowStub;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/**
 * {@code RunService}'s update-intake path: every read-only pre-check the signal path already runs
 * still refuses before any {@link GateDecisionUpdateService} call, a Story-version reroute carries
 * its {@link com.choruskube.core.dto.GateDecisionDtos.StorySpecMove} without writing anything
 * itself, and an unmarked (signal-path) gate is completely unaffected.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class RunServiceGateDecisionUpdateTest {

    @Mock
    private WorkflowRunRepository runRepo;

    @Mock
    private NodeExecutionRepository execRepo;

    @Mock
    private GraphSnapshotBuilder snapshotBuilder;

    @Mock
    private WorkflowClient workflowClient;

    @Mock
    private WorkflowStub workflowStub;

    @Mock
    private WorkflowClientRegistry workflowClients;

    @Mock
    private RunEventPublisher eventPublisher;

    @Mock
    private NodeExecutionClaimService nodeExecutionClaimService;

    @Mock
    private GateRecheckService gateRecheck;

    @Mock
    private GateFinalizeService gateFinalize;

    @Mock
    private UploadService uploadService;

    @Mock
    private StoragePrefixResolver storagePrefixResolver;

    @Mock
    private RunStorageScope runStorageScope;

    @Mock
    private TaskRepository taskRepo;

    @Mock
    private StorySpecService storySpecService;

    @Mock
    private AuditSink auditSink;

    @Mock
    private GateDecisionUpdateService gateDecisionUpdate;

    @Mock
    private RoadmapProposalValidator roadmapProposalValidator;

    private RunService service;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final UUID runId = UUID.randomUUID();
    private final UUID nodeExecId = UUID.randomUUID();
    private final UUID templateNodeId = UUID.randomUUID();
    private final UUID taskId = UUID.randomUUID();
    private final UUID storyId = UUID.randomUUID();

    private static final String PLAIN_GATE = "{\"terminal_decisions\":[\"approved\",\"redraft\"]}";
    private static final String MERGE_GATE =
            "{\"terminal_decisions\":[\"approved\"],\"merge_pull_requests\":\"squash\"}";
    private static final String STORY_RECHECK_GATE =
            "{\"terminal_decisions\":[\"approved\"],\"story_version_recheck\":{\"route\":\"rereview\"}}";

    @BeforeEach
    void setUp() {
        lenient().when(workflowClients.clientFor(any())).thenReturn(workflowClient);
        service = new RunService(
                runRepo,
                execRepo,
                null, // edgeRepo
                snapshotBuilder,
                null, // graphTemplateRepo
                null, // templateNodeRepo
                null, // validationService
                null, // executionLogRepo
                objectMapper,
                eventPublisher,
                null, // gitRepoRepo
                new AuthorizationService(new AlwaysAllowAuthorizationStrategy(), false),
                Optional.empty(), // quotaService
                null, // placements
                workflowClients,
                null, // usageSink
                auditSink,
                storagePrefixResolver,
                runStorageScope,
                null, // runPullRequestService
                null, // softwareProjectRepo
                null, // repoGroupMemberRepo
                null, // credentialPreflightChecker
                uploadService,
                taskRepo,
                null, // storyRepo
                null, // epicRepo
                null, // artifactResolutionService
                null, // applicationEventPublisher
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                null, // roadmapCandidateMaterializer
                null, // roadmapCandidatesArtifactResolver
                nodeExecutionClaimService,
                null, // escalationContextResolver
                roadmapProposalValidator,
                null, // taskSettlement
                gateRecheck,
                gateFinalize,
                storySpecService,
                gateDecisionUpdate);
        lenient().when(runStorageScope.contains(any(), any())).thenReturn(true);
        lenient().when(storagePrefixResolver.storagePrefixForRun(runId)).thenReturn("acme");
    }

    private NodeExecution stubExec() {
        NodeExecution exec = new NodeExecution();
        exec.setId(nodeExecId);
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(templateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setGraphVersion(1);
        exec.setDecisionIntake("update");
        when(execRepo.findById(nodeExecId)).thenReturn(Optional.of(exec));
        return exec;
    }

    private WorkflowRun stubRun(String gateConfig, UUID runTaskId, Integer plannedVersion) {
        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("test-workflow-id");
        run.setTaskId(runTaskId);
        run.setStorySpecVersion(plannedVersion);
        when(runRepo.findById(runId)).thenReturn(Optional.of(run));
        String snapshot = """
                {"nodes":[{"template_node_id":"%s","label":"final_approval","executor_type":"human","config_overrides":%s}],
                 "edges":[{"source_node_id":"%s","target_node_id":"%s","condition":"rereview"}]}""".formatted(templateNodeId, gateConfig, templateNodeId, UUID.randomUUID());
        when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);
        return run;
    }

    @Test
    void foreignAttachmentRef_refusesBeforeAnyGateDecisionUpdateCall() {
        stubExec();
        stubRun(PLAIN_GATE, null, null);
        when(runStorageScope.contains(any(), any())).thenReturn(false);

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId, nodeExecId, new SignalRequest("approved", null, "{\"x\":\"theirs\"}", null)))
                .isInstanceOf(ValidationException.class);

        verifyNoInteractions(gateDecisionUpdate, nodeExecutionClaimService);
    }

    @Test
    void decisionOffTheGatesEdges_refusesBeforeAnyGateDecisionUpdateCall() {
        stubExec();
        stubRun(PLAIN_GATE, null, null);

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId, nodeExecId, new SignalRequest("not-an-edge", null, null, null)))
                .isInstanceOf(com.choruskube.core.exception.BadRequestException.class);

        verifyNoInteractions(gateDecisionUpdate, nodeExecutionClaimService);
    }

    @Test
    void decidedGate_finalDecision_refusedWithTodaysText_beforeAnyGateDecisionUpdateCall() {
        NodeExecution exec = stubExec();
        exec.setStatus(NodeExecutionStatus.running);
        stubRun(PLAIN_GATE, null, null);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("redraft", null, null, null)))
                .isInstanceOf(com.choruskube.core.exception.GateClaimConflictException.class)
                .hasMessage("Cannot signal decision: node execution is not awaiting a human decision "
                        + "(already decided, or a concurrent request already claimed it)");

        verifyNoInteractions(gateDecisionUpdate, nodeExecutionClaimService);
    }

    @Test
    void decidedGate_approval_refusedWithTodaysText_beforeAnyGateDecisionUpdateCall() {
        NodeExecution exec = stubExec();
        exec.setStatus(NodeExecutionStatus.finalizing);
        exec.setFinalizeMode("async");
        stubRun(MERGE_GATE, null, null);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", null, null, null)))
                .isInstanceOf(com.choruskube.core.exception.GateClaimConflictException.class)
                .hasMessage("Cannot approve: the gate is not awaiting a decision (already deciding or decided)");

        verifyNoInteractions(gateDecisionUpdate, gateFinalize);
    }

    @Test
    void decidedGate_keyedRequest_stillReachesTemporal_whichAnswersAResendWithItsFirstOutcome() {
        NodeExecution exec = stubExec();
        exec.setStatus(NodeExecutionStatus.running);
        stubRun(PLAIN_GATE, null, null);
        when(gateDecisionUpdate.deliver(any(), any(), any(), eq("k-1"), anyString(), anyBoolean()))
                .thenReturn(SignalResponse.signaled());

        SignalResponse response =
                service.signalHumanDecision(runId, nodeExecId, new SignalRequest("redraft", null, null, null, "k-1"));

        assertThat(response.outcome()).isEqualTo(SignalResponse.SIGNALED);
        verifyNoInteractions(nodeExecutionClaimService);
    }

    @Test
    void finalizeModeMismatch_refusesWithoutCallingGateDecisionUpdate() {
        NodeExecution exec = stubExec();
        exec.setFinalizeMode(null); // not "async"
        stubRun(MERGE_GATE, null, null);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", null, null, null)))
                .isInstanceOf(ConflictException.class);

        verifyNoInteractions(gateDecisionUpdate);
    }

    @Test
    void invalidRoadmapDocument_refusesBeforeCallingGateDecisionUpdate() {
        NodeExecution exec = stubExec();
        exec.setFinalizeMode("async");
        stubRun("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_extension\"}", null, null);
        when(roadmapProposalValidator.validate(any(), any(), any(), any())).thenReturn(java.util.List.of("bad"));

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId,
                        nodeExecId,
                        new SignalRequest(
                                "approved",
                                null,
                                null,
                                new com.choruskube.core.dto.RoadmapCandidatesDocument(
                                        null, java.util.List.of(), null))))
                .isInstanceOf(ValidationException.class);

        verifyNoInteractions(gateDecisionUpdate);
    }

    @Test
    void storyVersionStale_sendsRerouted_withAStorySpecMove_andWritesNothingItself() {
        NodeExecution exec = stubExec();
        exec.setFinalizeMode("async");
        WorkflowRun run = stubRun(STORY_RECHECK_GATE, taskId, 1);
        Task task = new Task();
        task.setId(taskId);
        task.setStoryId(storyId);
        when(taskRepo.findById(taskId)).thenReturn(Optional.of(task));
        when(storySpecService.openDesignRun(storyId)).thenReturn(Optional.empty());
        StorySpecVersion current = new StorySpecVersion();
        current.setStoryId(storyId);
        current.setVersion(2);
        current.setContent("# Story spec v2");
        when(storySpecService.current(storyId)).thenReturn(Optional.of(current));
        when(gateDecisionUpdate.deliver(
                        any(),
                        any(),
                        any(GateDecisionUpdateInput.class),
                        any(),
                        eq(SignalResponse.REROUTED),
                        anyString(),
                        anyBoolean()))
                .thenReturn(SignalResponse.rerouted("moved"));

        SignalResponse response =
                service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", null, null, null));

        assertThat(response.outcome()).isEqualTo(SignalResponse.REROUTED);
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verify(uploadService, never()).uploadGateText(any(), any(), any(), any(), any());
        verify(runRepo, never()).setStorySpecVersion(any(), org.mockito.ArgumentMatchers.anyInt());
        ArgumentCaptor<GateDecisionUpdateInput> captor = ArgumentCaptor.forClass(GateDecisionUpdateInput.class);
        verify(gateDecisionUpdate)
                .deliver(
                        eq(run), eq(exec), captor.capture(), any(), eq(SignalResponse.REROUTED), anyString(), eq(true));
        assertThat(captor.getValue().storySpecMove()).isNotNull();
        assertThat(captor.getValue().storySpecMove().fromVersion()).isEqualTo(1);
        assertThat(captor.getValue().storySpecMove().toVersion()).isEqualTo(2);
        assertThat(captor.getValue().decision()).isEqualTo("rereview");
        verifyNoInteractions(nodeExecutionClaimService, workflowStub);
    }

    @Test
    void noClickKey_passesNullThrough_toEachCall() {
        stubExec();
        stubRun(PLAIN_GATE, null, null);
        when(gateDecisionUpdate.deliver(any(), any(), any(), any(), anyString(), anyBoolean()))
                .thenReturn(SignalResponse.signaled());

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("redraft", null, null, null));
        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("redraft", null, null, null));

        ArgumentCaptor<String> clickKeys = ArgumentCaptor.forClass(String.class);
        verify(gateDecisionUpdate, org.mockito.Mockito.times(2))
                .deliver(any(), any(), any(), clickKeys.capture(), anyString(), anyBoolean());
        assertThat(clickKeys.getAllValues()).containsExactly((String) null, (String) null);
    }

    @Test
    void unmarkedGate_signalsTodaysWay_unaffected() {
        NodeExecution exec = stubExec();
        exec.setDecisionIntake(null);
        WorkflowRun run = stubRun(PLAIN_GATE, null, null);
        when(workflowClient.newUntypedWorkflowStub("test-workflow-id")).thenReturn(workflowStub);
        when(nodeExecutionClaimService.compareAndSetStatus(any(), any(), any())).thenReturn(1);

        SignalResponse response =
                service.signalHumanDecision(runId, nodeExecId, new SignalRequest("redraft", null, null, null));

        assertThat(response.outcome()).isEqualTo(SignalResponse.SIGNALED);
        verify(workflowStub).signal(eq("human-decision-" + nodeExecId), any());
        verifyNoInteractions(gateDecisionUpdate);
    }
}
