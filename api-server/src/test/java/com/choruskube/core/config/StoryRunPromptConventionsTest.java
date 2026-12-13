package com.choruskube.core.config;

import static com.choruskube.core.config.StoryRunPrompts.BUILD_PROMPT;
import static com.choruskube.core.config.StoryRunPrompts.PLAN_PROMPT;
import static com.choruskube.core.config.StoryRunPrompts.REPOSITORY_PARAGRAPH;
import static com.choruskube.core.config.StoryRunPrompts.REVIEW_PROMPT;
import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.model.StoryRunConfig;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The prompts are the only place the coordinator's Task contract reaches an agent, so a missing
 * clause is silent until the server refuses a move or Build's finish.
 */
class StoryRunPromptConventionsTest {

    /** The orchestrator's placeholder syntax: any match it cannot resolve fails the node. */
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([a-zA-Z_][a-zA-Z0-9_.]*)\\}");

    static final Set<String> SUPPLIED_PLACEHOLDERS = Set.of(
            "run.story_request", "run.story_id", "run.epic_id", "review_history", "node.config.max_parallel_tasks");

    private static String collapsed(String prompt) {
        return prompt.replaceAll("\\s+", " ");
    }

    private static String prompt(String name) {
        return switch (name) {
            case "plan" -> PLAN_PROMPT;
            case "build" -> BUILD_PROMPT;
            case "review" -> REVIEW_PROMPT;
            default -> throw new IllegalArgumentException(name);
        };
    }

    @Test
    void buildPromptCarriesTheCoordinatorContract() {
        assertThat(BUILD_PROMPT)
                .contains(
                        "list-story-tasks",
                        "--state",
                        "ChorusKube-Task: <task id>",
                        "-task-<task id>",
                        "report-result built",
                        "report-result replan",
                        "report-result blocked",
                        "Never report a Task done");
    }

    @Test
    void buildPromptRendersTheParallelCapFromItsNodeConfig() {
        assertThat(BUILD_PROMPT).contains("{node.config." + StoryRunConfig.MAX_PARALLEL_TASKS_KEY + "}");
    }

    @Test
    void planPromptWritesTheTaskSetFile() {
        assertThat(PLAN_PROMPT).contains("story_tasks.json", "\"keep\"", "\"drop\"", "report-result ready");
    }

    @Test
    void planPromptExploresTheReposAsStoryDesignDoes() {
        assertThat(REPOSITORY_PARAGRAPH).contains("Repository workspace", "`ask_repos`");
        assertThat(PLAN_PROMPT).contains(REPOSITORY_PARAGRAPH);
        assertThat(StoryDesignPrompts.DRAFT_STORY_SPEC_PROMPT).contains(REPOSITORY_PARAGRAPH);
    }

    @Test
    void reviewPromptReRecordsMergedCommits() {
        assertThat(collapsed(REVIEW_PROMPT)).contains("--state merged", "Reasoning for fixes", "report-result revised");
    }

    @Test
    void reviewReworkTakesOnlyMovesTheServerAllows() {
        assertThat(collapsed(REVIEW_PROMPT))
                .as("started -> merged is refused; a rework passes through built")
                .contains("report it started, then built with its Task branch, then merged");
    }

    @ParameterizedTest
    @ValueSource(strings = {"build", "review"})
    void branchReportsNameTheRepoAsTheRunNamesIt(String name) {
        assertThat(collapsed(prompt(name)))
                .as("the server accepts only a repo of the run, by the name config.json gives it")
                .contains("<repo> is the repo's \"name\" in /workspace/config.json \"repos\"");
    }

    @Test
    void buildPromptSaysAMoveReplacesTheRecordedBranches() {
        assertThat(collapsed(BUILD_PROMPT))
                .contains("Each report replaces the Task's recorded branches")
                .contains("started clears them");
    }

    @ParameterizedTest
    @ValueSource(strings = {"plan", "build", "review"})
    void everyPlaceholderIsOneTheServerSupplies(String name) {
        Set<String> found = new LinkedHashSet<>();
        Matcher m = PLACEHOLDER.matcher(prompt(name));
        while (m.find()) {
            found.add(m.group(1));
        }
        assertThat(found).isSubsetOf(SUPPLIED_PLACEHOLDERS).contains("run.story_request", "review_history");
    }

    @ParameterizedTest
    @ValueSource(strings = {"plan", "build", "review"})
    void staysVendorNeutral(String name) {
        assertThat(prompt(name)).doesNotContainPattern("(?i)claude|anthropic");
    }
}
