package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.dto.SignalResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.GateClaimConflictException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowStub;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;

/**
 * Covers {@code story_version_recheck} on {@code RunService}: an approval at a Task Delivery gate is
 * refused while the Story's spec is under revision, and becomes the re-check route when the spec
 * moved since the run planned.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
class RunServiceStoryVersionRecheckTest {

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

    private RunService service;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final UUID runId = UUID.randomUUID();
    private final UUID nodeExecId = UUID.randomUUID();
    private final UUID templateNodeId = UUID.randomUUID();
    private final UUID taskId = UUID.randomUUID();
    private final UUID storyId = UUID.randomUUID();

    private static final String STORY_RECHECK_GATE =
            "{\"terminal_decisions\":[\"approved\"]," + "\"story_version_recheck\":{\"route\":\"rereview\"}}";

    private static final String PLAIN_GATE = "{\"terminal_decisions\":[\"approved\"]}";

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
                null, // roadmapProposalValidator
                null, // taskSettlement
                gateRecheck,
                gateFinalize,
                storySpecService);

        when(storagePrefixResolver.storagePrefixForRun(runId)).thenReturn("acme");
        // Containment itself is RunStorageScopeTest's and ArtifactRefContainmentIntegrationTest's
        // job; this file's fixtures use opaque values ("k", "theirs"), not real paths.
        lenient().when(runStorageScope.contains(any(), any())).thenReturn(true);
        when(uploadService.uploadGateText(
                        eq("acme"), eq(runId), eq(nodeExecId), any(UUID.class), eq("human_guidance.md"), anyString()))
                .thenReturn("{\"human_guidance.md\":\"k\"}");
        Task task = new Task();
        task.setId(taskId);
        task.setStoryId(storyId);
        when(taskRepo.findById(taskId)).thenReturn(Optional.of(task));
        when(storySpecService.openDesignRun(storyId)).thenReturn(Optional.empty());
    }

    private NodeExecution stubExec() {
        NodeExecution exec = new NodeExecution();
        exec.setId(nodeExecId);
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(templateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setGraphVersion(1);
        when(execRepo.findById(nodeExecId)).thenReturn(Optional.of(exec));
        when(nodeExecutionClaimService.compareAndSetStatus(any(), any(), any())).thenReturn(1);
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
                {"nodes":[{"template_node_id":"%s","label":"final_approval","executor_type":"human","timeout_seconds":86400,"config_overrides":%s}],
                 "edges":[{"source_node_id":"%s","target_node_id":"%s","condition":"rereview"}]}""".formatted(templateNodeId, gateConfig, templateNodeId, UUID.randomUUID());
        when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);
        when(workflowClient.newUntypedWorkflowStub("test-workflow-id")).thenReturn(workflowStub);
        return run;
    }

    private void currentVersion(int version) {
        StorySpecVersion spec = new StorySpecVersion();
        spec.setStoryId(storyId);
        spec.setVersion(version);
        spec.setContent("# Story spec v" + version);
        when(storySpecService.current(storyId)).thenReturn(Optional.of(spec));
    }

    private JsonNode signalled() {
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(workflowStub).signal(eq("human-decision-" + nodeExecId), payload.capture());
        return objectMapper.valueToTree(payload.getValue());
    }

    private String uploadedGuidance() {
        ArgumentCaptor<String> content = ArgumentCaptor.forClass(String.class);
        verify(uploadService)
                .uploadGateText(
                        eq("acme"),
                        eq(runId),
                        eq(nodeExecId),
                        any(UUID.class),
                        eq("human_guidance.md"),
                        content.capture());
        return content.getValue();
    }

    private void verifyNoGuidanceUploaded() {
        verify(uploadService, never()).uploadGateText(any(), any(), any(), any(), any());
        verify(uploadService, never()).uploadGateText(any(), any(), any(), any(), any(), any());
    }

    private SignalResponse approve() {
        return service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "ship it", null, null));
    }

    @Test
    void approved_revisionOpen_conflictsWithoutClaim() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(1);
        WorkflowRun revision = new WorkflowRun();
        revision.setId(UUID.randomUUID());
        when(storySpecService.openDesignRun(storyId)).thenReturn(Optional.of(revision));

        assertThatThrownBy(this::approve)
                .isInstanceOf(ConflictException.class)
                .hasMessage(
                        "The Story spec is under revision (run " + revision.getId() + "); approve after it completes.");

        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verify(workflowStub, never()).signal(anyString(), any());
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
    }

    @Test
    void approved_versionMoved_becomesRouteWithGuidance() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(3);

        SignalResponse response = approve();

        assertThat(response.outcome()).isEqualTo(SignalResponse.REROUTED);
        JsonNode payload = signalled();
        assertThat(payload.path("decision").asText()).isEqualTo("rereview");
        assertThat(payload.path("attachmentRefs").asText()).contains("human_guidance.md");
        String guidance = "The Story spec moved from v1 to v3 since this Task planned. Read the Revisions entries"
                + " for v2 through v3 in /workspace/in/run_input/story_spec.md and check this change against them."
                + "\n\n## Reviewer's note with the approval\n\nship it";
        verify(uploadService)
                .uploadGateText(
                        eq("acme"), eq(runId), eq(nodeExecId), any(UUID.class), eq("human_guidance.md"), eq(guidance));
        assertThat(payload.path("feedback").asText()).contains(guidance);
        verify(uploadService).overwriteRunInput(runId, "story_spec.md", "# Story spec v3");
        verify(runRepo).setStorySpecVersion(runId, 3);
        verifyNoInteractions(gateFinalize);
    }

    @Test
    void approvalAfterSpecMovedReturnsReroutedWithReason() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        SignalResponse response = approve();

        assertThat(response.outcome()).isEqualTo(SignalResponse.REROUTED);
        assertThat(response.reason()).isEqualTo("The Story spec moved from v1 to v2 since this Task planned.");
    }

    @Test
    void reroutedApprovalKeepsReviewerFeedbackAndAttachments() throws Exception {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        service.signalHumanDecision(
                runId,
                nodeExecId,
                new SignalRequest("approved", "check the retry path", "{\"notes.md\":\"k1\"}", null));

        assertThat(uploadedGuidance()).endsWith("\n\n## Reviewer's note with the approval\n\ncheck the retry path");
        JsonNode refs = objectMapper.readTree(signalled().path("attachmentRefs").asText());
        assertThat(refs.path("human_guidance.md").asText()).isEqualTo("k");
        assertThat(refs.path("notes.md").asText()).isEqualTo("k1");
    }

    @Test
    void reroutedApproval_blankFeedbackAndNoAttachments_sendsOnlyTheStoryGuidance() throws Exception {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "  ", " ", null));

        assertThat(uploadedGuidance()).isEqualTo(RunService.storyVersionGuidance(1, 2));
        assertThat(objectMapper.readTree(signalled().path("attachmentRefs").asText()))
                .isEqualTo(objectMapper.readTree("{\"human_guidance.md\":\"k\"}"));
    }

    @Test
    void reroutedApproval_reviewerAttachmentNamedLikeTheGuidance_neverReplacesIt() throws Exception {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        service.signalHumanDecision(
                runId,
                nodeExecId,
                new SignalRequest("approved", null, "{\"human_guidance.md\":\"theirs\",\"a.md\":\"k2\"}", null));

        JsonNode refs = objectMapper.readTree(signalled().path("attachmentRefs").asText());
        assertThat(refs.path("human_guidance.md").asText()).isEqualTo("k");
        assertThat(refs.path("a.md").asText()).isEqualTo("k2");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {"not json", "[]", "\"x\"", "null", "{\"a.md\":1}", "{\"a.md\":null}", "{\"a.md\":{\"b\":\"c\"}}"
            })
    void reroutedApproval_attachmentRefsThatAreNotFileNamesToKeys_refusedBeforeAnythingIsWritten(String refs) {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "x", refs, null)))
                .isInstanceOf(ValidationException.class);

        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
    }

    @ParameterizedTest
    @ValueSource(
            strings = {"not json", "[]", "\"x\"", "null", "{\"a.md\":1}", "{\"a.md\":null}", "{\"a.md\":{\"b\":\"c\"}}"
            })
    void attachmentRefsThatAreNotFileNamesToKeys_refusedOnAnyDecisionBeforeTheClaim(String refs) {
        stubExec();
        stubRun(PLAIN_GATE, taskId, 1);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "x", refs, null)))
                .isInstanceOfSatisfying(ValidationException.class, e -> assertThat(e.getErrors())
                        .containsExactly("attachmentRefs must be a JSON object of file names to object keys"));

        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verifyNoInteractions(workflowStub);
    }

    @Test
    void attachmentRefsOutsideRunsTree_refusedOnAnyDecisionBeforeTheClaim() {
        NodeExecution exec = stubExec();
        stubRun(PLAIN_GATE, taskId, 1);
        String refs = "{\"a.md\":\"other-org/runs/" + runId + "/gate-attachments/x/a.md\"}";
        when(runStorageScope.contains(runId, "other-org/runs/" + runId + "/gate-attachments/x/a.md"))
                .thenReturn(false);

        assertThatThrownBy(() ->
                        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "x", refs, null)))
                .isInstanceOfSatisfying(ValidationException.class, e -> assertThat(e.getErrors())
                        .containsExactly("attachmentRefs must name objects inside this run's storage"));

        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verifyNoInteractions(workflowStub);
        assertThat(exec.getStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
    }

    @Test
    void reroutedApproval_attachmentRefsOutsideRunsTree_refusedBeforeAnythingIsWritten() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);
        String foreign = "other-org/runs/" + runId + "/gate-attachments/x/a.md";
        when(runStorageScope.contains(runId, foreign)).thenReturn(false);

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId, nodeExecId, new SignalRequest("approved", "x", "{\"a.md\":\"" + foreign + "\"}", null)))
                .isInstanceOfSatisfying(ValidationException.class, e -> assertThat(e.getErrors())
                        .containsExactly("attachmentRefs must name objects inside this run's storage"));

        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
        verifyNoInteractions(workflowStub);
    }

    @ParameterizedTest
    @ValueSource(strings = {"", "  ", "{}", "{\"a.md\":\"k\"}"})
    void attachmentRefsThatAreBlankOrFileNamesToKeys_goThroughOnAPlainApproval(String refs) {
        stubExec();
        stubRun(PLAIN_GATE, taskId, 1);

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "x", refs, null));

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
    }

    @Test
    void twoRerouteAttemptsAtOneGate_writeTheGuidanceToDistinctObjects() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "first", null, null));
        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", "second", null, null));

        ArgumentCaptor<UUID> attempt = ArgumentCaptor.forClass(UUID.class);
        verify(uploadService, times(2))
                .uploadGateText(
                        eq("acme"), eq(runId), eq(nodeExecId), attempt.capture(), eq("human_guidance.md"), anyString());
        assertThat(attempt.getAllValues()).doesNotHaveDuplicates();
        verify(uploadService, never()).uploadGateText(any(), any(), any(), any(), any());
    }

    @Test
    void approved_versionMoved_rerouteFails_keepsThePlannedVersion() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);
        doThrow(new IllegalStateException("temporal down")).when(workflowStub).signal(anyString(), any());

        assertThatThrownBy(this::approve).hasMessageContaining("temporal down");

        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
        verify(nodeExecutionClaimService)
                .compareAndSetStatus(nodeExecId, NodeExecutionStatus.running, NodeExecutionStatus.awaiting_human);
    }

    @Test
    void approved_versionMoved_onAnAsyncGate_reroutesInsteadOfFinalizing() {
        NodeExecution exec = stubExec();
        exec.setFinalizeMode("async");
        stubRun(
                "{\"terminal_decisions\":[\"approved\"],\"merge_pull_requests\":\"squash\","
                        + "\"story_version_recheck\":{\"route\":\"rereview\"}}",
                taskId,
                1);
        currentVersion(2);

        approve();

        verify(gateFinalize, never()).requestApproval(any(), any(), any(), any(), any(), any());
        assertThat(signalled().path("decision").asText()).isEqualTo("rereview");
    }

    @Test
    void approved_sameVersion_proceeds() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 2);
        currentVersion(2);

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
    }

    @Test
    void nonApprovedDecision_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(3);

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("rereview", "look again", null, null));

        assertThat(signalled().path("decision").asText()).isEqualTo("rereview");
        verifyNoInteractions(storySpecService);
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
    }

    @Test
    void gateWithoutConfig_unaffected() {
        stubExec();
        stubRun(PLAIN_GATE, taskId, 1);
        currentVersion(3);

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verifyNoInteractions(storySpecService);
    }

    @Test
    void runWithoutTask_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, null, null);
        currentVersion(3);

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verifyNoInteractions(storySpecService, taskRepo);
    }

    @Test
    void approved_runThatNeverRecordedAVersion_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, null);
        currentVersion(3);

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
    }

    @Test
    void approved_storyWithNoApprovedSpec_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        when(storySpecService.current(storyId)).thenReturn(Optional.empty());

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
    }

    @Test
    void approved_taskThatIsGone_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        when(taskRepo.findById(taskId)).thenReturn(Optional.empty());

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verifyNoInteractions(storySpecService);
    }

    @Test
    void approved_taskWithNoStory_unaffected() {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        when(taskRepo.findById(taskId)).thenReturn(Optional.of(new Task()));

        approve();

        assertThat(signalled().path("decision").asText()).isEqualTo("approved");
        verifyNoInteractions(storySpecService);
    }

    /** The shared table's {@code notPlain} entries, read the same way {@code PlainFileNameTableTest} does. */
    static List<String> nonPlainSample() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        List<String> names = new ArrayList<>();
        try (InputStream in = RunServiceStoryVersionRecheckTest.class.getResourceAsStream("/plain-file-names.json")) {
            mapper.readTree(in).get("notPlain").forEach(node -> names.add(node.asText()));
        }
        return names;
    }

    private String refsFor(String name) throws Exception {
        return objectMapper.writeValueAsString(Map.of(name, "k"));
    }

    @ParameterizedTest
    @MethodSource("nonPlainSample")
    void plainGate_nonPlainAttachmentName_refusedBeforeTheClaim(String name) throws Exception {
        NodeExecution exec = stubExec();
        stubRun(PLAIN_GATE, taskId, 1);

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId, nodeExecId, new SignalRequest("approved", "x", refsFor(name), null)))
                .isInstanceOfSatisfying(ValidationException.class, e -> {
                    assertThat(e.getErrors())
                            .containsExactly("attachmentRefs must name each file by a plain file name");
                    if (!name.isEmpty()) {
                        assertThat(e.getErrors().get(0)).doesNotContain(name);
                    }
                });

        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verifyNoInteractions(workflowStub);
        assertThat(exec.getStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
    }

    @ParameterizedTest
    @MethodSource("nonPlainSample")
    void rerouteApproval_nonPlainAttachmentName_refusedBeforeAnythingIsWritten(String name) throws Exception {
        stubExec();
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        assertThatThrownBy(() -> service.signalHumanDecision(
                        runId, nodeExecId, new SignalRequest("approved", "x", refsFor(name), null)))
                .isInstanceOfSatisfying(ValidationException.class, e -> {
                    assertThat(e.getErrors())
                            .containsExactly("attachmentRefs must name each file by a plain file name");
                    if (!name.isEmpty()) {
                        assertThat(e.getErrors().get(0)).doesNotContain(name);
                    }
                });

        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
        verify(nodeExecutionClaimService, never()).compareAndSetStatus(any(), any(), any());
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
        verifyNoInteractions(workflowStub);
    }

    @Test
    void approved_gateNoLongerAwaiting_versionMoved_writesNothingAndIsRefusedByTheClaim() {
        NodeExecution exec = stubExec();
        exec.setStatus(NodeExecutionStatus.running);
        when(nodeExecutionClaimService.compareAndSetStatus(
                        nodeExecId, NodeExecutionStatus.awaiting_human, NodeExecutionStatus.running))
                .thenReturn(0);
        stubRun(STORY_RECHECK_GATE, taskId, 1);
        currentVersion(2);

        assertThatThrownBy(this::approve).isInstanceOf(GateClaimConflictException.class);

        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
        verifyNoGuidanceUploaded();
        verify(runRepo, never()).setStorySpecVersion(any(), anyInt());
        verify(workflowStub, never()).signal(anyString(), any());
    }
}
