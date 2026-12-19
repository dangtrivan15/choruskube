package com.choruskube.core.config.e2e;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.BaseStoryDesignSeeder;
import com.choruskube.core.config.BaseStoryRunSeeder;
import com.choruskube.core.config.BaseTaskDeliverySeeder;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryDesignGraph;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.config.TaskDeliveryGraph;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.service.GraphSnapshotBuilder;
import com.choruskube.core.service.GraphValidationService;
import com.choruskube.core.service.RepoGroupService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

/** Rolled back after each test: the shared test database must never keep the e2e fixtures. */
@Transactional
class E2eTestDataSeederTest extends SharedContextTest {

    private static final String MOCK = "mock-runtime:";

    private static final Set<String> NO_PR_LABELS =
            Set.of(TaskDeliveryGraph.IMPLEMENT, TaskDeliveryGraph.CODE_REVIEW, StoryRunGraph.REVIEW);

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository edgeRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private RepoGroupService repoGroupService;

    @Autowired
    private GraphSnapshotBuilder snapshotBuilder;

    @Autowired
    private GraphValidationService graphValidationService;

    @Autowired
    private ObjectMapper objectMapper;

    @BeforeEach
    void seed() {
        E2eTestDataSeeder seeder = new E2eTestDataSeeder(
                templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo, gitRepoRepo, repoGroupService);
        ReflectionTestUtils.setField(seeder, "agentImage", "claude-code:e2e");
        ReflectionTestUtils.setField(seeder, "mockScriptPath", "/usr/local/bin/mock-agent.sh");
        seeder.run(null);
    }

    @Test
    void serverStartedTemplatesResolveToSeededCopies() {
        E2eTemplateGraphIdResolver resolver = new E2eTemplateGraphIdResolver();
        for (String graphId : List.of(GraphIds.STORY_DESIGN, GraphIds.TASK_DELIVERY, GraphIds.STORY_RUN)) {
            assertThat(templateRepo.findFirstByGraphIdOrderByVersionDesc(resolver.resolve(graphId)))
                    .as("the copy %s resolves to", graphId)
                    .isPresent();
        }
    }

    @Test
    void storyDesignCopyIsTheProductionGraphWithTheMockAgent() throws Exception {
        GraphTemplate copy = copy(E2eTemplateGraphIdResolver.STORY_DESIGN_COPY);
        GraphTemplate production = production(GraphIds.STORY_DESIGN);

        assertTemplateMatches(copy, production, BaseStoryDesignSeeder.INPUT_SCHEMA);
        assertConfigsMatch(
                copy,
                production,
                Map.of(
                        StoryDesignGraph.DRAFT, MOCK + " story_spec_draft",
                        StoryDesignGraph.REVIEW,
                                MOCK + " story_spec_review --expect-input draft_story_spec/story_spec.md"));
        assertRunsOnlyTheMockRuntimeAndValidates(copy);
    }

    @Test
    void taskDeliveryCopyIsTheProductionGraphWithTheMockAgent() throws Exception {
        GraphTemplate copy = copy(E2eTemplateGraphIdResolver.TASK_DELIVERY_COPY);
        GraphTemplate production = production(GraphIds.TASK_DELIVERY);

        assertTemplateMatches(copy, production, BaseTaskDeliverySeeder.INPUT_SCHEMA);
        // Test keeps production's command: the seeded repos declare no test command, which
        // run-all-tests reports as a pass.
        assertConfigsMatch(
                copy,
                production,
                Map.of(
                        TaskDeliveryGraph.ANALYZE, MOCK + " analyze --expect-input run_input/story_spec.md",
                        TaskDeliveryGraph.TASK_SPEC_REVIEW,
                                MOCK + " task_spec_review --expect-input plan/plan.md"
                                        + " --expect-input plan/task_spec.md",
                        TaskDeliveryGraph.IMPLEMENT,
                                MOCK + " success --artifact summary.md --expect-input plan/plan.md",
                        TaskDeliveryGraph.CODE_REVIEW,
                                MOCK + " gate_approve --artifact review.md --expect-input plan/plan.md"));
        assertRunsOnlyTheMockRuntimeAndValidates(copy);
    }

    @Test
    void storyRunCopyResolvesAndMocksEveryAgentNode() throws Exception {
        assertThat(new E2eTemplateGraphIdResolver().resolve(GraphIds.STORY_RUN))
                .isEqualTo(E2eTemplateGraphIdResolver.STORY_RUN_COPY);
        GraphTemplate copy = copy(E2eTemplateGraphIdResolver.STORY_RUN_COPY);
        GraphTemplate production = production(GraphIds.STORY_RUN);

        assertTemplateMatches(copy, production, BaseStoryRunSeeder.INPUT_SCHEMA);
        // Test keeps production's config, its commit check included: the mock Build records a
        // commit every tested HEAD contains.
        assertConfigsMatch(
                copy,
                production,
                Map.of(
                        StoryRunGraph.PLAN, MOCK + " story_plan --story-id {run.story_id} --epic-id {run.epic_id}",
                        StoryRunGraph.BUILD, MOCK + " story_build --probe-check --expect-input plan/plan.md",
                        StoryRunGraph.REVIEW, MOCK + " story_review --expect-input build/summary.md"));
        assertRunsOnlyTheMockRuntimeAndValidates(copy);
    }

    @Test
    void claudeViaWorkerRunsOnAProjectWhoseRuntimeIsClaudeCode() {
        assertThat(gitRepoRepo.findByUrl("https://github.com/e2e-test/claude-repo"))
                .get()
                .extracting(r -> r.getRuntime())
                .isEqualTo("claude-code");
    }

    @Test
    void quotaParkTemplateIsOneAiNodeWithTheQuotaParkDirective() {
        GraphTemplate t = copy("e2e-quota-park");
        TemplateNode node = nodesByLabel(t).get("park_then_resume");

        assertThat(node).isNotNull();
        assertThat(node.isEntrypoint()).isTrue();
        var def = nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow();
        assertThat(def.getExecutorType()).isEqualTo(ExecutorType.ai);
        assertThat(def.getPromptTemplate()).isEqualTo("mock-runtime: quota_park");
        assertThat(def.getTimeoutSeconds()).isEqualTo(300);
    }

    @Test
    void sessionTemplatesRunTheProbeOnEveryAgentNodeAndValidate() throws Exception {
        String probe = MOCK + " session_probe {node.label}";
        assertSessionTemplate(
                "e2e-session-reuse",
                Set.of(List.of("first", "second", "null", "forward"), List.of("second", "end", "null", "end")),
                Map.of());
        assertSessionTemplate(
                "e2e-session-parallel",
                Set.of(
                        List.of("start", "left", "null", "forward"),
                        List.of("start", "right", "null", "forward"),
                        List.of("left", "join", "null", "forward"),
                        List.of("right", "join", "null", "forward"),
                        List.of("join", "end", "null", "end")),
                Map.of(
                        "left", probe + " --hold {run.hold}",
                        "right", probe + " --hold {run.hold}"));
        assertSessionTemplate(
                "e2e-session-idle",
                Set.of(List.of("probe", "hold", "null", "forward"), List.of("hold", "end", "null", "end")),
                Map.of());
        assertSessionTemplate(
                "e2e-session-hold",
                Set.of(List.of("first", "second", "null", "forward"), List.of("second", "end", "null", "end")),
                Map.of(
                        "first", probe + " --hold {run.first_hold}",
                        "second", probe + " --hold {run.second_hold}"));

        assertThat(nodeDefRepo
                        .findById(nodesByLabel(copy("e2e-session-idle"))
                                .get("hold")
                                .getNodeDefinitionId())
                        .orElseThrow()
                        .getExecutorType())
                .as("the idle template's pod waits at a human gate")
                .isEqualTo(ExecutorType.human);
        assertHoldInputs("e2e-session-parallel", "hold");
        assertHoldInputs("e2e-session-hold", "first_hold", "second_hold");
    }

    @Test
    void sessionUnevenIsAJoinOfAShortAndALongBranch() throws Exception {
        assertSessionTemplate(
                "e2e-session-uneven",
                Set.of(
                        List.of("start", "short", "null", "forward"),
                        List.of("start", "long_head", "null", "forward"),
                        List.of("short", "join", "null", "forward"),
                        List.of("long_head", "long_tail", "null", "forward"),
                        List.of("long_tail", "join", "null", "forward"),
                        List.of("join", "end", "null", "end")),
                Map.of("long_head", MOCK + " session_probe {node.label} --hold 15"));
    }

    @Test
    void blockedEndDecidesBlockedOnAnAgentNode() throws Exception {
        GraphTemplate t = copy("e2e-blocked-end");
        TemplateNode decide = nodesByLabel(t).get("decide");

        assertThat(nodeDefRepo
                        .findById(decide.getNodeDefinitionId())
                        .orElseThrow()
                        .getExecutorType())
                .isEqualTo(ExecutorType.ai);
        assertThat(objectMapper
                        .readTree(decide.getConfigOverrides())
                        .path("prompt_template")
                        .asText())
                .isEqualTo(MOCK + " gate_approve --decision blocked");
        assertThat(edgesOf(t))
                .isEqualTo(Set.of(
                        List.of("decide", "end", "approved", "end"), List.of("decide", "end", "blocked", "end")));
        assertThat(nodesByLabel(t).keySet()).containsExactlyInAnyOrder("decide", "end");
    }

    @Test
    void supervisorRouteEscalatesThroughItsStoredEdge() throws Exception {
        GraphTemplate t = copy("e2e-supervisor-route");
        Map<String, TemplateNode> nodes = nodesByLabel(t);
        TemplateNode triage = nodes.get("triage");

        assertThat(nodeDefRepo
                        .findById(triage.getNodeDefinitionId())
                        .orElseThrow()
                        .getExecutorType())
                .isEqualTo(ExecutorType.ai);
        assertThat(objectMapper
                        .readTree(triage.getConfigOverrides())
                        .path("prompt_template")
                        .asText())
                .isEqualTo(MOCK + " gate_approve --decision escalate --artifact escalation.md");
        assertThat(nodeDefRepo
                        .findById(nodes.get("done").getNodeDefinitionId())
                        .orElseThrow()
                        .getName())
                .isEqualTo("mock-success");
        assertThat(objectMapper
                        .readTree(nodes.get("supervisor").getConfigOverrides())
                        .path("routing_hub")
                        .asBoolean())
                .isTrue();
        assertThat(edgesOf(t))
                .isEqualTo(Set.of(
                        List.of("triage", "done", "approved", "forward"),
                        List.of("done", "end", "null", "end"),
                        List.of("triage", "supervisor", "escalate", "escalate"),
                        List.of("supervisor", "triage", "route:triage", "re_route"),
                        List.of("supervisor", "done", "route:done", "re_route")));
    }

    @Test
    void supervisorWithdrawnRunsTheEscalatedNodeAgainWhenTheGateSendsItsFeederBack() throws Exception {
        GraphTemplate t = copy("e2e-supervisor-withdrawn");
        Map<String, TemplateNode> nodes = nodesByLabel(t);
        TemplateNode triage = nodes.get("triage");

        assertThat(nodeDefRepo
                        .findById(triage.getNodeDefinitionId())
                        .orElseThrow()
                        .getExecutorType())
                .isEqualTo(ExecutorType.ai);
        assertThat(objectMapper
                        .readTree(triage.getConfigOverrides())
                        .path("prompt_template")
                        .asText())
                .as("escalates on its first pass only")
                .isEqualTo(MOCK + " gate_approve --decision escalate --escalate-after 2 --escalate-decision approved"
                        + " --artifact escalation.md");
        assertThat(nodeDefRepo
                        .findById(nodes.get("review").getNodeDefinitionId())
                        .orElseThrow()
                        .getExecutorType())
                .as("the spec decides when draft runs again")
                .isEqualTo(ExecutorType.human);
        assertThat(edgesOf(t))
                .isEqualTo(Set.of(
                        List.of("start", "draft", "null", "forward"),
                        List.of("draft", "triage", "null", "forward"),
                        List.of("draft", "review", "null", "forward"),
                        List.of("triage", "finish", "approved", "forward"),
                        List.of("review", "finish", "approved", "forward"),
                        List.of("review", "draft", "rejected", "send_back"),
                        List.of("finish", "end", "null", "end"),
                        List.of("triage", "supervisor", "escalate", "escalate"),
                        List.of("supervisor", "start", "route:start", "re_route"),
                        List.of("supervisor", "draft", "route:draft", "re_route"),
                        List.of("supervisor", "triage", "route:triage", "re_route"),
                        List.of("supervisor", "review", "route:review", "re_route"),
                        List.of("supervisor", "finish", "route:finish", "re_route")));
    }

    @Test
    void multiRepoPipelineFansOutThroughOneNode() {
        Set<List<String>> edges = edgesOf(copy("e2e-multi-repo-pipeline"));

        assertThat(edges)
                .contains(
                        List.of("review_gate", "fan_out", "approved", "forward"),
                        List.of("fan_out", "implement_repo_1", "null", "forward"),
                        List.of("fan_out", "implement_repo_2", "null", "forward"),
                        List.of("code_review", "fan_out", "rejected", "send_back"),
                        List.of("review_gate", "spec_node", "rejected", "send_back"));
    }

    @Test
    void everyE2eTemplateDeclaresKindsAndValidates() {
        List<GraphTemplate> templates = templateRepo.findAll().stream()
                .filter(t -> t.getVersion() == E2eTestDataSeeder.VERSION
                        && t.getGraphId().startsWith("e2e-"))
                .toList();

        assertThat(templates.size())
                .as("the e2e templates at the current version")
                .isGreaterThanOrEqualTo(32);
        for (GraphTemplate t : templates) {
            List<TemplateEdge> edges = edgeRepo.findByGraphTemplateId(t.getId());
            assertThat(edges).as(t.getGraphId()).allSatisfy(e -> assertThat(e.getKind())
                    .as("%s edge kind", t.getGraphId())
                    .isNotNull());
            assertThat(templateNodeRepo.findByGraphTemplateId(t.getId()))
                    .as("%s End nodes", t.getGraphId())
                    .filteredOn(n -> "end".equals(n.getLabel()))
                    .hasSizeLessThanOrEqualTo(1);
            assertThat(graphValidationService
                            .validate(templateNodeRepo.findByGraphTemplateId(t.getId()), edges)
                            .errors())
                    .as(t.getGraphId())
                    .isEmpty();
        }
    }

    private void assertHoldInputs(String graphId, String... names) throws Exception {
        JsonNode schema = objectMapper.readTree(copy(graphId).getInputSchema());
        for (String name : names) {
            assertThat(schema).as("%s declares %s", graphId, name).anySatisfy(field -> {
                assertThat(field.path("name").asText()).isEqualTo(name);
                assertThat(field.path("default").asText()).isEqualTo("0");
            });
        }
    }

    /** Agent nodes run the probe under their own label, unless promptOverrides names another prompt. */
    private void assertSessionTemplate(String graphId, Set<List<String>> edges, Map<String, String> promptOverrides)
            throws Exception {
        GraphTemplate t = copy(graphId);
        assertThat(t.isSystem()).as(graphId).isTrue();
        assertThat(objectMapper.readTree(t.getInputSchema()))
                .as("%s runs on a project the spec passes in", graphId)
                .anySatisfy(field -> assertThat(field.path("name").asText()).isEqualTo("software_project_id"));
        assertThat(edgesOf(t)).as(graphId).isEqualTo(edges);
        for (TemplateNode node : templateNodeRepo.findByGraphTemplateId(t.getId())) {
            var def = nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow();
            if (!ExecutorType.launchesAgent(def.getExecutorType().name())) {
                continue;
            }
            String override = objectMapper
                    .readTree(node.getConfigOverrides())
                    .path("prompt_template")
                    .asText(null);
            assertThat(override == null ? def.getPromptTemplate() : override)
                    .as("%s/%s", graphId, node.getLabel())
                    .isEqualTo(promptOverrides.getOrDefault(node.getLabel(), MOCK + " session_probe {node.label}"));
        }
        assertThat(graphValidationService
                        .validate(
                                templateNodeRepo.findByGraphTemplateId(t.getId()),
                                edgeRepo.findByGraphTemplateId(t.getId()))
                        .errors())
                .as(graphId)
                .isEmpty();
    }

    private GraphTemplate copy(String graphId) {
        return templateRepo
                .findByGraphIdAndVersion(graphId, E2eTestDataSeeder.VERSION)
                .orElseThrow(() -> new AssertionError(graphId + " v" + E2eTestDataSeeder.VERSION + " was not seeded"));
    }

    private GraphTemplate production(String graphId) {
        return templateRepo.findFirstByGraphIdOrderByVersionDesc(graphId).orElseThrow();
    }

    private void assertTemplateMatches(GraphTemplate copy, GraphTemplate production, String productionSchema)
            throws Exception {
        assertThat(copy.isSystem()).as("every org's runs resolve to the copy").isTrue();
        assertThat(objectMapper.readTree(copy.getInputSchema()))
                .as("the schema decides which repos a run resolves")
                .isEqualTo(objectMapper.readTree(productionSchema))
                .isEqualTo(objectMapper.readTree(production.getInputSchema()));
        assertThat(copy.getPromptInputKey()).isEqualTo(production.getPromptInputKey());

        assertThat(edgesOf(copy)).isEqualTo(edgesOf(production));
        Map<String, TemplateNode> copyNodes = nodesByLabel(copy);
        Map<String, TemplateNode> productionNodes = nodesByLabel(production);
        assertThat(copyNodes.keySet()).isEqualTo(productionNodes.keySet());
        for (String label : productionNodes.keySet()) {
            TemplateNode c = copyNodes.get(label);
            TemplateNode p = productionNodes.get(label);
            assertThat(c.isEntrypoint()).as(label).isEqualTo(p.isEntrypoint());
            assertThat(json(c.getRequiredInputArtifacts())).as(label).isEqualTo(json(p.getRequiredInputArtifacts()));
            assertThat(nodeDefName(c)).as(label).isEqualTo(nodeDefName(p));
        }
    }

    /** Each mocked label is production's config plus a mock-runtime directive prompt, on the production `ai` type. */
    private void assertConfigsMatch(GraphTemplate copy, GraphTemplate production, Map<String, String> mockCommands)
            throws Exception {
        Map<String, TemplateNode> copyNodes = nodesByLabel(copy);
        Map<String, TemplateNode> productionNodes = nodesByLabel(production);
        for (String label : productionNodes.keySet()) {
            ObjectNode copyConfig =
                    (ObjectNode) objectMapper.readTree(copyNodes.get(label).getConfigOverrides());
            ObjectNode productionConfig = (ObjectNode)
                    objectMapper.readTree(productionNodes.get(label).getConfigOverrides());
            String command = mockCommands.get(label);
            if (command != null) {
                assertThat(copyConfig.has("executor_type")).as(label).isFalse();
                assertThat(copyConfig.has("command")).as(label).isFalse();
                assertThat(copyConfig.path("prompt_template").asText())
                        .as(label)
                        .isEqualTo(command);
                copyConfig.remove("prompt_template");
                if (NO_PR_LABELS.contains(label)) {
                    assertThat(copyConfig.path("needs_pr").asText()).as(label).isEqualTo("false");
                    copyConfig.remove("needs_pr");
                    productionConfig.remove("needs_pr");
                }
            }
            assertThat(copyConfig).as(label).isEqualTo(productionConfig);
        }
    }

    private void assertRunsOnlyTheMockRuntimeAndValidates(GraphTemplate copy) throws Exception {
        for (TemplateNode node : templateNodeRepo.findByGraphTemplateId(copy.getId())) {
            String type = nodeDefRepo
                    .findById(node.getNodeDefinitionId())
                    .orElseThrow()
                    .getExecutorType()
                    .name();
            if (ExecutorType.launchesAgent(type)) {
                assertThat(objectMapper
                                .readTree(node.getConfigOverrides())
                                .path("prompt_template")
                                .asText())
                        .as("agent node %s", node.getLabel())
                        .startsWith("mock-runtime: ");
            }
        }
        assertThat(graphValidationService
                        .validate(
                                templateNodeRepo.findByGraphTemplateId(copy.getId()),
                                edgeRepo.findByGraphTemplateId(copy.getId()))
                        .errors())
                .isEmpty();
    }

    /** Compared parsed: a row read back from the database comes normalized by its jsonb column. */
    private JsonNode json(String value) throws Exception {
        return value == null ? null : objectMapper.readTree(value);
    }

    private Map<String, TemplateNode> nodesByLabel(GraphTemplate t) {
        return templateNodeRepo.findByGraphTemplateId(t.getId()).stream()
                .collect(Collectors.toMap(TemplateNode::getLabel, Function.identity(), (a, b) -> a, TreeMap::new));
    }

    private String nodeDefName(TemplateNode node) {
        return nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow().getName();
    }

    private Set<List<String>> edgesOf(GraphTemplate t) {
        Map<UUID, String> labelById = templateNodeRepo.findByGraphTemplateId(t.getId()).stream()
                .collect(Collectors.toMap(TemplateNode::getId, TemplateNode::getLabel));
        return edgeRepo.findByGraphTemplateId(t.getId()).stream()
                .map((TemplateEdge e) -> List.of(
                        labelById.get(e.getSourceNodeId()),
                        labelById.get(e.getTargetNodeId()),
                        String.valueOf(e.getCondition()),
                        String.valueOf(e.getKind())))
                .collect(Collectors.toSet());
    }
}
