package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.CandidateEpicProposal;
import com.choruskube.core.dto.CandidateStoryProposal;
import com.choruskube.core.dto.CandidateTaskProposal;
import com.choruskube.core.dto.MaterializationSummary;
import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.RoadmapMaterializeMode;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowStub;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * Covers the deterministic-materialization contract directly on {@link
 * RunService#prepareMaterialization} and {@link RunService#materializeForWorker}: a reviewed
 * breakdown is materialized via {@link RoadmapCandidateMaterializer} and produces the expected
 * result note, a structural violation is rejected before anything is materialized, and an empty or
 * missing document resolves to a fixed note without ever calling the materializer. The gate's
 * approve-time dispatch — whether a decision reaches these methods at all, and whether it resolves
 * an edited or an analyzer-produced document first — is {@code RunService.signalHumanDecision}'s
 * own concern and is covered by {@code RunServiceAsyncGateTest} instead; {@link
 * #rejectedDecision_neverMaterializes} and {@link #approvedDecisionOnNodeWithoutMaterializeMarker_neverMaterializes}
 * keep the two cases here that never hand the approval to {@link GateFinalizeService}, the only
 * path to the materializer.
 */
@ExtendWith(MockitoExtension.class)
class RunServiceRoadmapMaterializationTest {

    @Mock
    private WorkflowRunRepository runRepo;

    @Mock
    private GateFinalizeService gateFinalize;

    @Mock
    private NodeExecutionRepository execRepo;

    @Mock
    private TemplateEdgeRepository edgeRepo;

    @Mock
    private GraphSnapshotBuilder snapshotBuilder;

    @Mock
    private WorkflowClient workflowClient;

    @Mock
    private GraphTemplateRepository graphTemplateRepo;

    @Mock
    private TemplateNodeRepository templateNodeRepo;

    @Mock
    private GraphValidationService validationService;

    @Mock
    private ExecutionLogRepository executionLogRepo;

    @Mock
    private RunEventPublisher eventPublisher;

    @Mock
    private GitRepoRepository gitRepoRepo;

    @Mock
    private WorkflowStub workflowStub;

    @Mock
    private RoadmapCandidateMaterializer roadmapCandidateMaterializer;

    @Mock
    private RoadmapCandidatesArtifactResolver roadmapCandidatesArtifactResolver;

    @Mock
    private NodeExecutionClaimService nodeExecutionClaimService;

    @Mock
    private WorkflowClientRegistry workflowClients;

    @Mock
    private RoadmapProposalValidator roadmapProposalValidator;

    private RunService service;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private final UUID runId = UUID.randomUUID();
    private final UUID nodeExecId = UUID.randomUUID();
    private final UUID templateNodeId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        lenient().when(workflowClients.clientFor(any())).thenReturn(workflowClient);
        lenient()
                .when(roadmapProposalValidator.validate(any(), any(), any(), any()))
                .thenReturn(List.of());
        lenient()
                .when(roadmapProposalValidator.summarize(any()))
                .thenReturn(new RoadmapProposalValidator.Summary(1, 1, 1, 0, 0));
        service = new RunService(
                runRepo,
                execRepo,
                edgeRepo,
                snapshotBuilder,
                graphTemplateRepo,
                templateNodeRepo,
                validationService,
                executionLogRepo,
                objectMapper,
                eventPublisher,
                gitRepoRepo,
                new AuthorizationService(new AlwaysAllowAuthorizationStrategy(), false),
                Optional.empty(), // quotaService
                null, // placements
                workflowClients,
                null,
                null,
                null,
                org.mockito.Mockito.mock(RunStorageScope.class),
                null,
                null,
                null,
                null,
                null,
                null,
                null, // storyRepo
                null, // epicRepo
                null,
                null,
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                roadmapCandidateMaterializer,
                roadmapCandidatesArtifactResolver,
                nodeExecutionClaimService,
                null, // escalationContextResolver - unused (escalation not exercised)
                roadmapProposalValidator,
                null, // taskSettlement
                org.mockito.Mockito.mock(GateRecheckService.class),
                gateFinalize,
                null, // runtimeCatalog
                null, // runtimeCapabilityPreflight
                null, // storyRunTasks
                GateDecisionClaimServices.over(nodeExecutionClaimService),
                null);
    }

    private NodeExecution stubExec() {
        NodeExecution exec = new NodeExecution();
        exec.setId(nodeExecId);
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(templateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setGraphVersion(1);
        when(execRepo.findById(nodeExecId)).thenReturn(Optional.of(exec));
        lenient()
                .when(nodeExecutionClaimService.compareAndSetStatus(any(), any(), any()))
                .thenReturn(1);
        return exec;
    }

    private WorkflowRun stubRun(String nodeConfigOverridesJson) {
        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("test-workflow-id");
        when(runRepo.findById(runId)).thenReturn(Optional.of(run));

        String configOverridesField =
                nodeConfigOverridesJson == null ? "" : ",\"config_overrides\":" + nodeConfigOverridesJson;
        String snapshot = """
                {"nodes":[{"template_node_id":"%s","label":"roadmap_human_gate","executor_type":"human","timeout_seconds":86400%s}],
                 "edges":[{"source_node_id":"%s","target_node_id":"%s","condition":"rejected"},
                  {"source_node_id":"%s","target_node_id":"%s","condition":"approved","kind":"end"}]}""".formatted(
                        templateNodeId,
                        configOverridesField,
                        templateNodeId,
                        UUID.randomUUID(),
                        templateNodeId,
                        UUID.randomUUID());
        when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);
        lenient()
                .when(workflowClient.newUntypedWorkflowStub("test-workflow-id"))
                .thenReturn(workflowStub);
        return run;
    }

    private static final String MATERIALIZE_GATE_CONFIG = "{\"materialize\":\"roadmap_candidates\"}";

    private static RoadmapCandidatesDocument sampleCandidates() {
        return new RoadmapCandidatesDocument(
                null,
                List.of(new CandidateEpicProposal(
                        "Bulk Import",
                        "desc",
                        "why",
                        List.of("repo-a"),
                        "High",
                        List.of(new CandidateStoryProposal(
                                "Story 1",
                                "s-desc",
                                List.of(new CandidateTaskProposal("Task 1", "t-desc", null, null, null, null)),
                                null,
                                null,
                                null)),
                        null,
                        null,
                        null)),
                null);
    }

    @Test
    void prepareMaterialization_runnablePlan_materializesEditedCandidates() {
        RoadmapCandidatesDocument edited = sampleCandidates();
        when(roadmapCandidateMaterializer.materialize(
                        eq(runId), eq(edited), eq(RoadmapMaterializeMode.roadmap_candidates)))
                .thenReturn(new MaterializationSummary(
                        List.of(UUID.randomUUID()), List.of(), List.of(), List.of(), 0, List.of()));

        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_candidates, edited);
        assertThat(plan.runnable()).isTrue();
        service.materializeForWorker(runId, plan);

        verify(roadmapCandidateMaterializer).materialize(runId, edited, RoadmapMaterializeMode.roadmap_candidates);
    }

    @Test
    void materializeForWorker_surfacesPerCandidateFailures() {
        CandidateEpicProposal good = sampleCandidates().epics().get(0);
        CandidateEpicProposal malformed =
                new CandidateEpicProposal(null, null, null, null, null, null, null, null, UUID.randomUUID());
        RoadmapCandidatesDocument edited = new RoadmapCandidatesDocument(null, List.of(good, malformed), null);

        // The materializer itself owns per-candidate best-effort behavior (see
        // DefaultRoadmapCandidateMaterializer) — materializeForWorker just needs to pass the full
        // document through and surface whatever summary comes back, unconditionally.
        when(roadmapCandidateMaterializer.materialize(runId, edited, RoadmapMaterializeMode.roadmap_candidates))
                .thenReturn(new MaterializationSummary(
                        List.of(UUID.randomUUID()),
                        List.of(),
                        List.of(),
                        List.of(),
                        0,
                        List.of("Failed to materialize candidate Epic 'null': boom")));

        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_candidates, edited);
        String note = service.materializeForWorker(runId, plan).note();

        verify(roadmapCandidateMaterializer).materialize(runId, edited, RoadmapMaterializeMode.roadmap_candidates);
        assertThat(note).contains("Skipped: Failed to materialize candidate Epic 'null': boom");
    }

    @Test
    void prepareMaterialization_roadmapCandidatesMode_emptyDocumentIsStillRunnable() {
        // An empty, non-null document (every candidate explicitly cleared) is not the "nothing
        // submitted" case below — roadmap_candidates mode hands it to the materializer as-is.
        RoadmapCandidatesDocument empty = new RoadmapCandidatesDocument(List.of(), List.of(), List.of());
        when(roadmapCandidateMaterializer.materialize(runId, empty, RoadmapMaterializeMode.roadmap_candidates))
                .thenReturn(new MaterializationSummary(List.of(), List.of(), List.of(), List.of(), 0, List.of()));

        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_candidates, empty);

        assertThat(plan.runnable()).isTrue();
        service.materializeForWorker(runId, plan);
        verify(roadmapCandidateMaterializer).materialize(runId, empty, RoadmapMaterializeMode.roadmap_candidates);
    }

    @Test
    void prepareMaterialization_structuralViolation_throwsBeforeMaterializing() {
        RoadmapCandidatesDocument edited = sampleCandidates();
        when(roadmapProposalValidator.validate(
                        runId,
                        edited,
                        RoadmapMaterializeMode.roadmap_candidates,
                        RoadmapProposalValidator.Strictness.GATE))
                .thenReturn(List.of("epics[0]: a new epic needs at least one story"));

        assertThatThrownBy(
                        () -> service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_candidates, edited))
                .isInstanceOf(ValidationException.class);

        verifyNoInteractions(roadmapCandidateMaterializer);
    }

    @Test
    void prepareMaterialization_extensionMode_nothingToCreate_skipsMaterializer() {
        RoadmapCandidatesDocument empty = new RoadmapCandidatesDocument(List.of(), List.of(), List.of());
        when(roadmapProposalValidator.summarize(empty)).thenReturn(new RoadmapProposalValidator.Summary(0, 0, 0, 0, 0));

        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_extension, empty);

        assertThat(plan.runnable()).isFalse();
        assertThat(plan.fixedNote()).isEqualTo("Roadmap proposal: nothing to create");
        verifyNoInteractions(roadmapCandidateMaterializer);
    }

    @Test
    void extensionMode_createsItems_notesExtensionApproved() {
        RoadmapCandidatesDocument edited = sampleCandidates();
        when(roadmapProposalValidator.summarize(edited))
                .thenReturn(new RoadmapProposalValidator.Summary(0, 1, 1, 1, 0));
        when(roadmapCandidateMaterializer.materialize(runId, edited, RoadmapMaterializeMode.roadmap_extension))
                .thenReturn(new MaterializationSummary(
                        List.of(), List.of(UUID.randomUUID()), List.of(UUID.randomUUID()), List.of(), 0, List.of()));

        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_extension, edited);
        assertThat(plan.runnable()).isTrue();
        String note = service.materializeForWorker(runId, plan).note();

        assertThat(note)
                .contains("Roadmap extension approved: created 0 Epics, 1 Stories, 1 Tasks and 0 dependency edges");
    }

    @Test
    void prepareMaterialization_roadmapCandidatesMode_nullSource_notesSkippedWithoutError() {
        // RoadmapCandidatesArtifactResolver degrades to null (never throws) when the candidate
        // breakdown artifact is missing or malformed — the gap must be visible in the note rather
        // than silently materializing nothing.
        RunService.MaterializationPlan plan =
                service.prepareMaterialization(runId, RoadmapMaterializeMode.roadmap_candidates, null);

        assertThat(plan.runnable()).isFalse();
        assertThat(plan.fixedNote())
                .isEqualTo("Materialization skipped: no candidate breakdown was found for this run");
        verifyNoInteractions(roadmapCandidateMaterializer);
    }

    @Test
    void rejectedDecision_neverMaterializes() {
        stubExec();
        stubRun(MATERIALIZE_GATE_CONFIG);

        service.signalHumanDecision(
                runId, nodeExecId, new SignalRequest("rejected", "Split the first Epic", null, sampleCandidates()));

        verifyNoInteractions(gateFinalize);
        verifyNoInteractions(roadmapCandidateMaterializer);
        verifyNoInteractions(roadmapCandidatesArtifactResolver);
    }

    @Test
    void approvedDecisionOnNodeWithoutMaterializeMarker_neverMaterializes() {
        stubExec();
        // an approved edge (so "approved" validates) but no "materialize" key —
        // cross-template leakage regression: a shared decision string must not trigger
        // materialization on a node that isn't configured for it.
        stubRun("{}");

        service.signalHumanDecision(runId, nodeExecId, new SignalRequest("approved", null, null, sampleCandidates()));

        verifyNoInteractions(gateFinalize);
        verifyNoInteractions(roadmapCandidateMaterializer);
        verifyNoInteractions(roadmapCandidatesArtifactResolver);
    }
}
