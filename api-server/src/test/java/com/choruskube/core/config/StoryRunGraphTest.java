package com.choruskube.core.config;

import static com.choruskube.core.config.StoryRunGraph.APPROVED;
import static com.choruskube.core.config.StoryRunGraph.APPROVE_PLAN;
import static com.choruskube.core.config.StoryRunGraph.BLOCKED;
import static com.choruskube.core.config.StoryRunGraph.BUILD;
import static com.choruskube.core.config.StoryRunGraph.BUILT;
import static com.choruskube.core.config.StoryRunGraph.END;
import static com.choruskube.core.config.StoryRunGraph.FAILED;
import static com.choruskube.core.config.StoryRunGraph.FINAL_APPROVAL;
import static com.choruskube.core.config.StoryRunGraph.PASSED;
import static com.choruskube.core.config.StoryRunGraph.PLAN;
import static com.choruskube.core.config.StoryRunGraph.READY;
import static com.choruskube.core.config.StoryRunGraph.REDRAFT;
import static com.choruskube.core.config.StoryRunGraph.REPLAN;
import static com.choruskube.core.config.StoryRunGraph.REREVIEW;
import static com.choruskube.core.config.StoryRunGraph.REVIEW;
import static com.choruskube.core.config.StoryRunGraph.REVISED;
import static com.choruskube.core.config.StoryRunGraph.SUPERVISOR;
import static com.choruskube.core.config.StoryRunGraph.TEST;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;

/** The e2e seeder reuses this wiring with per-label mock config; the merge must stay per label. */
class StoryRunGraphTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static InMemoryGraph seeded(Map<String, String> extraConfigByLabel) {
        InMemoryGraph graph = new InMemoryGraph();
        StoryRunGraph.seed(graph.writer, graph.template, extraConfigByLabel);
        return graph;
    }

    @Test
    void seedsEveryLabelOnceWithPlanAsTheEntry() {
        InMemoryGraph graph = seeded(Map.of());

        assertThat(graph.nodes())
                .extracting(TemplateNode::getLabel)
                .containsExactlyInAnyOrder(PLAN, APPROVE_PLAN, BUILD, REVIEW, TEST, FINAL_APPROVAL, SUPERVISOR, END);
        assertThat(graph.nodes().stream().filter(TemplateNode::isEntrypoint))
                .extracting(TemplateNode::getLabel)
                .containsExactly(PLAN);
    }

    @Test
    void declaresExactlyTheStoryRunEdges() {
        InMemoryGraph graph = seeded(Map.of());
        Map<UUID, String> labelById =
                graph.nodes().stream().collect(Collectors.toMap(TemplateNode::getId, TemplateNode::getLabel));

        assertThat(graph.edges())
                .extracting(
                        e -> labelById.get(e.getSourceNodeId()),
                        e -> labelById.get(e.getTargetNodeId()),
                        TemplateEdge::getCondition,
                        TemplateEdge::getKind)
                .containsExactlyInAnyOrder(
                        tuple(PLAN, APPROVE_PLAN, READY, EdgeKind.forward),
                        tuple(APPROVE_PLAN, BUILD, APPROVED, EdgeKind.forward),
                        tuple(APPROVE_PLAN, PLAN, REDRAFT, EdgeKind.send_back),
                        tuple(APPROVE_PLAN, END, BLOCKED, EdgeKind.end),
                        tuple(BUILD, REVIEW, BUILT, EdgeKind.forward),
                        tuple(BUILD, PLAN, REPLAN, EdgeKind.send_back),
                        tuple(BUILD, END, BLOCKED, EdgeKind.end),
                        tuple(REVIEW, TEST, APPROVED, EdgeKind.forward),
                        tuple(REVIEW, REVIEW, REVISED, EdgeKind.send_back),
                        tuple(REVIEW, PLAN, REPLAN, EdgeKind.send_back),
                        tuple(TEST, FINAL_APPROVAL, PASSED, EdgeKind.forward),
                        tuple(TEST, BUILD, FAILED, EdgeKind.send_back),
                        tuple(FINAL_APPROVAL, END, APPROVED, EdgeKind.end),
                        tuple(FINAL_APPROVAL, REVIEW, REREVIEW, EdgeKind.send_back));
    }

    @Test
    void decisionConstantsAreTheContractsValues() {
        assertThat(new String[] {READY, APPROVED, REDRAFT, BLOCKED, BUILT, REPLAN, REVISED, PASSED, FAILED, REREVIEW})
                .containsExactly(
                        "ready",
                        "approved",
                        "redraft",
                        "blocked",
                        "built",
                        "replan",
                        "revised",
                        "passed",
                        "failed",
                        "rereview");
        assertThat(new String[] {PLAN, APPROVE_PLAN, BUILD, REVIEW, TEST, FINAL_APPROVAL, SUPERVISOR, END})
                .containsExactly(
                        "plan", "approve_plan", "build", "review", "test", "final_approval", "supervisor", "end");
    }

    @Test
    void hasNoQuestionsNode() {
        InMemoryGraph graph = seeded(Map.of());

        assertThat(graph.nodes()).extracting(TemplateNode::getLabel).noneMatch(label -> label.toLowerCase()
                .contains("question"));
        assertThat(graph.edges())
                .as("Plan has no `ask` edge until a Questions node exists")
                .extracting(TemplateEdge::getCondition)
                .doesNotContain("ask");
    }

    @Test
    void eachNodeCarriesItsTuning() throws Exception {
        InMemoryGraph graph = seeded(Map.of());

        Map<String, String> expected = Map.of(
                PLAN, "{\"loop_group\":\"story-plan\",\"effort\":\"xhigh\",\"repo_sessions\":\"true\"}",
                APPROVE_PLAN,
                        "{\"loop_group\":\"story-plan\",\"materialize\":\"roadmap_extension\","
                                + "\"story_task_set\":\"seed\"}",
                BUILD,
                        "{\"loop_group\":\"story-build\",\"needs_branch\":\"true\",\"needs_pr\":\"true\","
                                + "\"effort\":\"high\",\"repo_sessions\":\"true\",\"max_turns\":\"400\","
                                + "\"story_task_check\":true,\"max_parallel_tasks\":3}",
                REVIEW,
                        "{\"loop_group\":\"story-build\",\"needs_branch\":\"true\",\"needs_pr\":\"true\","
                                + "\"model_first_iteration\":\"deep\",\"effort_first_iteration\":\"xhigh\","
                                + "\"model_subsequent_iteration\":\"fast\",\"effort_subsequent_iteration\":\"high\","
                                + "\"repo_sessions\":\"true\"}",
                TEST,
                        "{\"loop_group\":\"story-build\",\"needs_branch\":\"true\",\"command\":\"run-all-tests\","
                                + "\"story_commit_check\":true}",
                FINAL_APPROVAL,
                        "{\"loop_group\":\"story-build\",\"materialize\":\"roadmap_extension\","
                                + "\"merge_pull_requests\":\"squash\","
                                + "\"drift_recheck\":{\"route\":\"rereview\",\"stamp\":\"always\"}}",
                SUPERVISOR, "{\"routing_hub\":true}",
                END, "{\"end\":true}");

        for (var entry : expected.entrySet()) {
            JsonNode actual = JSON.readTree(graph.node(entry.getKey()).getConfigOverrides());
            assertThat(actual).as(entry.getKey()).isEqualTo(JSON.readTree(entry.getValue()));
        }
    }

    @Test
    void mapsTravelFromPlanToApprovePlanAndBuildAsOneOptionalFile() throws Exception {
        InMemoryGraph graph = seeded(Map.of());

        JsonNode outputs = JSON.readTree(graph.definition(PLAN).getOutputSpec()).get("files");
        assertThat(outputs)
                .filteredOn(f -> "maps.json".equals(f.get("name").asText()))
                .singleElement()
                .satisfies(f -> assertThat(f.get("required").asBoolean()).isFalse());

        for (String reader : new String[] {APPROVE_PLAN, BUILD}) {
            JsonNode groups = JSON.readTree(graph.node(reader).getRequiredInputArtifacts());
            assertThat(groups)
                    .as(reader)
                    .filteredOn(g -> PLAN.equals(g.get("template_node_label").asText()))
                    .singleElement()
                    .satisfies(g -> assertThat(g.get("artifacts"))
                            .filteredOn(a -> "maps.json".equals(a.get("name").asText()))
                            .singleElement()
                            .satisfies(a ->
                                    assertThat(a.get("required").asBoolean()).isFalse()));
        }
    }

    @Test
    void passesTheSeedTimeChecks() {
        InMemoryGraph graph = seeded(Map.of());

        assertThatCode(graph.writer::finish)
                .as("every path ends at End, only escalate edges enter the Supervisor, blocked only on end edges")
                .doesNotThrowAnyException();
    }

    @Test
    void extraConfigMergesIntoItsLabelOnly() throws Exception {
        InMemoryGraph graph = seeded(Map.of(BUILD, "{\"command\": \"mock build\", \"max_parallel_tasks\": 1}"));

        JsonNode build = JSON.readTree(graph.node(BUILD).getConfigOverrides());
        assertThat(build.get("command").asText()).isEqualTo("mock build");
        assertThat(build.get("max_parallel_tasks").asInt()).isEqualTo(1);
        assertThat(build.get("story_task_check").asBoolean()).isTrue();

        for (String other : new String[] {PLAN, APPROVE_PLAN, REVIEW, TEST, FINAL_APPROVAL}) {
            assertThat(graph.node(other).getConfigOverrides()).as(other).doesNotContain("mock build");
        }
    }

    @Test
    void unknownLabelIsRejectedBeforeAnythingIsWritten() {
        InMemoryGraph graph = new InMemoryGraph();

        assertThatThrownBy(() -> StoryRunGraph.seed(graph.writer, graph.template, Map.of("draft_spec", "{}")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("Story Run has no node labelled [draft_spec]");
        assertThat(graph.definitions()).isEmpty();
        assertThat(graph.nodes()).isEmpty();
    }
}
