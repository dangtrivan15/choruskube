package com.choruskube.core.config;

import static java.util.Map.entry;
import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class RepoSessionsTemplatesTest extends SharedContextTest {

    private static final Map<String, Integer> LATEST_VERSION = Map.of(
            GraphIds.STORY_DESIGN, BaseStoryDesignSeeder.VERSION,
            GraphIds.TASK_DELIVERY, BaseTaskDeliverySeeder.VERSION,
            GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION,
            GraphIds.ROADMAP_PROVISIONER, BaseRoadmapProvisionerSeeder.VERSION);

    /** The node in each template that explores the repos before writing. */
    private static final Map<String, String> EXPLORING_NODE = Map.ofEntries(
            entry(GraphIds.STORY_DESIGN, StoryDesignGraph.DRAFT),
            entry(GraphIds.TASK_DELIVERY, TaskDeliveryGraph.ANALYZE),
            entry(GraphIds.FEATURE_DEVELOPMENT, "draft_spec_and_plan"),
            entry(GraphIds.ROADMAP_PROVISIONER, "roadmap_analyzer"));

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private ObjectMapper objectMapper;

    private record SeededNode(String graphId, String label, ExecutorType executor, String config, String prompt) {

        String name() {
            return graphId + "/" + label;
        }

        /** The prompt with every whitespace run made one space, so a phrase matches across a line wrap. */
        String collapsedPrompt() {
            return prompt == null ? "" : prompt.replaceAll("\\s+", " ");
        }

        /** Keeps a failure's list of nodes readable: the prompts run to thousands of lines. */
        @Override
        public String toString() {
            return name();
        }
    }

    private List<SeededNode> latestNodes() {
        List<SeededNode> nodes = new ArrayList<>();
        LATEST_VERSION.forEach((graphId, version) -> {
            var template =
                    templateRepo.findByGraphIdAndVersion(graphId, version).orElseThrow();
            for (TemplateNode node : templateNodeRepo.findByGraphTemplateId(template.getId())) {
                var def = nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow();
                nodes.add(new SeededNode(
                        graphId,
                        node.getLabel(),
                        def.getExecutorType(),
                        node.getConfigOverrides(),
                        def.getPromptTemplate()));
            }
        });
        return nodes;
    }

    private String repoSessions(SeededNode node) {
        if (node.config() == null) {
            return null;
        }
        try {
            return objectMapper.readTree(node.config()).path("repo_sessions").textValue();
        } catch (Exception e) {
            throw new IllegalStateException(node.name() + ": config is not JSON", e);
        }
    }

    @Test
    void everyAiNodeTurnsRepoSessionsOn() {
        List<SeededNode> ai = latestNodes().stream()
                .filter(n -> n.executor() == ExecutorType.ai)
                .toList();
        assertThat(ai).extracting(SeededNode::graphId).containsAll(LATEST_VERSION.keySet());
        assertThat(ai).allSatisfy(n -> assertThat(repoSessions(n))
                .as("%s: the entrypoint starts per-repo sessions only on the string \"true\"", n.name())
                .isEqualTo("true"));
    }

    @Test
    void scriptAndHumanNodesDoNot() {
        List<SeededNode> others = latestNodes().stream()
                .filter(n -> n.executor() != ExecutorType.ai)
                .toList();
        assertThat(others).extracting(SeededNode::executor).contains(ExecutorType.script, ExecutorType.human);
        assertThat(others).allSatisfy(n -> assertThat(repoSessions(n))
                .as("%s runs no agent session", n.name())
                .isNull());
    }

    @Test
    void noPromptStillDispatchesPerRepoTaskSubagents() {
        assertThat(latestNodes()).allSatisfy(n -> assertThat(n.collapsedPrompt())
                .as("%s: a Task subagent cannot start in a repo's root, so the repo's settings never load", n.name())
                .doesNotContain("Task subagents — one per repo")
                .doesNotContain("dispatch Task subagents to examine multiple repos")
                .doesNotContain("dispatch Task subagents to open PRs"));
    }

    @Test
    void promptsPointAtTheRepositoryWorkspaceSection() {
        List<SeededNode> exploring = exploringNodes();
        assertThat(exploring)
                .extracting(SeededNode::graphId)
                .containsExactlyInAnyOrderElementsOf(EXPLORING_NODE.keySet());
        assertThat(exploring).allSatisfy(n -> assertThat(n.collapsedPrompt())
                .as("%s: the system prompt's section is what says how to work in the repos", n.name())
                .contains("Repository workspace"));
    }

    @Test
    void exploringAndImplementPromptsNameAskRepos() {
        List<SeededNode> nodes = new ArrayList<>(exploringNodes());
        latestNodes().stream()
                .filter(n -> n.label().equals(TaskDeliveryGraph.IMPLEMENT))
                .forEach(nodes::add);
        assertThat(nodes).as("four exploring nodes and two Implement nodes").hasSize(6);
        assertThat(nodes).allSatisfy(n -> assertThat(n.collapsedPrompt())
                .as("%s: the root loads a deferred tool only by searching for its name", n.name())
                .contains("`ask_repos`"));
    }

    private List<SeededNode> exploringNodes() {
        return latestNodes().stream()
                .filter(n -> n.label().equals(EXPLORING_NODE.get(n.graphId())))
                .toList();
    }
}
