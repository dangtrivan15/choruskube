package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.entry;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.TemplateWriter;
import com.choruskube.core.dto.EscalationContext;
import com.choruskube.core.dto.InputArtifactManifest;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * The Supervisor is shown only escalations that still stand. Once an escalated node runs again on
 * newer input, the orchestrator withdraws its escalation, so neither the banner nor the {@code
 * escalation.md} the Supervisor reads may come from it.
 */
@Transactional
class StandingEscalationTest extends SharedContextTest {

    private static final Instant EARLIER = Instant.parse("2026-12-13T10:00:00Z");
    private static final Instant LATER = Instant.parse("2026-12-13T10:05:00Z");

    @Autowired
    private EscalationContextResolver escalationContextResolver;

    @Autowired
    private ArtifactResolutionService artifactResolutionService;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository edgeRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    private UUID runId;
    private TemplateNode c;
    private TemplateNode d;
    private TemplateNode supervisor;

    @BeforeEach
    void setUp() {
        TemplateWriter writer = new TemplateWriter(templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo);
        GraphTemplate template = new GraphTemplate();
        template.setGraphId("standing-escalation-" + UUID.randomUUID());
        template.setVersion(1);
        template.setName("Standing escalation");
        template = writer.template(template);
        NodeDefinition agent = writer.nodeDef("standing-escalation-agent", ExecutorType.ai, null, 300, null, null);
        NodeDefinition gate = writer.nodeDef("standing-escalation-gate", ExecutorType.human, null, 3600, null, null);
        c = writer.node(template, agent, "c", true, "{}", null);
        d = writer.node(template, agent, "d", true, "{}", null);
        supervisor = writer.node(template, gate, "supervisor", false, "{\"routing_hub\": true}", null);

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setStatus(WorkflowRunStatus.awaiting_human);
        run.setExternalRunId("choruskube-run-" + UUID.randomUUID());
        runId = runRepo.save(run).getId();
    }

    @Test
    void afterAPartialWithdrawalTheBannerNamesTheEscalationThatStillStands() {
        NodeExecution standing = escalation(d, 1, EARLIER);
        escalation(c, 1, LATER);
        execution(c, 2, NodeExecutionStatus.running);
        execution(supervisor, 1, NodeExecutionStatus.awaiting_human);

        EscalationContext banner = escalationContextResolver.resolve(runId);

        assertThat(banner).isNotNull();
        assertThat(banner.escalatorLabel()).isEqualTo("d");
        assertThat(banner.escalatorExecId()).isEqualTo(standing.getId());
    }

    @Test
    void afterAPartialWithdrawalTheSupervisorReadsTheEscalationMdOfTheEscalationThatStillStands() {
        NodeExecution standing = withOutput(escalation(d, 1, EARLIER));
        withOutput(escalation(c, 1, LATER));
        execution(c, 2, NodeExecutionStatus.running);
        NodeExecution pass = execution(supervisor, 1, NodeExecutionStatus.running);

        assertThat(artifactResolutionService.resolveRequiredArtifacts(supervisor.getId(), runId))
                .singleElement()
                .satisfies(group -> {
                    assertThat(group.nodeLabel()).isEqualTo("d");
                    assertThat(group.nodeExecutionId()).isEqualTo(standing.getId());
                });
        InputArtifactManifest manifest = artifactResolutionService.resolveInputArtifactManifest(runId, pass.getId());
        assertThat(manifest.artifacts())
                .containsExactly(entry("d/escalation.md", outputOf(standing) + "escalation.md"));
        assertThat(manifest.required()).containsExactly("d/escalation.md");
    }

    @ParameterizedTest
    @EnumSource(NodeExecutionStatus.class)
    void anEscalationWhoseNodeHasALaterExecutionOfAnyStatusIsNotShown(NodeExecutionStatus later) {
        withOutput(escalation(c, 1, LATER));
        execution(c, 2, later);
        NodeExecution pass = execution(supervisor, 1, NodeExecutionStatus.awaiting_human);

        assertThat(escalationContextResolver.resolve(runId)).isNull();
        assertThat(artifactResolutionService.resolveRequiredArtifacts(supervisor.getId(), runId))
                .isEmpty();
        assertThat(artifactResolutionService
                        .resolveInputArtifactManifest(runId, pass.getId())
                        .artifacts())
                .isEmpty();
    }

    @Test
    void anEscalationRaisedAgainOnTheNodesLaterPassIsShown() {
        escalation(c, 1, EARLIER);
        NodeExecution again = escalation(c, 2, LATER);
        execution(supervisor, 1, NodeExecutionStatus.awaiting_human);

        EscalationContext banner = escalationContextResolver.resolve(runId);

        assertThat(banner).isNotNull();
        assertThat(banner.escalatorExecId()).isEqualTo(again.getId());
    }

    private NodeExecution escalation(TemplateNode node, int iteration, Instant completedAt) {
        NodeExecution exec = newExecution(node, iteration, NodeExecutionStatus.completed);
        exec.setDecision("escalate");
        exec.setCompletedAt(completedAt);
        return execRepo.save(exec);
    }

    private NodeExecution execution(TemplateNode node, int iteration, NodeExecutionStatus status) {
        return execRepo.save(newExecution(node, iteration, status));
    }

    private NodeExecution newExecution(TemplateNode node, int iteration, NodeExecutionStatus status) {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(node.getId());
        exec.setLabel(node.getLabel());
        exec.setIteration(iteration);
        exec.setGraphVersion(1);
        exec.setStatus(status);
        return exec;
    }

    private NodeExecution withOutput(NodeExecution exec) {
        exec.setArtifactRefs("{\"output\": \"" + outputOf(exec) + "\"}");
        return execRepo.save(exec);
    }

    private String outputOf(NodeExecution exec) {
        return "runs/" + runId + "/" + exec.getId() + "/";
    }
}
