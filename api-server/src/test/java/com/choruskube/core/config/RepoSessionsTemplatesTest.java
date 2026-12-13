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
import java.util.regex.Pattern;
import org.assertj.core.api.SoftAssertions;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class RepoSessionsTemplatesTest extends SharedContextTest {

    private static final Map<String, Integer> LATEST_VERSION = Map.of(
            GraphIds.STORY_DESIGN, BaseStoryDesignSeeder.VERSION,
            GraphIds.TASK_DELIVERY, BaseTaskDeliverySeeder.VERSION,
            GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION,
            GraphIds.ROADMAP_PROVISIONER, BaseRoadmapProvisionerSeeder.VERSION,
            GraphIds.STORY_RUN, BaseStoryRunSeeder.VERSION);

    /** The node in each template that explores the repos before writing. */
    private static final Map<String, String> EXPLORING_NODE = Map.ofEntries(
            entry(GraphIds.STORY_DESIGN, StoryDesignGraph.DRAFT),
            entry(GraphIds.TASK_DELIVERY, TaskDeliveryGraph.ANALYZE),
            entry(GraphIds.FEATURE_DEVELOPMENT, "draft_spec_and_plan"),
            entry(GraphIds.ROADMAP_PROVISIONER, "roadmap_analyzer"),
            entry(GraphIds.STORY_RUN, StoryRunGraph.PLAN));

    /**
     * A command that changes a repo or runs `gh`: with several repos, only that repo's session may run it. Matched
     * with or without backticks, since a prompt may name a command in plain prose.
     */
    private static final Pattern REPO_ACTION = Pattern.compile("\\b(git (add|commit|push|rebase|mv)|gh (pr|repo))\\b");

    /** A passage may defer to Code Review's fix-up passage, which carries the rule itself. */
    private static final String CODE_FIXES_POINTER = "\"Code fixes go to git\"";

    /** Where a prompt passage starts: a heading, a banner, or a bold lead-in at the start of a line. */
    private static final Pattern PASSAGE_START = Pattern.compile("(?m)^(?=## |═|\\*\\*)");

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
        assertThat(nodes).as("five exploring nodes and two Implement nodes").hasSize(7);
        assertThat(nodes).allSatisfy(n -> assertThat(n.collapsedPrompt())
                .as("%s: the root loads a deferred tool only by searching for its name", n.name())
                .contains("`ask_repos`"));
    }

    @Test
    void everyPassageThatChangesARepoOrRunsGhGoesThroughAskRepos() {
        SoftAssertions softly = new SoftAssertions();
        List<String> governed = new ArrayList<>();
        for (SeededNode n : latestNodes()) {
            if (n.executor() != ExecutorType.ai) {
                continue;
            }
            for (String passage : PASSAGE_START.split(n.prompt())) {
                if (REPO_ACTION.matcher(passage).find()) {
                    String where = n.name() + ": " + passage.lines().findFirst().orElse("");
                    governed.add(where);
                    String[] routes = n.prompt().contains("**Code fixes go to git")
                            ? new String[] {"`ask_repos`", CODE_FIXES_POINTER}
                            : new String[] {"`ask_repos`"};
                    softly.assertThat(passage)
                            .as("%s — with several repos, only the repo's own session may run this", where)
                            .containsAnyOf(routes);
                }
            }
        }
        softly.assertThat(governed)
                .as("Code Review's fix-up is among the passages checked")
                .filteredOn(w -> w.contains("/code_review: **Code fixes go to git"))
                .hasSize(2);
        softly.assertAll();
    }

    @Test
    void everyPassageNamingAskReposKeepsItToSeveralRepos() {
        SoftAssertions softly = new SoftAssertions();
        List<String> naming = new ArrayList<>();
        for (SeededNode n : latestNodes()) {
            if (n.executor() != ExecutorType.ai) {
                continue;
            }
            for (String passage : PASSAGE_START.split(n.prompt())) {
                if (passage.contains("ask_repos")) {
                    String where = n.name() + ": " + passage.lines().findFirst().orElse("");
                    naming.add(where);
                    softly.assertThat(passage.replaceAll("\\s+", " "))
                            .as("%s — a one-repo run has no ask_repos tool and does the work directly", where)
                            .contains("several repos");
                }
            }
        }
        softly.assertThat(naming).as("the passages that name ask_repos").isNotEmpty();
        softly.assertAll();
    }

    @Test
    void implementKeepsRepoWorkInThePerRepoList() {
        SoftAssertions softly = new SoftAssertions();
        List<SeededNode> implement = latestNodes().stream()
                .filter(n -> n.label().equals(TaskDeliveryGraph.IMPLEMENT))
                .toList();
        assertThat(implement).hasSize(2);
        for (SeededNode n : implement) {
            int start = n.prompt().indexOf("For each repo:\n");
            assertThat(start).as("%s has a per-repo list", n.name()).isNotNegative();
            String list = n.prompt().substring(start, n.prompt().indexOf("\n\n", start));
            softly.assertThat(list)
                    .as("%s: with several repos, only the per-repo list reaches each repo's session", n.name())
                    .contains("build errors")
                    .contains("compile or type-check");
            softly.assertThat(n.prompt().replace(list, "").replaceAll("\\s+", " "))
                    .as("%s: outside the per-repo list, the root neither edits nor pushes", n.name())
                    .doesNotContain("fix them yourself")
                    .doesNotContain("push your new commits")
                    .doesNotContain("is pushed to origin");
        }
        softly.assertAll();
    }

    @Test
    void prSectionsRunGhInEachReposSessionAndRegisterPrAtTheRoot() {
        Map<String, String> prSection = Map.of(
                TaskDeliveryGraph.IMPLEMENT, "## Opening and updating pull requests",
                TaskDeliveryGraph.CODE_REVIEW, "**Keeping pull requests current.**");
        List<SeededNode> nodes = latestNodes().stream()
                .filter(n -> prSection.containsKey(n.label()))
                .toList();
        assertThat(nodes).as("two Implement and two Code Review nodes").hasSize(4);
        assertThat(nodes).allSatisfy(n -> {
            String heading = prSection.get(n.label());
            String section = PASSAGE_START
                    .splitAsStream(n.prompt())
                    .filter(p -> p.startsWith(heading))
                    .findFirst()
                    .orElseThrow(() -> new AssertionError(n.name() + " has no passage " + heading))
                    .replaceAll("\\s+", " ");
            assertThat(section)
                    .as("%s: this sentence is what sends the section's `gh` commands to each repo's session", n.name())
                    .contains("With several repos, run the `gh` commands below in each repo's session:"
                            + " one `ask_repos` call per step, one request per repo.")
                    .as("%s: a repo session never runs register-pr", n.name())
                    .contains("`register-pr` always runs here.");
        });
    }

    private List<SeededNode> exploringNodes() {
        return latestNodes().stream()
                .filter(n -> n.label().equals(EXPLORING_NODE.get(n.graphId())))
                .toList();
    }
}
