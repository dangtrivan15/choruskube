package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.service.GraphValidationService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class BaseStoryRunSeederTest extends SharedContextTest {

    @Autowired
    private BaseStoryRunSeeder seeder;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository edgeRepo;

    @Autowired
    private GraphValidationService graphValidationService;

    @Autowired
    private ObjectMapper objectMapper;

    private GraphTemplate template() {
        return templateRepo
                .findByGraphIdAndVersion(GraphIds.STORY_RUN, BaseStoryRunSeeder.VERSION)
                .orElseThrow();
    }

    private Map<String, TemplateNode> nodesByLabel() {
        return templateNodeRepo.findByGraphTemplateId(template().getId()).stream()
                .collect(Collectors.toMap(TemplateNode::getLabel, Function.identity()));
    }

    private NodeDefinition definition(String label) {
        return nodeDefRepo
                .findById(nodesByLabel().get(label).getNodeDefinitionId())
                .orElseThrow();
    }

    // What VERSION 4 seeds: its prompts, node configs, input specs and graph. A stored version is
    // never re-seeded, so a change here without a bump leaves existing databases on the old
    // template: bump VERSION and update both pins together.
    private static final int PINNED_VERSION = 4;
    private static final String PINNED_SHA256 = "909e0b3d6377cd7d4d72c3cd93a5442b738e208e5fa4a1f6b6e5acfd734c21b1";

    @Test
    void versionTripwire() throws Exception {
        assertThat(SeededTemplateDigest.sha256(BaseStoryRunSeeder::new))
                .as("seeded content changed: bump BaseStoryRunSeeder.VERSION and re-pin PINNED_SHA256 with it")
                .isEqualTo(PINNED_SHA256);
        assertThat(BaseStoryRunSeeder.VERSION)
                .as("a VERSION bump re-pins PINNED_SHA256 to what the new version seeds")
                .isEqualTo(PINNED_VERSION);
        assertThat(templateRepo.findByGraphIdAndVersion("story-run", PINNED_VERSION))
                .isPresent();
    }

    @Test
    void wiring() {
        var nodes = templateNodeRepo.findByGraphTemplateId(template().getId());
        var edges = edgeRepo.findByGraphTemplateId(template().getId());
        assertThat(nodes).hasSize(8);
        // 14 declared, an escalate from each of the 3 agent nodes, a re_route to each of the 6 others.
        assertThat(edges).hasSize(23);
        assertThat(nodes.stream().filter(TemplateNode::isEntrypoint))
                .extracting(TemplateNode::getLabel)
                .containsExactly(StoryRunGraph.PLAN);

        Map<UUID, String> labelById =
                nodes.stream().collect(Collectors.toMap(TemplateNode::getId, TemplateNode::getLabel));
        assertThat(edges.stream()
                        .filter(e -> labelById.get(e.getTargetNodeId()).equals(StoryRunGraph.SUPERVISOR))
                        .map(e -> labelById.get(e.getSourceNodeId())))
                .as("every agent node escalates; no human or script node does")
                .containsExactlyInAnyOrder(StoryRunGraph.PLAN, StoryRunGraph.BUILD, StoryRunGraph.REVIEW);
        assertThat(edges.stream()
                        .filter(e -> labelById.get(e.getSourceNodeId()).equals(StoryRunGraph.SUPERVISOR))
                        .map(e -> e.getCondition()))
                .containsExactlyInAnyOrder(
                        "route:plan",
                        "route:approve_plan",
                        "route:build",
                        "route:review",
                        "route:test",
                        "route:final_approval");
    }

    @Test
    void passesGraphValidation() {
        var nodes = templateNodeRepo.findByGraphTemplateId(template().getId());
        var edges = edgeRepo.findByGraphTemplateId(template().getId());
        assertThat(graphValidationService.validate(nodes, edges).errors()).isEmpty();
    }

    @Test
    void idempotentSecondRun() throws Exception {
        seeder.run(null);
        assertThat(templateRepo.findAllByGraphId(GraphIds.STORY_RUN)).hasSize(1);
        assertThat(storyRunNodeDefsNamed("Build Story")).isEqualTo(1);
    }

    @Test
    void definitionsCarryExecutorModelAndTimeout() {
        record Expected(String name, ExecutorType type, String model, int timeoutSeconds) {}
        Map<String, Expected> expected = Map.of(
                StoryRunGraph.PLAN, new Expected("Plan Story", ExecutorType.ai, ModelTiers.DEEP, 3600),
                StoryRunGraph.APPROVE_PLAN,
                        new Expected("Approve Plan", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds()),
                StoryRunGraph.BUILD, new Expected("Build Story", ExecutorType.ai, ModelTiers.FAST, 43200),
                StoryRunGraph.REVIEW, new Expected("Review Story", ExecutorType.ai, null, 10800),
                StoryRunGraph.TEST, new Expected("Test Story", ExecutorType.script, null, 7200),
                StoryRunGraph.FINAL_APPROVAL,
                        new Expected(
                                "Final Approval", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds()),
                StoryRunGraph.SUPERVISOR,
                        new Expected("Supervisor", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds()));

        expected.forEach((label, want) -> {
            NodeDefinition def = definition(label);
            assertThat(new Expected(def.getName(), def.getExecutorType(), def.getModel(), def.getTimeoutSeconds()))
                    .as(label)
                    .isEqualTo(want);
        });
        assertThat(definition(StoryRunGraph.PLAN).getPromptTemplate()).isEqualTo(StoryRunPrompts.PLAN_PROMPT);
        assertThat(definition(StoryRunGraph.BUILD).getPromptTemplate()).isEqualTo(StoryRunPrompts.BUILD_PROMPT);
        assertThat(definition(StoryRunGraph.REVIEW).getPromptTemplate()).isEqualTo(StoryRunPrompts.REVIEW_PROMPT);
    }

    @Test
    void agentNodesDeclareTheirOutputs() throws Exception {
        assertThat(outputsOf(StoryRunGraph.PLAN))
                .containsExactlyInAnyOrderEntriesOf(Map.of(
                        "plan.md", true,
                        "story_tasks.json", true,
                        "roadmap_candidates.json", false,
                        "maps.json", false));
        assertThat(outputsOf(StoryRunGraph.BUILD))
                .containsExactlyInAnyOrderEntriesOf(Map.of("summary.md", true, "roadmap_candidates.json", false));
        assertThat(outputsOf(StoryRunGraph.REVIEW))
                .containsExactlyInAnyOrderEntriesOf(Map.of("review.md", true, "roadmap_candidates.json", false));
    }

    @Test
    void eachNodeReadsWhatItsPromptNames() throws Exception {
        var nodes = nodesByLabel();
        assertThat(inputsOf(nodes.get(StoryRunGraph.PLAN)))
                .containsExactlyInAnyOrder(
                        "plan/plan.md",
                        "plan/story_tasks.json",
                        "plan/maps.json",
                        "build/summary.md",
                        "review/review.md");
        assertThat(inputsOf(nodes.get(StoryRunGraph.APPROVE_PLAN)))
                .containsExactlyInAnyOrder(
                        "plan/plan.md*", "plan/story_tasks.json*", "plan/roadmap_candidates.json", "plan/maps.json");
        assertThat(inputsOf(nodes.get(StoryRunGraph.BUILD)))
                .containsExactlyInAnyOrder(
                        "plan/plan.md*",
                        "plan/story_tasks.json*",
                        "plan/maps.json",
                        "build/summary.md",
                        "build/roadmap_candidates.json",
                        "review/review.md",
                        "test/test_report.md",
                        "test/test_output.txt");
        assertThat(inputsOf(nodes.get(StoryRunGraph.REVIEW)))
                .containsExactlyInAnyOrder(
                        "plan/plan.md*",
                        "build/summary.md*",
                        "build/roadmap_candidates.json",
                        "review/review.md",
                        "review/roadmap_candidates.json");
        assertThat(inputsOf(nodes.get(StoryRunGraph.FINAL_APPROVAL)))
                .containsExactlyInAnyOrder(
                        "build/summary.md*",
                        "build/roadmap_candidates.json",
                        "review/review.md*",
                        "review/roadmap_candidates.json");
        assertThat(nodes.get(StoryRunGraph.TEST).getRequiredInputArtifacts()).isNull();
        assertThat(nodes.get(StoryRunGraph.SUPERVISOR).getRequiredInputArtifacts())
                .isNull();
    }

    @Test
    void templateStartsOnlyFromAStory() throws Exception {
        GraphTemplate t = template();
        assertThat(t.getName()).isEqualTo("Story Run");
        assertThat(t.getPromptInputKey()).isEqualTo("story_request");
        assertThat(t.isSystem()).isTrue();
        assertThat(t.getDescription()).isNotBlank();

        Map<String, JsonNode> fields = new HashMap<>();
        objectMapper
                .readTree(t.getInputSchema())
                .forEach(f -> fields.put(f.get("name").asText(), f));
        assertThat(fields).containsOnlyKeys("software_project_id", "story_request", "story_id", "epic_id");
        assertThat(fields.get("software_project_id").get("type").asText()).isEqualTo("software_project_id");
        for (String name : List.of("story_request", "story_id", "epic_id")) {
            assertThat(fields.get(name).get("type").asText()).as(name).isEqualTo("textarea");
        }
        assertThat(fields.values())
                .as("the prompts read every one of them, and an absent value fails the node")
                .allSatisfy(f -> assertThat(f.get("required").asBoolean()).isTrue());
    }

    /**
     * Rows with this name, minus those another template's nodes use: the e2e copy of Story Run
     * reuses these names. A row no template uses still counts, so a leaked re-seed is caught.
     */
    private long storyRunNodeDefsNamed(String name) {
        Set<UUID> ourTemplateIds = templateRepo.findAllByGraphId(GraphIds.STORY_RUN).stream()
                .map(GraphTemplate::getId)
                .collect(Collectors.toSet());
        Set<UUID> usedByOtherTemplates = templateNodeRepo.findAll().stream()
                .filter(tn -> !ourTemplateIds.contains(tn.getGraphTemplateId()))
                .map(TemplateNode::getNodeDefinitionId)
                .collect(Collectors.toSet());
        return nodeDefRepo.findAll().stream()
                .filter(nd -> name.equals(nd.getName()) && !usedByOtherTemplates.contains(nd.getId()))
                .count();
    }

    /** Each declared output file and whether it is required. */
    private Map<String, Boolean> outputsOf(String label) throws Exception {
        Map<String, Boolean> outputs = new HashMap<>();
        for (JsonNode file :
                objectMapper.readTree(definition(label).getOutputSpec()).get("files")) {
            outputs.put(file.get("name").asText(), file.path("required").asBoolean(false));
        }
        return outputs;
    }

    /** {@code <label>/<file>} for every artifact the node reads, with {@code *} on the required ones. */
    private List<String> inputsOf(TemplateNode node) throws Exception {
        List<String> inputs = new ArrayList<>();
        for (JsonNode group : objectMapper.readTree(node.getRequiredInputArtifacts())) {
            for (JsonNode artifact : group.get("artifacts")) {
                inputs.add(group.get("template_node_label").asText() + "/"
                        + artifact.get("name").asText()
                        + (artifact.path("required").asBoolean(false) ? "*" : ""));
            }
        }
        return inputs;
    }
}
