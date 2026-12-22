package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.RoadmapMaterializeMode;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * Discovery, against the real seeded system templates: whether a run's workflow declares a
 * roadmap gate, and if so which node/label/mode.
 */
class RoadmapGateResolverTest extends SharedContextTest {

    @Autowired
    private RoadmapGateResolver resolver;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private ObjectMapper mapper;

    @Test
    void featureDevV43Run_resolvesFinalApprovalRoadmapExtension() {
        GraphTemplate template = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.FEATURE_DEVELOPMENT)
                .orElseThrow();
        WorkflowRun run = saveRun(template.getId());

        var gate = resolver.forRun(run.getId());

        assertThat(gate).isPresent();
        assertThat(gate.get().label()).isEqualTo("final_approval");
        assertThat(gate.get().mode()).isEqualTo(RoadmapMaterializeMode.roadmap_extension);
    }

    @Test
    void roadmapProvisionerRun_resolvesHumanGateRoadmapCandidates() {
        GraphTemplate template = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.ROADMAP_PROVISIONER)
                .orElseThrow();
        WorkflowRun run = saveRun(template.getId());

        var gate = resolver.forRun(run.getId());

        assertThat(gate).isPresent();
        assertThat(gate.get().label()).isEqualTo("roadmap_human_gate");
        assertThat(gate.get().mode()).isEqualTo(RoadmapMaterializeMode.roadmap_candidates);
    }

    @Test
    void templateWithNoGate_resolvesEmpty() {
        GraphTemplate template = new GraphTemplate();
        template.setGraphId("gate-resolver-test-no-gate");
        template.setVersion(1);
        template.setName("No Gate");
        template.setInputSchema("[]");
        template = templateRepo.save(template);
        WorkflowRun run = saveRun(template.getId());

        assertThat(resolver.forRun(run.getId())).isEmpty();
    }

    @Test
    void templateWithNoNodes_resolvesEmpty() {
        GraphTemplate template = new GraphTemplate();
        template.setGraphId("gate-resolver-test-no-nodes");
        template.setVersion(1);
        template.setName("No Nodes");
        template.setInputSchema("[]");
        template = templateRepo.save(template);
        WorkflowRun run = saveRun(template.getId());

        assertThat(resolver.forRun(run.getId())).isEmpty();
    }

    @Test
    void forExecutionReadsTheRunsSnapshotFromTheExecutingNode() {
        GraphTemplate template = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.ROADMAP_PROVISIONER)
                .orElseThrow();
        WorkflowRun run = saveRun(template.getId());
        UUID gateNodeId = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> "roadmap_human_gate".equals(n.getLabel()))
                .findFirst()
                .orElseThrow()
                .getId();
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(gateNodeId);
        exec.setGraphVersion(1);
        exec = execRepo.save(exec);

        var gate = resolver.forExecution(run.getId(), exec.getId());

        assertThat(gate).isPresent();
        assertThat(gate.get().templateNodeId()).isEqualTo(gateNodeId);
    }

    private static final UUID PLAN = UUID.randomUUID();
    private static final UUID GATE_A = UUID.randomUUID();
    private static final UUID BUILD = UUID.randomUUID();
    private static final UUID REVIEW = UUID.randomUUID();
    private static final UUID TEST = UUID.randomUUID();
    private static final UUID GATE_B = UUID.randomUUID();

    private static String node(UUID id, String label, String materialize) {
        return "{\"template_node_id\":\"" + id + "\",\"label\":\"" + label + "\",\"config_overrides\":"
                + (materialize == null ? "{}" : "{\"materialize\":\"" + materialize + "\"}") + "}";
    }

    private static String edge(UUID from, UUID to, String kind) {
        return "{\"source_node_id\":\"" + from + "\",\"target_node_id\":\"" + to + "\",\"kind\":\"" + kind + "\"}";
    }

    private JsonNode pipeline(String... extraEdges) throws Exception {
        String edges = String.join(
                ",",
                edge(PLAN, GATE_A, "forward"),
                edge(GATE_A, BUILD, "forward"),
                edge(BUILD, REVIEW, "forward"),
                edge(REVIEW, TEST, "forward"),
                edge(TEST, GATE_B, "forward"));
        for (String extra : extraEdges) {
            edges += "," + extra;
        }
        return mapper.readTree("{\"nodes\":["
                + String.join(
                        ",",
                        node(PLAN, "plan", null),
                        node(GATE_A, "gate_a", "roadmap_candidates"),
                        node(BUILD, "build", null),
                        node(REVIEW, "review", null),
                        node(TEST, "test", null),
                        node(GATE_B, "gate_b", "roadmap_extension"))
                + "],\"edges\":[" + edges + "]}");
    }

    @Test
    void forNodePicksTheNearestGateForwardOfTheInstallingNode() throws Exception {
        assertThat(resolver.forNode(pipeline(), PLAN).orElseThrow().label()).isEqualTo("gate_a");
        assertThat(resolver.forNode(pipeline(), GATE_A).orElseThrow().label()).isEqualTo("gate_a");
        assertThat(resolver.forNode(pipeline(), REVIEW).orElseThrow().label()).isEqualTo("gate_b");
        assertThat(resolver.forNode(pipeline(), GATE_B).orElseThrow().mode())
                .isEqualTo(RoadmapMaterializeMode.roadmap_extension);
    }

    @Test
    void forNodeIgnoresSendBackEdges() throws Exception {
        JsonNode withSendBack = pipeline(edge(GATE_B, GATE_A, "send_back"), edge(TEST, GATE_A, "send_back"));

        assertThat(resolver.forNode(withSendBack, REVIEW).orElseThrow().label()).isEqualTo("gate_b");
        assertThat(resolver.forNode(withSendBack, BUILD).orElseThrow().label()).isEqualTo("gate_b");
    }

    @Test
    void forNodeResolvesNothingWhenNoGateLiesForward() throws Exception {
        assertThat(resolver.forNode(pipeline(), UUID.randomUUID())).isEmpty();
        assertThat(resolver.forNode(mapper.readTree("{\"nodes\":[],\"edges\":[]}"), PLAN))
                .isEmpty();
    }

    private WorkflowRun saveRun(java.util.UUID templateId) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(templateId);
        run.setInputs("{}");
        return runRepo.save(run);
    }
}
