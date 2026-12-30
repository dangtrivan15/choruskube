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
    void planWritesEachChangedMapWithTheCliAndPlanMaps() {
        String p = collapsed(PLAN_PROMPT);
        assertThat(p)
                .contains("For a map that `extends` a base, it downloads the base at its pinned commit")
                .as("update moves the pin, which would put an unplanned base change in front of the approver")
                .contains("Never run `archcanvas update`")
                .contains("`plan-maps add --repo <repo> --before /tmp/maps/<repo>/before --after <its clone>"
                        + " --notes /tmp/maps/<repo>/notes.json`")
                .as("a codeRef to a file Build creates is right; deleting it would lose it")
                .contains("A `coderef-missing` warning for a file a Task of this plan creates is expected: keep"
                        + " that codeRef")
                .contains("the root canvas `main`")
                .contains("an edge as `<from>→<to>` over its ends' addresses")
                .contains("noted on its ref node; note nothing inside it")
                .as("the box and the plan's diagrams share one numbering")
                .contains("its why starts with that number (\"① …\")")
                .contains("when no map changes, write no maps.json")
                .contains("any proposal and any maps are written, run `report-result ready`");
        int vendor = p.indexOf("1. Run `archcanvas validate`");
        int copy = p.indexOf("2. Copy the untouched folder aside");
        int restore = p.indexOf("3. When /workspace/in/plan/maps.json names the repo");
        int edit = p.indexOf("4. Edit the clone's map");
        int check = p.indexOf("5. Run `archcanvas validate` and fix every error");
        int add = p.indexOf("then run `plan-maps add");
        assertThat(vendor)
                .as("the base is downloaded before the copy, so both copies carry it")
                .isNotNegative();
        assertThat(copy).isGreaterThan(vendor);
        assertThat(restore)
                .as("restored before the copy, the earlier edit would pass as today's map and never reach Build")
                .isGreaterThan(copy);
        assertThat(edit).isGreaterThan(restore);
        assertThat(check).isGreaterThan(edit);
        assertThat(add).isGreaterThan(check);
    }

    @Test
    void planBuildsOnItsPreviousMapsWhenItComesBack() {
        String p = collapsed(PLAN_PROMPT);
        assertThat(p)
                .contains("your previous plan changed those repos' maps: Architecture maps says when to restore"
                        + " that edit")
                .contains("Only now, after step 2, run `plan-maps apply --repo <repo> --maps"
                        + " /workspace/in/plan/maps.json` to restore that edit")
                .contains("`.repos[\"<repo>\"].notes`; keep the ones that still hold")
                .doesNotContain("plan-maps patch");
    }

    @Test
    void buildLaysThePlansMapChangeOverTheMapAsItIsNow() {
        assertThat(collapsed(BUILD_PROMPT))
                .contains("When /workspace/in/plan/maps.json is present")
                .contains("run `plan-maps apply --repo <repo>`")
                .as("the story branch was rebased onto map changes merged since the plan")
                .contains("Never copy the plan's map over it")
                .contains("make the map follow what was built wherever the build departs from the plan")
                .contains("run `archcanvas validate` and fix every error")
                .as("apply finds the trailer on a later pass, so it never lays the change over the built map again")
                .contains("commit the map as one commit of its own with that trailer (`git commit --trailer"
                        + " \"Plan-Maps: <id>\"`)")
                .contains("On a later pass, apply finds that commit and does nothing")
                .contains("After a replan, it lays only what the new plan changes since the plan the branch holds")
                .doesNotContain("plan-maps patch")
                .contains("when the repo's map changed, each way the built map departs from the plan's, in a line");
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
