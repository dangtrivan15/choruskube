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
    void buildPromptPointsAtTheSystemPromptsWorktreeSection() {
        assertThat(collapsed(BUILD_PROMPT)).contains("\"Story runs: Task worktrees and branches\"");
    }

    @Test
    void buildReplansAnEmptySetInsteadOfFillingIt() {
        assertThat(collapsed(BUILD_PROMPT))
                .as("the platform refuses create-task while the set is empty")
                .contains("If `list-story-tasks` prints no Task, no approved plan was applied to this run: report"
                        + " `report-result replan` at once");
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
    void planOpensWithThePlansFirstScreenAndDrawsTheMechanism() {
        assertThat(PLAN_PROMPT).contains(SpecFirstScreen.PLAN_AT_A_GLANCE);
        assertThat(collapsed(PLAN_PROMPT))
                .contains("the unnumbered `## At a glance` first")
                .contains("Every diagram sits in a ```mermaid fence")
                .contains("## Context — how the part this Story changes works today")
                .contains("as one mermaid `flowchart`")
                .contains("Mark each flaw where it sits, numbered ①, ②, ③")
                .contains("mermaid `sequenceDiagram`")
                .contains("It carries none of the flaw numbers");
    }

    @Test
    void storyPullRequestsOpenWithAGitHubSafeCopyOfThePlansDiagram() {
        assertThat(collapsed(BUILD_PROMPT))
                .contains("The body opens with `## At a glance`")
                .contains("the plan's At a glance diagram cut to the numbers this repo's change addresses")
                .contains("without its edge ids and edge classes")
                .contains("classDef added stroke-width:3px")
                .contains("classDef removed stroke-dasharray:5 5")
                .contains("classDef changed stroke-width:2px")
                .contains("never a color")
                .contains("departs from plan")
                .contains("renumbered from ①");
    }

    @Test
    void planPromptExploresTheRepos() {
        assertThat(REPOSITORY_PARAGRAPH).contains("Repository workspace", "`ask_repos`");
        assertThat(PLAN_PROMPT).contains(REPOSITORY_PARAGRAPH);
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

    @Test
    void reviewPromptCarriesTheTaskBranchRuleItself() {
        assertThat(collapsed(REVIEW_PROMPT))
                .as("Review never sees Build's prompt, and a guessed --branch is recorded without error")
                .contains("A Task's branch is `<story branch>-task-<task id>` (see the system prompt's"
                        + " \"Story runs: Task worktrees and branches\" section): rework the Task there")
                .contains("one squashed commit ending `ChorusKube-Task: <task id>` and report it merged")
                .as("a Task left started reaches Final Approval without Test checking its commit")
                .contains("Finish every rework you start, built then merged, before you report approved or revised");
    }

    @Test
    void buildResumesByRebasingThenPushingThenReRecording() {
        String p = collapsed(BUILD_PROMPT);
        String resume = p.substring(p.indexOf("Before anything else"), p.indexOf("Then resume"));
        int rebase = resume.indexOf("rebase_status.md");
        int push = resume.indexOf("push the story branch with `git push --force-with-lease origin HEAD`");
        int reRecord = resume.indexOf("report it merged again");
        assertThat(rebase).as("a pending rebase comes first").isNotNegative();
        assertThat(push)
                .as("a merged sha is reported once the story branch holding it is pushed")
                .isGreaterThan(rebase);
        assertThat(reRecord).isGreaterThan(push);
    }

    @Test
    void buildNeverReportsAResumedStartedTaskAgain() {
        assertThat(collapsed(BUILD_PROMPT))
                .as("started -> started is refused")
                .contains("start a started Task over from the story branch (it is already started: do not report it"
                        + " again)");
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
