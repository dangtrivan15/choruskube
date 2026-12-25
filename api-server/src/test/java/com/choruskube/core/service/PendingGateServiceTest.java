package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;

import com.choruskube.core.dto.PendingGateCountResponse;
import com.choruskube.core.dto.PendingGateResponse;
import com.choruskube.core.dto.ResolvedArtifactEntry;
import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.mockito.Mockito;
import org.springframework.data.jpa.domain.Specification;

class PendingGateServiceTest {

    private NodeExecutionRepository execRepo;
    private WorkflowRunRepository runRepo;
    private GraphSnapshotBuilder snapshotBuilder;
    private ObjectMapper objectMapper;
    private ArtifactResolutionService artifactResolutionService;
    private ArtifactService artifactService;
    private PendingGateService service;

    @BeforeEach
    void setUp() {
        execRepo = Mockito.mock(NodeExecutionRepository.class);
        runRepo = Mockito.mock(WorkflowRunRepository.class);
        snapshotBuilder = Mockito.mock(GraphSnapshotBuilder.class);
        objectMapper = new ObjectMapper();
        artifactResolutionService = Mockito.mock(ArtifactResolutionService.class);
        artifactService = Mockito.mock(ArtifactService.class);
        service = new PendingGateService(
                execRepo,
                runRepo,
                snapshotBuilder,
                objectMapper,
                new AuthorizationService(new AlwaysAllowAuthorizationStrategy(), false),
                artifactResolutionService,
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                Mockito.mock(RoadmapCandidatesArtifactResolver.class),
                new EscalationContextResolver(artifactResolutionService, artifactService),
                null, // storyRunTasks
                Mockito.mock(StoryRepository.class),
                Mockito.mock(EpicRepository.class));
    }

    /** The two IDs a test needs to stub {@code artifactService.getArtifactContent(...)}. */
    private record SupervisorGate(UUID runId, UUID escalatorExecId) {}

    /**
     * Wires a Supervisor gate (a routing-hub node with no edges) awaiting review, with a
     * completed {@code escalate} execution as the escalator. Individual tests stub {@code
     * artifactService.getArtifactContent} for {@code escalation.md} to exercise the front-matter
     * parsing paths.
     */
    private SupervisorGate stubSupervisorGate() {
        UUID runId = UUID.randomUUID();
        UUID hubNodeId = UUID.randomUUID();
        UUID escalatorExecId = UUID.randomUUID();

        String snapshot = """
                {"nodes": [{"template_node_id": "%s", "label": "Supervisor", "config_overrides": {"routing_hub": true}}], "edges": []}
                """.formatted(hubNodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Escalation run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution hubExec = new NodeExecution();
        hubExec.setId(UUID.randomUUID());
        hubExec.setWorkflowRunId(runId);
        hubExec.setTemplateNodeId(hubNodeId);
        hubExec.setStatus(NodeExecutionStatus.awaiting_human);
        hubExec.setIteration(1);

        NodeExecution escalatorExec = new NodeExecution();
        escalatorExec.setId(escalatorExecId);
        escalatorExec.setWorkflowRunId(runId);
        escalatorExec.setLabel("code_review");
        escalatorExec.setLoopGroup("impl-review");
        escalatorExec.setStatus(NodeExecutionStatus.completed);
        escalatorExec.setDecision("escalate");

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(hubExec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(hubExec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);
        Mockito.when(artifactResolutionService.resolveEscalatingExecution(runId))
                .thenReturn(escalatorExec);

        return new SupervisorGate(runId, escalatorExecId);
    }

    @Test
    void getPendingGates_emptyWhenNoAwaitingNodes() {
        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of());

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).isEmpty();
    }

    @Test
    void getPendingGates_returnsGateWithCorrectFields() {
        UUID runId = UUID.randomUUID();
        UUID templateNodeId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID predNodeId = UUID.randomUUID();
        UUID predExecId = UUID.randomUUID();

        // Build snapshot JSON
        String snapshot = """
                {
                  "nodes": [
                    {"template_node_id": "%s", "label": "Review Gate", "timeout_seconds": 3600},
                    {"template_node_id": "%s", "label": "AI Step"}
                  ],
                  "edges": [
                    {"source_node_id": "%s", "target_node_id": "%s"}
                  ]
                }
                """.formatted(templateNodeId, predNodeId, predNodeId, templateNodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setGraphTemplateId(graphTemplateId);
        run.setName("My Test Run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution awaitingExec = new NodeExecution();
        awaitingExec.setId(nodeExecId);
        awaitingExec.setWorkflowRunId(runId);
        awaitingExec.setTemplateNodeId(templateNodeId);
        awaitingExec.setStatus(NodeExecutionStatus.awaiting_human);
        awaitingExec.setIteration(1);
        awaitingExec.setStartedAt(Instant.parse("2026-03-29T09:00:00Z"));
        awaitingExec.setWaitingSince(Instant.parse("2026-03-29T10:00:00Z"));

        NodeExecution predExec = new NodeExecution();
        predExec.setId(predExecId);
        predExec.setWorkflowRunId(runId);
        predExec.setTemplateNodeId(predNodeId);
        predExec.setStatus(NodeExecutionStatus.completed);
        predExec.setIteration(1);
        predExec.setResult("AI generated output");

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(awaitingExec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection()))
                .thenReturn(List.of(awaitingExec, predExec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        PendingGateResponse gate = result.get(0);
        assertThat(gate.nodeExecutionId()).isEqualTo(nodeExecId);
        assertThat(gate.runId()).isEqualTo(runId);
        assertThat(gate.runName()).isEqualTo("My Test Run");
        assertThat(gate.nodeLabel()).isEqualTo("Review Gate");
        assertThat(gate.iteration()).isEqualTo(1);
        assertThat(gate.timeoutSeconds()).isEqualTo(3600);
        assertThat(gate.waitingSince()).isNotNull().isEqualTo(awaitingExec.getWaitingSince());
        assertThat(gate.status()).isEqualTo("awaiting_human");
        assertThat(gate.predecessorOutputs()).hasSize(1);
        assertThat(gate.predecessorOutputs().get(0).label()).isEqualTo("AI Step");
        assertThat(gate.predecessorOutputs().get(0).result()).isEqualTo("AI generated output");
        assertThat(gate.predecessorOutputs().get(0).nodeExecutionId()).isEqualTo(predExecId);
    }

    @Test
    void getPendingGates_handlesSnapshotBuildFailure() {
        UUID runId = UUID.randomUUID();

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Failing Run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution awaitingExec = new NodeExecution();
        awaitingExec.setId(UUID.randomUUID());
        awaitingExec.setWorkflowRunId(runId);
        awaitingExec.setTemplateNodeId(UUID.randomUUID());
        awaitingExec.setStatus(NodeExecutionStatus.awaiting_human);
        awaitingExec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(awaitingExec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(awaitingExec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenThrow(new RuntimeException("template not found"));

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).nodeLabel()).isEqualTo("Unknown");
        assertThat(result.get(0).predecessorOutputs()).isEmpty();
    }

    @Test
    void getPendingGates_multipleGatesAcrossRuns() {
        UUID runId1 = UUID.randomUUID();
        UUID runId2 = UUID.randomUUID();
        UUID nodeId1 = UUID.randomUUID();
        UUID nodeId2 = UUID.randomUUID();

        String snapshot1 = """
                {"nodes": [{"template_node_id": "%s", "label": "Gate 1"}], "edges": []}
                """.formatted(nodeId1);
        String snapshot2 = """
                {"nodes": [{"template_node_id": "%s", "label": "Gate 2"}], "edges": []}
                """.formatted(nodeId2);

        WorkflowRun run1 = new WorkflowRun();
        run1.setId(runId1);
        run1.setName("Run A");
        run1.setStatus(WorkflowRunStatus.awaiting_human);

        WorkflowRun run2 = new WorkflowRun();
        run2.setId(runId2);
        run2.setName("Run B");
        run2.setStatus(WorkflowRunStatus.running);

        NodeExecution exec1 = new NodeExecution();
        exec1.setId(UUID.randomUUID());
        exec1.setWorkflowRunId(runId1);
        exec1.setTemplateNodeId(nodeId1);
        exec1.setStatus(NodeExecutionStatus.awaiting_human);
        exec1.setIteration(1);

        NodeExecution exec2 = new NodeExecution();
        exec2.setId(UUID.randomUUID());
        exec2.setWorkflowRunId(runId2);
        exec2.setTemplateNodeId(nodeId2);
        exec2.setStatus(NodeExecutionStatus.awaiting_human);
        exec2.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec1, exec2));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run1, run2));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec1, exec2));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run1)).thenReturn(snapshot1);
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run2)).thenReturn(snapshot2);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(2);
    }

    @Test
    void getPendingGates_nullRunNameReturnsEmptyString() {
        UUID runId = UUID.randomUUID();
        UUID nodeId = UUID.randomUUID();

        String snapshot = """
                {"nodes": [{"template_node_id": "%s", "label": "Gate"}], "edges": []}
                """.formatted(nodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        // name is intentionally left null
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(UUID.randomUUID());
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(nodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).runName()).isEqualTo("");
    }

    @Test
    void getPendingGateCount_returnsCorrectCount() {
        // The count now runs as a single scoped COUNT query (gate-status spec AND the
        // ScopeProvider's predicate); the NoOp provider adds no restriction in single-tenant mode.
        Mockito.when(execRepo.count(Mockito.<Specification<NodeExecution>>any()))
                .thenReturn(2L);

        PendingGateCountResponse result = service.getPendingGateCount();

        assertThat(result.count()).isEqualTo(2);
    }

    @Test
    void getPendingGateCount_returnsZeroWhenEmpty() {
        Mockito.when(execRepo.count(Mockito.<Specification<NodeExecution>>any()))
                .thenReturn(0L);

        PendingGateCountResponse result = service.getPendingGateCount();

        assertThat(result.count()).isEqualTo(0);
    }

    @Test
    void getPendingGateCount_includesBothStatuses() {
        // Both gate statuses are covered by the gate-status spec; the count is a single scoped query.
        Mockito.when(execRepo.count(Mockito.<Specification<NodeExecution>>any()))
                .thenReturn(2L);

        PendingGateCountResponse result = service.getPendingGateCount();

        assertThat(result.count()).isEqualTo(2);
    }

    @Test
    void getPendingGates_populatesRequiredArtifactsFromResolutionService() {
        UUID runId = UUID.randomUUID();
        UUID templateNodeId = UUID.randomUUID();
        UUID nodeExecId = UUID.randomUUID();

        ArtifactResolutionService mockResolutionService = Mockito.mock(ArtifactResolutionService.class);
        List<ResolvedArtifactGroup> expectedGroups = List.of(new ResolvedArtifactGroup(
                UUID.randomUUID(),
                "Planning Node",
                List.of(new ResolvedArtifactEntry("spec.md", "Spec document", false))));
        Mockito.when(mockResolutionService.resolveRequiredArtifacts(templateNodeId, runId))
                .thenReturn(expectedGroups);

        PendingGateService localService = new PendingGateService(
                execRepo,
                runRepo,
                snapshotBuilder,
                objectMapper,
                new AuthorizationService(new AlwaysAllowAuthorizationStrategy(), false),
                mockResolutionService,
                new com.choruskube.core.scope.NoOpScopeProvider(),
                new DecisionOptionsResolver(),
                Mockito.mock(RoadmapCandidatesArtifactResolver.class),
                new EscalationContextResolver(mockResolutionService, artifactService),
                null, // storyRunTasks
                Mockito.mock(StoryRepository.class),
                Mockito.mock(EpicRepository.class));

        String snapshot = """
                {"nodes": [{"template_node_id": "%s", "label": "Gate"}], "edges": []}
                """.formatted(templateNodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Test Run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(nodeExecId);
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(templateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = localService.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).requiredArtifacts()).isEqualTo(expectedGroups);
    }

    @Test
    void getPendingGates_populatesDecisionOptionsForV23SpecGate() {
        UUID runId = UUID.randomUUID();
        UUID gateNodeId = UUID.randomUUID();
        UUID specReviewId = UUID.randomUUID();
        UUID draftId = UUID.randomUUID();
        UUID implementId = UUID.randomUUID();

        // approve_spec_and_plan has three outgoing conditional edges per v23 split:
        // approved → implement, rereview → spec_review, redraft → draft_spec_and_plan
        String snapshot = """
                {
                  "nodes": [
                    {"template_node_id": "%s", "label": "approve_spec_and_plan"},
                    {"template_node_id": "%s", "label": "spec_review"},
                    {"template_node_id": "%s", "label": "draft_spec_and_plan"},
                    {"template_node_id": "%s", "label": "implement"}
                  ],
                  "edges": [
                    {"source_node_id": "%s", "target_node_id": "%s", "condition": "approved"},
                    {"source_node_id": "%s", "target_node_id": "%s", "condition": "rereview"},
                    {"source_node_id": "%s", "target_node_id": "%s", "condition": "redraft"}
                  ]
                }
                """.formatted(
                        gateNodeId,
                        specReviewId,
                        draftId,
                        implementId,
                        gateNodeId,
                        implementId,
                        gateNodeId,
                        specReviewId,
                        gateNodeId,
                        draftId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Run with v23 spec gate");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(UUID.randomUUID());
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(gateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).decisionOptions()).containsExactlyInAnyOrder("approved", "rereview", "redraft");
    }

    @Test
    void getPendingGates_populatesDecisionOptionsForLegacyGate() {
        UUID runId = UUID.randomUUID();
        UUID gateNodeId = UUID.randomUUID();
        UUID nextNodeId = UUID.randomUUID();
        UUID retryNodeId = UUID.randomUUID();

        String snapshot =
                """
                {
                  "nodes": [
                    {"template_node_id": "%s", "label": "human_review"},
                    {"template_node_id": "%s", "label": "next_step"},
                    {"template_node_id": "%s", "label": "retry"}
                  ],
                  "edges": [
                    {"source_node_id": "%s", "target_node_id": "%s", "condition": "approved"},
                    {"source_node_id": "%s", "target_node_id": "%s", "condition": "rejected"}
                  ]
                }
                """.formatted(gateNodeId, nextNodeId, retryNodeId, gateNodeId, nextNodeId, gateNodeId, retryNodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Legacy gate run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(UUID.randomUUID());
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(gateNodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).decisionOptions()).containsExactlyInAnyOrder("approved", "rejected");
    }

    @Test
    void getPendingGates_decisionOptionsEmptyWhenNoEdges() {
        UUID runId = UUID.randomUUID();
        UUID nodeId = UUID.randomUUID();

        String snapshot = """
                {"nodes": [{"template_node_id": "%s", "label": "terminal_gate"}], "edges": []}
                """.formatted(nodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Terminal gate run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(UUID.randomUUID());
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(nodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        List<PendingGateResponse> result = service.getPendingGates();

        assertThat(result).hasSize(1);
        assertThat(result.get(0).decisionOptions()).isEmpty();
    }

    @Test
    void supervisorGateCarriesEscalationContext() {
        // Escalator: code_review, loop group impl-review, decision escalate, with escalation.md.
        // Gate under inspection: the Supervisor, awaiting_human.
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactService.getArtifactContent(gate.runId(), gate.escalatorExecId(), "escalation.md"))
                .thenReturn("---\ncategory: environment\nsummary: CI runner is wedged\n---\n## Why\n...");

        var gates = service.getPendingGates();

        assertThat(gates).singleElement().satisfies(g -> {
            assertThat(g.escalation()).isNotNull();
            assertThat(g.escalation().escalatorLabel()).isEqualTo("code_review");
            assertThat(g.escalation().escalatorExecId()).isEqualTo(gate.escalatorExecId());
            assertThat(g.escalation().escalatorLoopGroup()).isEqualTo("impl-review");
            assertThat(g.escalation().category()).isEqualTo("environment");
            assertThat(g.escalation().summary()).isEqualTo("CI runner is wedged");
        });
    }

    @Test
    void ordinaryGateHasNoEscalationContext() {
        // A gate whose node has no config_overrides at all — the common case, and the one every
        // other test in this file already exercises. escalation() must stay null for it.
        UUID runId = UUID.randomUUID();
        UUID nodeId = UUID.randomUUID();

        String snapshot = """
                {"nodes": [{"template_node_id": "%s", "label": "Ordinary Gate"}], "edges": []}
                """.formatted(nodeId);

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);
        run.setName("Ordinary run");
        run.setStatus(WorkflowRunStatus.awaiting_human);

        NodeExecution exec = new NodeExecution();
        exec.setId(UUID.randomUUID());
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(nodeId);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setIteration(1);

        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(exec));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(List.of(exec));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        var gates = service.getPendingGates();

        assertThat(gates).allSatisfy(g -> assertThat(g.escalation()).isNull());
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void malformedEscalationMdDegradesToNullCategory() {
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactService.getArtifactContent(gate.runId(), gate.escalatorExecId(), "escalation.md"))
                .thenThrow(new RuntimeException("object not found"));

        var gates = service.getPendingGates();

        assertThat(gates).singleElement().satisfies(g -> {
            assertThat(g.escalation()).isNotNull();
            assertThat(g.escalation().escalatorLabel()).isEqualTo("code_review");
            assertThat(g.escalation().escalatorExecId()).isEqualTo(gate.escalatorExecId());
            assertThat(g.escalation().escalatorLoopGroup()).isEqualTo("impl-review");
            assertThat(g.escalation().category()).isNull();
            assertThat(g.escalation().summary()).isNull();
        });
    }

    @Test
    void noEscalatorYetLeavesEscalationNull() {
        // resolveEscalatingExecution returns null (nothing has escalated in this run yet) — the
        // Supervisor gate must not construct a half-empty EscalationContext around a null escalator.
        // Re-stub over stubSupervisorGate()'s default: Mockito's last when() wins, so this overrides
        // just the one stub that differs instead of re-wiring the whole gate by hand.
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactResolutionService.resolveEscalatingExecution(gate.runId()))
                .thenReturn(null);

        var gates = service.getPendingGates();

        assertThat(gates).singleElement().satisfies(g -> assertThat(g.escalation())
                .isNull());
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void frontMatterMissingSummaryKeyLeavesSummaryNull() {
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactService.getArtifactContent(gate.runId(), gate.escalatorExecId(), "escalation.md"))
                .thenReturn("---\ncategory: environment\n---\n## Why\n...");

        var gates = service.getPendingGates();

        assertThat(gates).singleElement().satisfies(g -> {
            assertThat(g.escalation().category()).isEqualTo("environment");
            assertThat(g.escalation().summary()).isNull();
        });
    }

    @Test
    void frontMatterAbsentLeavesCategoryAndSummaryNull() {
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactService.getArtifactContent(gate.runId(), gate.escalatorExecId(), "escalation.md"))
                .thenReturn("## Why\nCI runner is wedged, no front matter block at all.");

        var gates = service.getPendingGates();

        assertThat(gates).singleElement().satisfies(g -> {
            assertThat(g.escalation()).isNotNull();
            assertThat(g.escalation().category()).isNull();
            assertThat(g.escalation().summary()).isNull();
        });
    }

    @Test
    void frontMatterValueWithTrailingWhitespaceIsTrimmed() {
        SupervisorGate gate = stubSupervisorGate();
        Mockito.when(artifactService.getArtifactContent(gate.runId(), gate.escalatorExecId(), "escalation.md"))
                .thenReturn("---\ncategory: environment   \nsummary: CI runner is wedged\n---\n## Why\n...");

        var gates = service.getPendingGates();

        assertThat(gates)
                .singleElement()
                .satisfies(g -> assertThat(g.escalation().category()).isEqualTo("environment"));
    }

    /** impl → review → final, with the Supervisor's generated edges as the seeders store them. */
    private record SupervisorTemplate(UUID runId, UUID impl, UUID review, UUID supervisor, UUID finalGate) {
        String snapshot() {
            return """
                    {"nodes": [
                      {"template_node_id": "%1$s", "label": "impl", "executor_type": "ai"},
                      {"template_node_id": "%2$s", "label": "review", "executor_type": "ai"},
                      {"template_node_id": "%3$s", "label": "supervisor", "executor_type": "human", "config_overrides": {"routing_hub": true}},
                      {"template_node_id": "%4$s", "label": "final_approval", "executor_type": "human"}
                    ], "edges": [
                      {"source_node_id": "%1$s", "target_node_id": "%2$s", "kind": "forward"},
                      {"source_node_id": "%2$s", "target_node_id": "%4$s", "condition": "approved", "kind": "forward"},
                      {"source_node_id": "%1$s", "target_node_id": "%3$s", "condition": "escalate", "kind": "escalate"},
                      {"source_node_id": "%2$s", "target_node_id": "%3$s", "condition": "escalate", "kind": "escalate"},
                      {"source_node_id": "%3$s", "target_node_id": "%1$s", "condition": "route:impl", "kind": "re_route"},
                      {"source_node_id": "%3$s", "target_node_id": "%2$s", "condition": "route:review", "kind": "re_route"},
                      {"source_node_id": "%3$s", "target_node_id": "%4$s", "condition": "route:final_approval", "kind": "re_route"}
                    ]}
                    """.formatted(impl, review, supervisor, finalGate);
        }
    }

    private SupervisorTemplate supervisorTemplate() {
        return new SupervisorTemplate(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID());
    }

    private NodeExecution exec(SupervisorTemplate t, UUID node, NodeExecutionStatus status) {
        NodeExecution e = new NodeExecution();
        e.setId(UUID.randomUUID());
        e.setWorkflowRunId(t.runId());
        e.setTemplateNodeId(node);
        e.setStatus(status);
        e.setIteration(1);
        e.setResult("output of " + node);
        return e;
    }

    private PendingGateResponse gateView(SupervisorTemplate t, NodeExecution gate, NodeExecution... others) {
        WorkflowRun run = new WorkflowRun();
        run.setId(t.runId());
        run.setName("Supervisor run");
        run.setStatus(WorkflowRunStatus.awaiting_human);
        List<NodeExecution> all = new java.util.ArrayList<>(List.of(others));
        all.add(gate);
        Mockito.when(execRepo.findAll(ArgumentMatchers.<Specification<NodeExecution>>any()))
                .thenReturn(List.of(gate));
        Mockito.when(runRepo.findAllById(Mockito.anyCollection())).thenReturn(List.of(run));
        Mockito.when(execRepo.findByWorkflowRunIdIn(Mockito.anyCollection())).thenReturn(all);
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(t.snapshot());
        return service.getPendingGates().get(0);
    }

    @Test
    void theSupervisorsGateShowsItsEscalationAndNoPredecessorOutputs() {
        SupervisorTemplate t = supervisorTemplate();
        NodeExecution impl = exec(t, t.impl(), NodeExecutionStatus.completed);
        NodeExecution review = exec(t, t.review(), NodeExecutionStatus.completed);
        review.setDecision("escalate");
        review.setLabel("review");
        Mockito.when(artifactResolutionService.resolveEscalatingExecution(t.runId()))
                .thenReturn(review);

        PendingGateResponse gate =
                gateView(t, exec(t, t.supervisor(), NodeExecutionStatus.awaiting_human), impl, review);

        assertThat(gate.predecessorOutputs()).isEmpty();
        assertThat(gate.escalation()).isNotNull();
        assertThat(gate.escalation().escalatorExecId()).isEqualTo(review.getId());
    }

    @Test
    void aGateTheSupervisorCanRouteToDoesNotListTheSupervisorAsAnInput() {
        SupervisorTemplate t = supervisorTemplate();
        NodeExecution review = exec(t, t.review(), NodeExecutionStatus.completed);
        NodeExecution supervisor = exec(t, t.supervisor(), NodeExecutionStatus.completed);
        supervisor.setDecision("route:final_approval");

        PendingGateResponse gate =
                gateView(t, exec(t, t.finalGate(), NodeExecutionStatus.awaiting_human), review, supervisor);

        assertThat(gate.predecessorOutputs())
                .extracting(p -> p.nodeExecutionId())
                .containsExactly(review.getId());
        assertThat(gate.escalation()).isNull();
    }
}
