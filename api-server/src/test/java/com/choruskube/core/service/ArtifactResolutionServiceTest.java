package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.choruskube.core.dto.InputArtifactManifest;
import com.choruskube.core.dto.ResolvedArtifactGroup;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.ReviewerType;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.slf4j.LoggerFactory;

class ArtifactResolutionServiceTest {

    private TemplateNodeRepository templateNodeRepo;
    private NodeExecutionRepository nodeExecutionRepo;
    private WorkflowRunRepository workflowRunRepo;
    private GraphSnapshotBuilder snapshotBuilder;
    private ArtifactService artifactService;
    private ArtifactResolutionService service;

    @BeforeEach
    void setUp() {
        templateNodeRepo = Mockito.mock(TemplateNodeRepository.class);
        nodeExecutionRepo = Mockito.mock(NodeExecutionRepository.class);
        workflowRunRepo = Mockito.mock(WorkflowRunRepository.class);
        snapshotBuilder = Mockito.mock(GraphSnapshotBuilder.class);
        artifactService = Mockito.mock(ArtifactService.class);
        service = new ArtifactResolutionService(
                templateNodeRepo,
                nodeExecutionRepo,
                workflowRunRepo,
                snapshotBuilder,
                new ObjectMapper(),
                new DecisionOptionsResolver(),
                artifactService);
    }

    @Test
    void resolveRequiredArtifacts_returnsNullWhenTemplateNodeNotFound() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.empty());

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNull();
    }

    @Test
    void resolveRequiredArtifacts_returnsNullWhenRequiredInputArtifactsIsNull() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        // requiredInputArtifacts is null (not set)

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNull();
    }

    @Test
    void resolveRequiredArtifacts_returnsGroupsWithResolvedExecutionId() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID sourceTemplateNodeId = UUID.randomUUID();
        UUID completedExecId = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft-output\",\"description\":\"Mock draft artifact\"}]}]");

        TemplateNode draftNode = new TemplateNode();
        draftNode.setId(sourceTemplateNodeId);
        draftNode.setGraphTemplateId(graphTemplateId);
        draftNode.setLabel("draft");

        NodeExecution completedExec = new NodeExecution();
        completedExec.setId(completedExecId);
        completedExec.setWorkflowRunId(runId);
        completedExec.setTemplateNodeId(sourceTemplateNodeId);
        completedExec.setStatus(NodeExecutionStatus.completed);
        completedExec.setIteration(1);

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));
        Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId)).thenReturn(List.of(gateNode, draftNode));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(completedExec));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNotNull().hasSize(1);
        ResolvedArtifactGroup group = result.get(0);
        assertThat(group.nodeLabel()).isEqualTo("draft");
        assertThat(group.nodeExecutionId()).isEqualTo(completedExecId);
        assertThat(group.artifacts()).hasSize(1);
        assertThat(group.artifacts().get(0).name()).isEqualTo("draft-output");
        assertThat(group.artifacts().get(0).description()).isEqualTo("Mock draft artifact");
    }

    @Test
    void resolveRequiredArtifacts_returnsNullExecutionIdWhenNoPredecessorExecution() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID sourceTemplateNodeId = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft-output\",\"description\":\"Mock draft artifact\"}]}]");

        TemplateNode draftNode = new TemplateNode();
        draftNode.setId(sourceTemplateNodeId);
        draftNode.setGraphTemplateId(graphTemplateId);
        draftNode.setLabel("draft");

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));
        Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId)).thenReturn(List.of(gateNode, draftNode));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of());

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNotNull().hasSize(1);
        ResolvedArtifactGroup group = result.get(0);
        assertThat(group.nodeLabel()).isEqualTo("draft");
        assertThat(group.nodeExecutionId()).isNull();
        assertThat(group.artifacts()).hasSize(1);
    }

    @Test
    void resolveRequiredArtifacts_returnsNullWhenRequiredInputArtifactsIsNotArray() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setRequiredInputArtifacts("{\"not\": \"an array\"}");

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNull();
    }

    @Test
    void resolveRequiredArtifacts_skipsGroupsWithNullLabel() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        // One group has null label (no template_node_label key), one is valid
        gateNode.setRequiredInputArtifacts(
                "[{\"artifacts\":[{\"name\":\"missing.md\",\"description\":\"skipped\"}]},"
                        + "{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft-output\",\"description\":\"ok\"}]}]");

        UUID draftNodeId = UUID.randomUUID();
        TemplateNode draftNode = new TemplateNode();
        draftNode.setId(draftNodeId);
        draftNode.setGraphTemplateId(graphTemplateId);
        draftNode.setLabel("draft");

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));
        Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId)).thenReturn(List.of(gateNode, draftNode));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of());

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        // Only the valid group should be present
        assertThat(result).isNotNull().hasSize(1);
        assertThat(result.get(0).nodeLabel()).isEqualTo("draft");
    }

    @Test
    void resolveRequiredArtifacts_multipleGroups_allResolved() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID srcNodeId1 = UUID.randomUUID();
        UUID srcNodeId2 = UUID.randomUUID();
        UUID execId1 = UUID.randomUUID();
        UUID execId2 = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft.md\",\"description\":\"d\"}]},"
                        + "{\"template_node_label\":\"review\",\"artifacts\":[{\"name\":\"review.md\",\"description\":\"r\"}]}]");

        TemplateNode srcNode1 = new TemplateNode();
        srcNode1.setId(srcNodeId1);
        srcNode1.setGraphTemplateId(graphTemplateId);
        srcNode1.setLabel("draft");

        TemplateNode srcNode2 = new TemplateNode();
        srcNode2.setId(srcNodeId2);
        srcNode2.setGraphTemplateId(graphTemplateId);
        srcNode2.setLabel("review");

        NodeExecution exec1 = new NodeExecution();
        exec1.setId(execId1);
        exec1.setTemplateNodeId(srcNodeId1);
        exec1.setStatus(NodeExecutionStatus.completed);
        exec1.setIteration(1);

        NodeExecution exec2 = new NodeExecution();
        exec2.setId(execId2);
        exec2.setTemplateNodeId(srcNodeId2);
        exec2.setStatus(NodeExecutionStatus.completed);
        exec2.setIteration(1);

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));
        Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId))
                .thenReturn(List.of(gateNode, srcNode1, srcNode2));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(exec1, exec2));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNotNull().hasSize(2);
        assertThat(result.get(0).nodeExecutionId()).isEqualTo(execId1);
        assertThat(result.get(1).nodeExecutionId()).isEqualTo(execId2);
    }

    @Test
    void resolveRequiredArtifacts_highestIterationSelected() {
        UUID templateNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID srcNodeId = UUID.randomUUID();
        UUID exec1Id = UUID.randomUUID();
        UUID exec2Id = UUID.randomUUID();

        TemplateNode gateNode = new TemplateNode();
        gateNode.setId(templateNodeId);
        gateNode.setGraphTemplateId(graphTemplateId);
        gateNode.setLabel("review_gate");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft.md\",\"description\":\"d\"}]}]");

        TemplateNode srcNode = new TemplateNode();
        srcNode.setId(srcNodeId);
        srcNode.setGraphTemplateId(graphTemplateId);
        srcNode.setLabel("draft");

        NodeExecution exec1 = new NodeExecution();
        exec1.setId(exec1Id);
        exec1.setTemplateNodeId(srcNodeId);
        exec1.setStatus(NodeExecutionStatus.completed);
        exec1.setIteration(1);

        NodeExecution exec2 = new NodeExecution();
        exec2.setId(exec2Id);
        exec2.setTemplateNodeId(srcNodeId);
        exec2.setStatus(NodeExecutionStatus.completed);
        exec2.setIteration(3); // higher iteration

        Mockito.when(templateNodeRepo.findById(templateNodeId)).thenReturn(Optional.of(gateNode));
        Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId)).thenReturn(List.of(gateNode, srcNode));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(exec1, exec2));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(templateNodeId, runId);

        assertThat(result).isNotNull().hasSize(1);
        // Should select exec2 (higher iteration)
        assertThat(result.get(0).nodeExecutionId()).isEqualTo(exec2Id);
    }

    // --- resolveRequiredArtifacts: Supervisor (routing hub) inbound arm ---

    @Test
    void resolveRequiredArtifacts_supervisorResolvesEscalatorsEscalationMd() {
        UUID hubNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();
        UUID codeReviewNodeId = UUID.randomUUID();
        UUID escalatorExecId = UUID.randomUUID();

        // Supervisor template node declares no required_input_artifacts at all — it is
        // template-agnostic.
        TemplateNode hub = new TemplateNode();
        hub.setId(hubNodeId);
        hub.setGraphTemplateId(graphTemplateId);
        hub.setLabel("supervisor");
        hub.setConfigOverrides("{\"routing_hub\": true}");

        NodeExecution escalator = new NodeExecution();
        escalator.setId(escalatorExecId);
        escalator.setTemplateNodeId(codeReviewNodeId);
        escalator.setLabel("code_review");
        escalator.setDecision("escalate");
        escalator.setStatus(NodeExecutionStatus.completed);
        escalator.setCompletedAt(Instant.parse("2026-08-14T10:00:00Z"));

        Mockito.when(templateNodeRepo.findById(hubNodeId)).thenReturn(Optional.of(hub));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunId(runId)).thenReturn(List.of(escalator));

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(hubNodeId, runId);

        assertThat(result).hasSize(1);
        ResolvedArtifactGroup group = result.get(0);
        assertThat(group.nodeLabel()).isEqualTo("code_review");
        assertThat(group.nodeExecutionId()).isEqualTo(escalatorExecId);
        assertThat(group.artifacts()).singleElement().satisfies(a -> {
            assertThat(a.name()).isEqualTo("escalation.md");
            assertThat(a.required()).isTrue();
        });
    }

    @Test
    void resolveRequiredArtifacts_supervisorReturnsEmptyListWhenNothingHasEscalatedYet() {
        UUID hubNodeId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        UUID graphTemplateId = UUID.randomUUID();

        TemplateNode hub = new TemplateNode();
        hub.setId(hubNodeId);
        hub.setGraphTemplateId(graphTemplateId);
        hub.setLabel("supervisor");
        hub.setConfigOverrides("{\"routing_hub\": true}");

        Mockito.when(templateNodeRepo.findById(hubNodeId)).thenReturn(Optional.of(hub));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunId(runId)).thenReturn(List.of());

        List<ResolvedArtifactGroup> result = service.resolveRequiredArtifacts(hubNodeId, runId);

        assertThat(result).isEmpty();
    }

    @Test
    void resolveEscalatingExecution_selectsGreatestCompletedAtNotHighestIteration() {
        UUID runId = UUID.randomUUID();

        // Each fixture is its own node: the resolver skips an escalation whose node has a later iteration, so with
        // one templateNodeId shared, the iteration-5 row would supersede the other instead of competing on time.
        NodeExecution earlierButHigherIteration = new NodeExecution();
        earlierButHigherIteration.setId(UUID.randomUUID());
        earlierButHigherIteration.setTemplateNodeId(UUID.randomUUID());
        earlierButHigherIteration.setDecision("escalate");
        earlierButHigherIteration.setStatus(NodeExecutionStatus.completed);
        earlierButHigherIteration.setIteration(5);
        earlierButHigherIteration.setCompletedAt(Instant.parse("2026-08-14T09:00:00Z"));

        NodeExecution laterButLowerIteration = new NodeExecution();
        laterButLowerIteration.setId(UUID.randomUUID());
        laterButLowerIteration.setTemplateNodeId(UUID.randomUUID());
        laterButLowerIteration.setDecision("escalate");
        laterButLowerIteration.setStatus(NodeExecutionStatus.completed);
        laterButLowerIteration.setIteration(1);
        laterButLowerIteration.setCompletedAt(Instant.parse("2026-08-14T12:00:00Z"));

        Mockito.when(nodeExecutionRepo.findByWorkflowRunId(runId))
                .thenReturn(List.of(earlierButHigherIteration, laterButLowerIteration));

        NodeExecution result = service.resolveEscalatingExecution(runId);

        assertThat(result.getId()).isEqualTo(laterButLowerIteration.getId());
    }

    // --- resolveInputArtifactManifest: Supervisor (routing hub) outbound arm ---

    @Test
    void resolveInputArtifactManifest_supervisorGuidanceReachesTheNodeItRoutedTo() {
        UUID runId = UUID.randomUUID();
        UUID hubNodeId = UUID.randomUUID();
        UUID implementNodeId = UUID.randomUUID();
        UUID implementExecId = UUID.randomUUID();

        NodeExecution implementExec = new NodeExecution();
        implementExec.setId(implementExecId);
        implementExec.setWorkflowRunId(runId);
        implementExec.setTemplateNodeId(implementNodeId);
        implementExec.setStatus(NodeExecutionStatus.running);

        // Supervisor completed with decision route:implement and no fired edge recorded, so this
        // must be matched by decision string, not traversed_edge_ids.
        NodeExecution supervisorExec = new NodeExecution();
        supervisorExec.setId(UUID.randomUUID());
        supervisorExec.setWorkflowRunId(runId);
        supervisorExec.setTemplateNodeId(hubNodeId);
        supervisorExec.setLabel("supervisor");
        supervisorExec.setDecision("route:implement");
        // reviewerType intentionally left null — production never sets it for the Supervisor
        // (InternalRunService.writeReviewHistory only runs when the node has a non-empty loop
        // group, and the Supervisor has none by design).
        supervisorExec.setStatus(NodeExecutionStatus.completed);
        supervisorExec.setCompletedAt(Instant.parse("2026-08-14T11:00:00Z"));
        supervisorExec.setArtifactRefs("{\"human_guidance.md\":\"system/runs/r/sup/out/human_guidance.md\"}");

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);

        String snapshot = "{\"nodes\":["
                + "{\"template_node_id\":\"" + hubNodeId + "\",\"label\":\"supervisor\","
                + "\"config_overrides\":{\"routing_hub\":true}},"
                + "{\"template_node_id\":\"" + implementNodeId + "\",\"label\":\"implement\"}"
                + "],\"edges\":[]}";

        Mockito.when(nodeExecutionRepo.findById(implementExecId)).thenReturn(Optional.of(implementExec));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(supervisorExec));
        Mockito.when(workflowRunRepo.findById(runId)).thenReturn(Optional.of(run));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(runId, implementExecId);

        assertThat(manifest.artifacts())
                .containsEntry("supervisor/human_guidance.md", "system/runs/r/sup/out/human_guidance.md");
    }

    @Test
    void resolveInputArtifactManifest_supervisorGuidanceReachesNodeWithNoInboundEdgesAtAll() {
        // Regression case: the Supervisor can route to the template's entrypoint, which has no
        // inbound edges at all. Before the fix, an early return on an empty inboundEdgeIds set
        // would have silently dropped the Supervisor's guidance for exactly this node.
        UUID runId = UUID.randomUUID();
        UUID hubNodeId = UUID.randomUUID();
        UUID entrypointNodeId = UUID.randomUUID();
        UUID entrypointExecId = UUID.randomUUID();

        NodeExecution entrypointExec = new NodeExecution();
        entrypointExec.setId(entrypointExecId);
        entrypointExec.setWorkflowRunId(runId);
        entrypointExec.setTemplateNodeId(entrypointNodeId);
        entrypointExec.setStatus(NodeExecutionStatus.running);

        NodeExecution supervisorExec = new NodeExecution();
        supervisorExec.setId(UUID.randomUUID());
        supervisorExec.setWorkflowRunId(runId);
        supervisorExec.setTemplateNodeId(hubNodeId);
        supervisorExec.setLabel("supervisor");
        supervisorExec.setDecision("route:draft_spec_and_plan");
        // reviewerType intentionally left null — see the sibling test above for why.
        supervisorExec.setStatus(NodeExecutionStatus.completed);
        supervisorExec.setCompletedAt(Instant.parse("2026-08-14T11:00:00Z"));
        supervisorExec.setArtifactRefs("{\"human_guidance.md\":\"system/runs/r/sup/out/human_guidance.md\"}");

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);

        // No edges target this node at all — entrypoints have none.
        String snapshot = "{\"nodes\":["
                + "{\"template_node_id\":\"" + hubNodeId + "\",\"label\":\"supervisor\","
                + "\"config_overrides\":{\"routing_hub\":true}},"
                + "{\"template_node_id\":\"" + entrypointNodeId + "\",\"label\":\"draft_spec_and_plan\"}"
                + "],\"edges\":[]}";

        Mockito.when(nodeExecutionRepo.findById(entrypointExecId)).thenReturn(Optional.of(entrypointExec));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(supervisorExec));
        Mockito.when(workflowRunRepo.findById(runId)).thenReturn(Optional.of(run));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(runId, entrypointExecId);

        assertThat(manifest.artifacts())
                .containsEntry("supervisor/human_guidance.md", "system/runs/r/sup/out/human_guidance.md");
    }

    @Test
    void resolveInputArtifactManifest_supervisorRouteArmIgnoresDistractorHumanGateWithReviewerTypeSet() {
        // Regression at the exact seam that broke: collectRoutingGateArtifacts used to apply
        // `reviewerType == human` as a precondition shared by BOTH the edge-based arm and the
        // Supervisor's route: arm, rather than as two genuinely alternative arms. That meant a
        // Supervisor execution — whose reviewerType is null in production — was filtered out
        // before the route: match was ever evaluated, and its human_guidance.md never reached
        // the node it routed to. An unrelated ordinary human gate (reviewerType == human, but
        // with no traversed edge into this node and no route: decision naming it) is present
        // here specifically to prove the Supervisor's arm activates on its own merits rather
        // than piggy-backing on the other execution satisfying the shared precondition.
        UUID runId = UUID.randomUUID();
        UUID hubNodeId = UUID.randomUUID();
        UUID implementNodeId = UUID.randomUUID();
        UUID implementExecId = UUID.randomUUID();

        NodeExecution implementExec = new NodeExecution();
        implementExec.setId(implementExecId);
        implementExec.setWorkflowRunId(runId);
        implementExec.setTemplateNodeId(implementNodeId);
        implementExec.setStatus(NodeExecutionStatus.running);

        NodeExecution supervisorExec = new NodeExecution();
        supervisorExec.setId(UUID.randomUUID());
        supervisorExec.setWorkflowRunId(runId);
        supervisorExec.setTemplateNodeId(hubNodeId);
        supervisorExec.setLabel("supervisor");
        supervisorExec.setDecision("route:implement");
        // reviewerType intentionally left null — this is what production actually writes.
        supervisorExec.setStatus(NodeExecutionStatus.completed);
        supervisorExec.setCompletedAt(Instant.parse("2026-08-14T11:00:00Z"));
        supervisorExec.setArtifactRefs("{\"human_guidance.md\":\"system/runs/r/sup/out/human_guidance.md\"}");

        NodeExecution distractorGate = new NodeExecution();
        distractorGate.setId(UUID.randomUUID());
        distractorGate.setWorkflowRunId(runId);
        distractorGate.setTemplateNodeId(UUID.randomUUID());
        distractorGate.setLabel("unrelated_gate");
        distractorGate.setDecision("approved");
        distractorGate.setReviewerType(ReviewerType.human);
        distractorGate.setStatus(NodeExecutionStatus.completed);
        distractorGate.setCompletedAt(Instant.parse("2026-08-14T12:00:00Z"));
        distractorGate.setArtifactRefs("{\"unrelated.md\":\"system/runs/r/unrelated/out/unrelated.md\"}");

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);

        String snapshot = "{\"nodes\":["
                + "{\"template_node_id\":\"" + hubNodeId + "\",\"label\":\"supervisor\","
                + "\"config_overrides\":{\"routing_hub\":true}},"
                + "{\"template_node_id\":\"" + implementNodeId + "\",\"label\":\"implement\"}"
                + "],\"edges\":[]}";

        Mockito.when(nodeExecutionRepo.findById(implementExecId)).thenReturn(Optional.of(implementExec));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(distractorGate, supervisorExec));
        Mockito.when(workflowRunRepo.findById(runId)).thenReturn(Optional.of(run));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(runId, implementExecId);

        assertThat(manifest.artifacts())
                .containsEntry("supervisor/human_guidance.md", "system/runs/r/sup/out/human_guidance.md")
                .doesNotContainKey("unrelated_gate/unrelated.md");
    }

    @Test
    void resolveInputArtifactManifest_routeShapedDecisionFromNonHubNodeIsNotTreatedAsRoutingGate() {
        // The route: arm now structurally requires the deciding execution's template node id to
        // equal the routing hub's — not merely a decision string that happens to look like
        // route:<label>. Closes a separately-deferred finding: previously the route: match relied
        // on the implicit invariant that only the hub is ever offered a route: decision, with
        // nothing enforcing it structurally.
        UUID runId = UUID.randomUUID();
        UUID hubNodeId = UUID.randomUUID();
        UUID implementNodeId = UUID.randomUUID();
        UUID implementExecId = UUID.randomUUID();
        UUID impostorNodeId = UUID.randomUUID();

        NodeExecution implementExec = new NodeExecution();
        implementExec.setId(implementExecId);
        implementExec.setWorkflowRunId(runId);
        implementExec.setTemplateNodeId(implementNodeId);
        implementExec.setStatus(NodeExecutionStatus.running);

        // Not the routing hub, but happens to have a route:implement-shaped decision string.
        NodeExecution impostorExec = new NodeExecution();
        impostorExec.setId(UUID.randomUUID());
        impostorExec.setWorkflowRunId(runId);
        impostorExec.setTemplateNodeId(impostorNodeId);
        impostorExec.setLabel("impostor");
        impostorExec.setDecision("route:implement");
        impostorExec.setStatus(NodeExecutionStatus.completed);
        impostorExec.setCompletedAt(Instant.parse("2026-08-14T11:00:00Z"));
        impostorExec.setArtifactRefs("{\"human_guidance.md\":\"system/runs/r/impostor/out/human_guidance.md\"}");

        WorkflowRun run = new WorkflowRun();
        run.setId(runId);

        String snapshot = "{\"nodes\":["
                + "{\"template_node_id\":\"" + hubNodeId + "\",\"label\":\"supervisor\","
                + "\"config_overrides\":{\"routing_hub\":true}},"
                + "{\"template_node_id\":\"" + implementNodeId + "\",\"label\":\"implement\"}"
                + "],\"edges\":[]}";

        Mockito.when(nodeExecutionRepo.findById(implementExecId)).thenReturn(Optional.of(implementExec));
        Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                .thenReturn(List.of(impostorExec));
        Mockito.when(workflowRunRepo.findById(runId)).thenReturn(Optional.of(run));
        Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(runId, implementExecId);

        assertThat(manifest.artifacts()).doesNotContainKey("impostor/human_guidance.md");
    }

    // --- resolveInputArtifactManifest: declared arm ---

    @Test
    void resolveInputArtifactManifest_joinsDeclaredNameOntoSourceOutputPrefix() {
        ManifestFixture f = new ManifestFixture();
        f.declare("[{\"template_node_label\":\"spec_review\",\"artifacts\":"
                + "[{\"name\":\"spec_and_plan.md\",\"description\":\"The approved spec\",\"required\":true}]}]");
        f.sourceOutputPrefix("system/runs/r/src-exec/out/");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry("spec_review/spec_and_plan.md", "system/runs/r/src-exec/out/spec_and_plan.md");
        assertThat(manifest.required()).containsExactly("spec_review/spec_and_plan.md");
    }

    @Test
    void resolveInputArtifactManifest_treatsUnflaggedDeclarationAsOptional() {
        ManifestFixture f = new ManifestFixture();
        // No "required" key — the iteration-1 case, which must never harden into a pod abort.
        f.declare("[{\"template_node_label\":\"spec_review\",\"artifacts\":"
                + "[{\"name\":\"spec_review.md\",\"description\":\"Prior iteration's notes\"}]}]");
        f.sourceOutputPrefix("system/runs/r/src-exec/out/");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).containsKey("spec_review/spec_review.md");
        assertThat(manifest.required()).isEmpty();
    }

    @Test
    void resolveInputArtifactManifest_addsMissingSlashToOutputPrefix() {
        ManifestFixture f = new ManifestFixture();
        f.declare("[{\"template_node_label\":\"spec_review\",\"artifacts\":"
                + "[{\"name\":\"spec_and_plan.md\",\"description\":\"d\",\"required\":true}]}]");
        f.sourceOutputPrefix("system/runs/r/src-exec/out");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry("spec_review/spec_and_plan.md", "system/runs/r/src-exec/out/spec_and_plan.md");
    }

    // --- resolveInputArtifactManifest: passthrough arm ---

    @Test
    void resolveInputArtifactManifest_materialisesAttachmentsFromTheGateThatRoutedHere() {
        ManifestFixture f = new ManifestFixture();
        f.gateRoutedHere(
                "approve_spec_and_plan",
                "{\"human_guidance.md\":\"system/runs/r/gate-attachments/g1/human_guidance.md\"}");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry(
                        "approve_spec_and_plan/human_guidance.md",
                        "system/runs/r/gate-attachments/g1/human_guidance.md");
    }

    @Test
    void resolveInputArtifactManifest_ignoresGateThatDidNotRouteHere() {
        ManifestFixture f = new ManifestFixture();
        f.gateRoutedElsewhere(
                "some_other_gate", "{\"evidence.png\":\"system/runs/r/gate-attachments/g9/evidence.png\"}");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).isEmpty();
    }

    @Test
    void resolveInputArtifactManifest_humanGateWithoutLoopGroup_passesItsAttachmentsOn() {
        // A gate outside any loop group never gets a review-history row, so production leaves its
        // reviewerType null: a human gate that resumes an earlier node passes its attachments on this way.
        ManifestFixture f = new ManifestFixture();
        f.gateWithoutReviewHistoryRoutedHere(
                "await_story_revision",
                "human",
                "{\"human_guidance.md\":\"system/runs/r/gate-attachments/g2/human_guidance.md\"}");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry(
                        "await_story_revision/human_guidance.md",
                        "system/runs/r/gate-attachments/g2/human_guidance.md");
        assertThat(manifest.required()).isEmpty();
    }

    @Test
    void resolveInputArtifactManifest_agentNodeWithoutLoopGroup_isNotAGate() {
        ManifestFixture f = new ManifestFixture();
        f.gateWithoutReviewHistoryRoutedHere("analyze", "ai", "{\"output\":\"system/runs/r/analyze-1/out/\"}");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).isEmpty();
    }

    // --- resolveInputArtifactManifest: newest-producer group ---

    private static final String PLAN_GROUP = "[{\"newest_of\":[\"analyze\",\"task_spec_review\"],\"alias\":\"plan\","
            + "\"artifacts\":[{\"name\":\"plan.md\",\"required\":true},{\"name\":\"task_spec.md\"}]}]";

    @Test
    void newestOf_picksLaterCompletedProducer() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant t1 = Instant.parse("2026-11-01T10:00:00Z");
        NodeExecution analyze = f.producer("analyze", 1, t1, "runs/r/analyze-1/out/", "plan.md");
        NodeExecution review = f.producer(
                "task_spec_review", 1, t1.plusSeconds(60), "runs/r/review-1/out/", "plan.md", "task_spec.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(analyze.getCompletedAt()).isBefore(review.getCompletedAt());
        assertThat(manifest.artifacts())
                .containsEntry("plan/plan.md", "runs/r/review-1/out/plan.md")
                .containsEntry("plan/task_spec.md", "runs/r/review-1/out/task_spec.md");
        assertThat(manifest.required()).containsExactly("plan/plan.md");
    }

    @Test
    void newestOf_reanalyzeAfterReview_picksAnalyze() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant t1 = Instant.parse("2026-11-01T10:00:00Z");
        f.producer("analyze", 1, t1, "runs/r/analyze-1/out/", "plan.md");
        f.producer("task_spec_review", 1, t1.plusSeconds(60), "runs/r/review-1/out/", "plan.md", "task_spec.md");
        f.producer("analyze", 2, t1.plusSeconds(120), "runs/r/analyze-2/out/", "plan.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).containsEntry("plan/plan.md", "runs/r/analyze-2/out/plan.md");
        // Analyze iteration 2 wrote no task_spec.md, and the earlier review's copy is stale.
        assertThat(manifest.artifacts()).doesNotContainKey("plan/task_spec.md");
    }

    @Test
    void newestOf_noProducerRan_skipsGroup() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts().keySet()).noneMatch(k -> k.startsWith("plan/"));
        assertThat(manifest.required()).isEmpty();
    }

    @Test
    void newestOf_completionTie_goesToDeclarationOrder() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant sameInstant = Instant.parse("2026-11-01T10:00:00Z");
        f.producer("task_spec_review", 1, sameInstant, "runs/r/review-1/out/", "plan.md");
        f.producer("analyze", 1, sameInstant, "runs/r/analyze-1/out/", "plan.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).containsEntry("plan/plan.md", "runs/r/analyze-1/out/plan.md");
    }

    @Test
    void newestOf_executionWithoutCompletedAt_losesToOneWithIt() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        f.producer("analyze", 1, null, "runs/r/analyze-1/out/", "plan.md");
        f.producer("task_spec_review", 1, Instant.parse("2026-11-01T10:00:00Z"), "runs/r/review-1/out/", "plan.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts()).containsEntry("plan/plan.md", "runs/r/review-1/out/plan.md");
    }

    @Test
    void newestOf_laterCompletionOutranksHigherIterationAndEarlierDeclaration() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant t1 = Instant.parse("2026-11-01T10:00:00Z");
        NodeExecution analyze = f.producer("analyze", 3, t1, "runs/r/analyze-3/out/", "plan.md");
        NodeExecution review = f.producer("task_spec_review", 1, t1.plusSeconds(60), "runs/r/review-1/out/", "plan.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(analyze.getIteration()).isGreaterThan(review.getIteration());
        assertThat(manifest.artifacts()).containsEntry("plan/plan.md", "runs/r/review-1/out/plan.md");
    }

    @Test
    void newestOf_newestProducerWithoutOutput_doesNotShadowAnOlderPlan() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant t1 = Instant.parse("2026-11-01T10:00:00Z");
        NodeExecution analyze = f.producer("analyze", 1, t1, "runs/r/analyze-1/out/", "plan.md");
        f.producerWithoutOutput("task_spec_review", 1, t1.plusSeconds(60));
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry("plan/plan.md", "runs/r/analyze-1/out/plan.md")
                .doesNotContainKey("plan/task_spec.md");
        assertThat(manifest.required()).containsExactly("plan/plan.md");
        assertThat(service.resolveRequiredArtifacts(f.targetNodeId, f.runId))
                .singleElement()
                .extracting(ResolvedArtifactGroup::nodeExecutionId)
                .isEqualTo(analyze.getId());
    }

    @Test
    void newestOf_noProducerRecordedOutput_requiredEntryStaysSoThePodFailsLoudly() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        f.producerWithoutOutput("analyze", 1, Instant.parse("2026-11-01T10:00:00Z"));
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .as("no object path exists, and the pod's download of an empty one fails")
                .containsExactly(Map.entry("plan/plan.md", ""));
        assertThat(manifest.required()).containsExactly("plan/plan.md");
    }

    @Test
    void newestOf_requiredEntryTheProducerDidNotWrite_staysSoThePodFailsLoudly() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        f.producer("analyze", 1, Instant.parse("2026-11-01T10:00:00Z"), "runs/r/analyze-1/out/", "task_spec.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry("plan/plan.md", "runs/r/analyze-1/out/plan.md")
                .containsEntry("plan/task_spec.md", "runs/r/analyze-1/out/task_spec.md");
        assertThat(manifest.required()).containsExactly("plan/plan.md");
    }

    @Test
    void newestOf_listingFailure_fallsBackToEveryDeclaredName() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        NodeExecution analyze =
                f.producer("analyze", 1, Instant.parse("2026-11-01T10:00:00Z"), "runs/r/analyze-1/out/", "plan.md");
        f.stub();
        Mockito.when(artifactService.listArtifactNamesInternal(analyze.getArtifactRefs()))
                .thenThrow(new RuntimeException("object storage unavailable"));

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsKeys("plan/plan.md", "plan/task_spec.md")
                .containsEntry("plan/task_spec.md", "runs/r/analyze-1/out/task_spec.md");
    }

    @Test
    void newestOf_listingFailure_warnsWithItsCause() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        NodeExecution analyze =
                f.producer("analyze", 1, Instant.parse("2026-11-01T10:00:00Z"), "runs/r/analyze-1/out/", "plan.md");
        f.stub();
        Mockito.when(artifactService.listArtifactNamesInternal(analyze.getArtifactRefs()))
                .thenThrow(new IllegalStateException("object storage unavailable"));
        Logger logger = (Logger) LoggerFactory.getLogger(ArtifactResolutionService.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            service.resolveInputArtifactManifest(f.runId, f.execId);
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(appender.list)
                .filteredOn(e -> e.getLevel() == Level.WARN)
                .singleElement()
                .satisfies(e -> {
                    assertThat(e.getFormattedMessage()).contains(analyze.getId().toString());
                    assertThat(e.getThrowableProxy()).isNotNull();
                    assertThat(e.getThrowableProxy().getMessage()).isEqualTo("object storage unavailable");
                });
    }

    @Test
    void plainGroups_unchanged() {
        ManifestFixture f = new ManifestFixture();
        f.declare("[{\"template_node_label\":\"spec_review\",\"artifacts\":"
                + "[{\"name\":\"spec_and_plan.md\",\"required\":true},{\"name\":\"spec_review.md\"}]}]");
        f.sourceOutputPrefix("system/runs/r/src-exec/out/");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        // Both names appear although nothing was listed: a label group never consults the store.
        assertThat(manifest.artifacts())
                .containsEntry("spec_review/spec_and_plan.md", "system/runs/r/src-exec/out/spec_and_plan.md")
                .containsEntry("spec_review/spec_review.md", "system/runs/r/src-exec/out/spec_review.md");
        assertThat(manifest.required()).containsExactly("spec_review/spec_and_plan.md");
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void newestOf_andLabelGroupsMix() {
        ManifestFixture f = new ManifestFixture();
        f.declare("[{\"template_node_label\":\"spec_review\",\"artifacts\":[{\"name\":\"spec_review.md\"}]},"
                + "{\"newest_of\":[\"analyze\"],\"alias\":\"plan\",\"artifacts\":[{\"name\":\"plan.md\"}]}]");
        f.sourceOutputPrefix("system/runs/r/src-exec/out/");
        f.producer("analyze", 1, Instant.parse("2026-11-01T10:00:00Z"), "runs/r/analyze-1/out/", "plan.md");
        f.stub();

        InputArtifactManifest manifest = service.resolveInputArtifactManifest(f.runId, f.execId);

        assertThat(manifest.artifacts())
                .containsEntry("spec_review/spec_review.md", "system/runs/r/src-exec/out/spec_review.md")
                .containsEntry("plan/plan.md", "runs/r/analyze-1/out/plan.md");
    }

    // --- resolveRequiredArtifacts: newest-producer group ---

    @Test
    void resolveRequiredArtifacts_newestOfGroupIsExposedUnderItsAlias() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        Instant t1 = Instant.parse("2026-11-01T10:00:00Z");
        f.producer("analyze", 1, t1, "runs/r/analyze-1/out/", "plan.md");
        NodeExecution review = f.producer("task_spec_review", 1, t1.plusSeconds(60), "runs/r/review-1/out/", "plan.md");
        f.stub();

        List<ResolvedArtifactGroup> groups = service.resolveRequiredArtifacts(f.targetNodeId, f.runId);

        assertThat(groups).hasSize(1);
        assertThat(groups.get(0).nodeLabel()).isEqualTo("plan");
        assertThat(groups.get(0).nodeExecutionId()).isEqualTo(review.getId());
        assertThat(groups.get(0).artifacts()).extracting("name").containsExactly("plan.md", "task_spec.md");
        assertThat(groups.get(0).artifacts()).extracting("required").containsExactly(true, false);
        // The display path is a pure declaration view: it never lists object storage.
        Mockito.verifyNoInteractions(artifactService);
    }

    @Test
    void resolveRequiredArtifacts_newestOfGroupWithNoProducerYetHasNoExecution() {
        ManifestFixture f = new ManifestFixture();
        f.declare(PLAN_GROUP);
        f.stub();

        List<ResolvedArtifactGroup> groups = service.resolveRequiredArtifacts(f.targetNodeId, f.runId);

        assertThat(groups).hasSize(1);
        assertThat(groups.get(0).nodeLabel()).isEqualTo("plan");
        assertThat(groups.get(0).nodeExecutionId()).isNull();
    }

    @Test
    void resolveRequiredArtifacts_malformedNewestOfGroupsAreSkippedAndTheRestResolve() {
        ManifestFixture f = new ManifestFixture();
        f.declare("[{\"newest_of\":[\"analyze\"],\"artifacts\":[{\"name\":\"no-alias.md\"}]},"
                + "{\"newest_of\":[],\"alias\":\"empty\",\"artifacts\":[{\"name\":\"empty.md\"}]},"
                + "{\"newest_of\":\"analyze\",\"alias\":\"scalar\",\"artifacts\":[{\"name\":\"scalar.md\"}]},"
                + "{\"newest_of\":[\"analyze\"],\"alias\":\"plan\",\"artifacts\":\"nope\"},"
                + "{\"template_node_label\":\"spec_review\",\"artifacts\":[{\"name\":\"spec_review.md\"}]}]");
        f.stub();

        List<ResolvedArtifactGroup> groups = service.resolveRequiredArtifacts(f.targetNodeId, f.runId);

        assertThat(groups).extracting(ResolvedArtifactGroup::nodeLabel).containsExactly("spec_review");
    }

    /**
     * Builds the smallest graph that exercises the manifest resolver: one target node, one declared
     * source, and one human gate with a single inbound edge into the target.
     */
    private class ManifestFixture {
        final UUID runId = UUID.randomUUID();
        final UUID execId = UUID.randomUUID();
        final UUID graphTemplateId = UUID.randomUUID();
        final UUID targetNodeId = UUID.randomUUID();
        final UUID sourceNodeId = UUID.randomUUID();
        final UUID sourceExecId = UUID.randomUUID();
        final UUID inboundEdgeId = UUID.randomUUID();
        final UUID otherEdgeId = UUID.randomUUID();

        final TemplateNode targetNode = new TemplateNode();
        final TemplateNode sourceNode = new TemplateNode();
        final NodeExecution targetExec = new NodeExecution();
        final NodeExecution sourceExec = new NodeExecution();
        final List<NodeExecution> completed = new ArrayList<>();
        final List<TemplateNode> extraNodes = new ArrayList<>();
        final Map<String, TemplateNode> producerNodes = new HashMap<>();
        final Map<UUID, String> executorTypeByNodeId = new HashMap<>();

        ManifestFixture() {
            targetNode.setId(targetNodeId);
            targetNode.setGraphTemplateId(graphTemplateId);
            targetNode.setLabel("implement");

            sourceNode.setId(sourceNodeId);
            sourceNode.setGraphTemplateId(graphTemplateId);
            sourceNode.setLabel("spec_review");

            targetExec.setId(execId);
            targetExec.setWorkflowRunId(runId);
            targetExec.setTemplateNodeId(targetNodeId);
            targetExec.setStatus(NodeExecutionStatus.running);

            sourceExec.setId(sourceExecId);
            sourceExec.setWorkflowRunId(runId);
            sourceExec.setTemplateNodeId(sourceNodeId);
            sourceExec.setStatus(NodeExecutionStatus.completed);
            sourceExec.setIteration(1);
            completed.add(sourceExec);
        }

        void declare(String json) {
            targetNode.setRequiredInputArtifacts(json);
        }

        void sourceOutputPrefix(String prefix) {
            sourceExec.setArtifactRefs("{\"output\":\"" + prefix + "\"}");
        }

        /**
         * A completed execution of the node labelled {@code label}, whose output prefix holds
         * exactly {@code written} as far as the object store listing is concerned.
         */
        NodeExecution producer(String label, int iteration, Instant completedAt, String prefix, String... written) {
            NodeExecution exec = completedExecution(label, iteration, completedAt, "{\"output\":\"" + prefix + "\"}");
            Mockito.when(artifactService.listArtifactNamesInternal(exec.getArtifactRefs()))
                    .thenReturn(List.of(written));
            return exec;
        }

        /** A completed execution of the node labelled {@code label} that recorded no output prefix. */
        NodeExecution producerWithoutOutput(String label, int iteration, Instant completedAt) {
            return completedExecution(label, iteration, completedAt, "{}");
        }

        private NodeExecution completedExecution(
                String label, int iteration, Instant completedAt, String artifactRefs) {
            TemplateNode node = producerNodes.computeIfAbsent(label, l -> {
                TemplateNode tn = new TemplateNode();
                tn.setId(UUID.randomUUID());
                tn.setGraphTemplateId(graphTemplateId);
                tn.setLabel(l);
                extraNodes.add(tn);
                return tn;
            });
            NodeExecution exec = new NodeExecution();
            exec.setId(UUID.randomUUID());
            exec.setWorkflowRunId(runId);
            exec.setTemplateNodeId(node.getId());
            exec.setStatus(NodeExecutionStatus.completed);
            exec.setIteration(iteration);
            exec.setLabel(label);
            exec.setCompletedAt(completedAt);
            exec.setArtifactRefs(artifactRefs);
            completed.add(exec);
            return exec;
        }

        void gateRoutedHere(String label, String artifactRefs) {
            addGate(label, artifactRefs, inboundEdgeId, ReviewerType.human, "human");
        }

        void gateRoutedElsewhere(String label, String artifactRefs) {
            addGate(label, artifactRefs, otherEdgeId, ReviewerType.human, "human");
        }

        /** A node outside any loop group, whose execution row production leaves without a reviewerType. */
        void gateWithoutReviewHistoryRoutedHere(String label, String executorType, String artifactRefs) {
            addGate(label, artifactRefs, inboundEdgeId, null, executorType);
        }

        private void addGate(
                String label,
                String artifactRefs,
                UUID traversedEdgeId,
                ReviewerType reviewerType,
                String executorType) {
            NodeExecution gate = new NodeExecution();
            gate.setId(UUID.randomUUID());
            gate.setWorkflowRunId(runId);
            gate.setTemplateNodeId(UUID.randomUUID());
            gate.setStatus(NodeExecutionStatus.completed);
            gate.setIteration(1);
            gate.setLabel(label);
            gate.setReviewerType(reviewerType);
            gate.setArtifactRefs(artifactRefs);
            gate.setTraversedEdgeIds(new UUID[] {traversedEdgeId});
            gate.setCompletedAt(Instant.now());
            completed.add(gate);
            executorTypeByNodeId.put(gate.getTemplateNodeId(), executorType);
        }

        void stub() {
            WorkflowRun run = new WorkflowRun();
            run.setId(runId);

            StringBuilder nodes = new StringBuilder();
            executorTypeByNodeId.forEach((nodeId, executorType) -> nodes.append(nodes.isEmpty() ? "" : ",")
                    .append("{\"template_node_id\":\"")
                    .append(nodeId)
                    .append("\",\"executor_type\":\"")
                    .append(executorType)
                    .append("\"}"));
            String snapshot = "{\"nodes\":[" + nodes + "],\"edges\":[" + "{\"template_edge_id\":\""
                    + inboundEdgeId + "\",\"source_node_id\":\"" + sourceNodeId + "\",\"target_node_id\":\""
                    + targetNodeId + "\"}," + "{\"template_edge_id\":\""
                    + otherEdgeId + "\",\"source_node_id\":\"" + sourceNodeId + "\",\"target_node_id\":\""
                    + UUID.randomUUID() + "\"}" + "]}";

            Mockito.when(nodeExecutionRepo.findById(execId)).thenReturn(Optional.of(targetExec));
            Mockito.when(nodeExecutionRepo.findById(sourceExecId)).thenReturn(Optional.of(sourceExec));
            for (NodeExecution done : completed) {
                Mockito.when(nodeExecutionRepo.findById(done.getId())).thenReturn(Optional.of(done));
            }
            List<TemplateNode> graphNodes = new ArrayList<>(List.of(targetNode, sourceNode));
            graphNodes.addAll(extraNodes);
            Mockito.when(templateNodeRepo.findById(targetNodeId)).thenReturn(Optional.of(targetNode));
            Mockito.when(templateNodeRepo.findByGraphTemplateId(graphTemplateId))
                    .thenReturn(graphNodes);
            Mockito.when(nodeExecutionRepo.findByWorkflowRunIdAndStatus(runId, NodeExecutionStatus.completed))
                    .thenReturn(completed);
            Mockito.when(workflowRunRepo.findById(runId)).thenReturn(Optional.of(run));
            Mockito.when(snapshotBuilder.buildSnapshotForRun(run)).thenReturn(snapshot);
        }
    }
}
