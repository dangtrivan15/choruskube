package com.choruskube.core.config;

import static com.choruskube.core.config.StoryDesignPrompts.DRAFT_STORY_SPEC_PROMPT;
import static com.choruskube.core.config.StoryDesignPrompts.STORY_SPEC_REVIEW_PROMPT;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The prompts are the only place the Story spec's shape reaches an agent, so a missing clause is
 * silent — the agent writes Feature Development's spec instead.
 */
class StoryDesignPromptConventionsTest {

    /** The worker's placeholder syntax: any match it cannot resolve fails the node. */
    private static final Pattern PLACEHOLDER = Pattern.compile("\\{([a-zA-Z_][a-zA-Z0-9_.]*)\\}");

    private static final Set<String> SUPPLIED_PLACEHOLDERS =
            Set.of("run.story_request", "run.revision_context", "review_history");

    private static String collapsed(String prompt) {
        return prompt.replaceAll("\\s+", " ");
    }

    private static String prompt(String name) {
        return switch (name) {
            case "draft" -> DRAFT_STORY_SPEC_PROMPT;
            case "review" -> STORY_SPEC_REVIEW_PROMPT;
            default -> throw new IllegalArgumentException(name);
        };
    }

    @Test
    void draftPromptReadsTheRequestAndRevisionInputs() {
        assertThat(DRAFT_STORY_SPEC_PROMPT)
                .contains("{run.story_request}")
                .contains("{run.revision_context}")
                .contains("/workspace/in/run_input/story_spec.md")
                .contains("prior_review_v")
                .contains("propose-roadmap");
    }

    @Test
    void draftPromptDefinesEveryStorySpecSection() {
        assertThat(DRAFT_STORY_SPEC_PROMPT)
                .contains("## At a glance")
                .contains("## Context")
                .contains("## Approach")
                .contains("## Architecture")
                .contains("## Technical Decisions")
                .contains("## Caveats")
                .contains("## Testing Strategy")
                .contains("## Manual Operations")
                .contains("## Tasks")
                .contains("## Revisions");
    }

    @Test
    void draftPromptOpensTheSpecWithTheFirstScreen() {
        int glance = DRAFT_STORY_SPEC_PROMPT.indexOf("\n## At a glance\n");
        int context = DRAFT_STORY_SPEC_PROMPT.indexOf("\n## Context\n");
        assertThat(DRAFT_STORY_SPEC_PROMPT).contains(SpecFirstScreen.AT_A_GLANCE);
        assertThat(glance).isNotNegative();
        assertThat(context).isNotNegative();
        assertThat(glance).isLessThan(context);
    }

    @Test
    void draftPromptKeepsOneDiagramAboveTheFold() {
        assertThat(DRAFT_STORY_SPEC_PROMPT).doesNotContain("Redraw the Context diagram as it works after");
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT)).contains("At a glance and Context each hold one flowchart");
    }

    @Test
    void draftPromptSizesTheSpecByItsDecisions() {
        assertThat(DRAFT_STORY_SPEC_PROMPT).doesNotContain("200–500 lines");
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT)).contains("Length follows the decisions");
    }

    @Test
    void draftPromptAddsTheFirstScreenToARevisedSpecWithoutOne() {
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT))
                .contains("A spec without `## At a glance` gains one")
                .as("a revised old spec otherwise carries two diagrams of the change")
                .contains("its old Approach diagram moves into it")
                .contains("remove that diagram from `## Approach`, which keeps its paragraph");
    }

    @Test
    void draftPromptContextLeavesTheFixToTheFirstScreen() {
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT))
                .as("At a glance sits above Context, so Context cannot come before any solution")
                .doesNotContain("before any solution appears")
                .doesNotContain("No solution yet")
                .contains("it does not propose the fix — At a glance and Approach do");
    }

    @Test
    void draftApproachLeavesTheDiagramToAtAGlanceAndPairsItsNumbersWithContext() {
        String approach = collapsed(section(DRAFT_STORY_SPEC_PROMPT, "\n## Approach\n", "\n## Architecture\n"));
        assertThat(approach)
                .as("At a glance holds the after-picture; a diagram here is a second one")
                .startsWith(" ## Approach The At a glance diagram shows the change.")
                .doesNotContain("mermaid")
                .doesNotContain("flowchart")
                .as("a fix numbered against nothing in Context answers a need nobody was shown")
                .contains("The numbers pair Context with At a glance.");
    }

    @ParameterizedTest
    @ValueSource(strings = {"draft", "review"})
    void noWordingFromBeforeTheFirstScreenSurvives(String name) {
        assertThat(collapsed(prompt(name)))
                .as("%s: At a glance took the Approach diagram's place and made the spec ten sections", name)
                .doesNotContainPattern("(?i)\\bnine sections\\b")
                .doesNotContain("redraw the Approach diagram")
                .doesNotContain("redraws the Approach diagram")
                .doesNotContain("two diagrams")
                .doesNotContain("Redraw the Context diagram")
                .doesNotContain("Context and Approach each holding one flowchart")
                .doesNotContain("Approach redraws the same nodes")
                .as("%s: At a glance sits above Context, so no solution comes after Context", name)
                .doesNotContain("before any solution")
                .doesNotContain("No solution yet");
    }

    @Test
    void retellRuleCoversOnlyTheNumberedLines() {
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT))
                .contains("The diagrams carry the mechanism, so the numbered lines under them do not retell it.");
        assertThat(collapsed(STORY_SPEC_REVIEW_PROMPT))
                .as("read as every line under a diagram, it flags At a glance's Adds and Needs you lines")
                .contains("A numbered line under a diagram does not retell it.")
                .doesNotContain("The lines under each diagram do not retell it.");
    }

    /** The text from the line-anchored heading {@code from} up to the next {@code to}. */
    private static String section(String prompt, String from, String to) {
        int start = prompt.indexOf(from);
        assertThat(start).as("heading %s", from.strip()).isNotNegative();
        int end = prompt.indexOf(to, start + from.length());
        assertThat(end).as("heading %s after %s", to.strip(), from.strip()).isNotNegative();
        return prompt.substring(start, end);
    }

    @Test
    void reviewPromptChecksTheFirstScreen() {
        assertThat(collapsed(STORY_SPEC_REVIEW_PROMPT))
                .contains("`## At a glance`")
                .contains("At a glance and Context each holding one flowchart")
                .as("a check appended to another item is skimmed with it")
                .contains("14. **First screen**: `## At a glance` fits one screen")
                .contains("each Needs you line answers a Caveat tagged \"Needs human decision\"")
                .doesNotContain("Needs you lists only Caveats")
                .contains("never a color");
    }

    @Test
    void draftPromptLeavesFileLevelPlanningToEachTask() {
        assertThat(DRAFT_STORY_SPEC_PROMPT)
                .doesNotContain("## Expected Changed Files")
                .doesNotContain("Implementation Plan");
    }

    @Test
    void draftPromptMakesEveryTaskStandAloneAndOwnsEverySection() {
        String p = collapsed(DRAFT_STORY_SPEC_PROMPT);
        assertThat(p)
                .as("a Task that cannot merge alone blocks its siblings' PRs")
                .contains("its own PR set")
                .as("Task Delivery's plan names the headings it realises")
                .contains("Realises:")
                .as("a section no Task realises is designed and never built")
                .contains("realised by at least one Task")
                .as("the Realises line is comma-separated")
                .contains("no heading outside Tasks and Revisions may contain a comma");
    }

    @Test
    void draftPromptKeepsRevisionsAppendOnlyAndAnswersEveryConflict() {
        String p = collapsed(DRAFT_STORY_SPEC_PROMPT);
        assertThat(p)
                .contains("append-only")
                .contains("amended")
                .contains("holds")
                .as("a parked Task re-plans from the Revisions entries newer than its version")
                .contains("a change the entry does not name is invisible");
    }

    @Test
    void draftPromptEditsTheCurrentSpecInRevisionMode() {
        String p = collapsed(DRAFT_STORY_SPEC_PROMPT);
        assertThat(p)
                .as("revision mode is keyed off the revision context, not a separate template")
                .contains("When the revision context above is empty")
                .contains("Edit it; do not rewrite it")
                .as("Tasks cite sections by heading, so a renamed heading breaks every citation")
                .contains("Keep every heading's text unchanged");
    }

    @Test
    void draftPromptPlacesProposalsUnderTheStoryOrItsEpic() {
        String p = collapsed(DRAFT_STORY_SPEC_PROMPT);
        assertThat(p)
                .as("this Story's Tasks are anchored under it")
                .contains("{\"existingId\": \"<Story id>\", \"tasks\": [...]}")
                .as("today's roadmap_extension placement for Future work")
                .contains("a new Epic only for a genuinely separate initiative")
                .as("existing Tasks are never edited or removed by the run")
                .contains("Never edit or remove an existing Task")
                .as("a revision must not re-create what the last approval already created")
                .contains("propose only what this revision adds")
                .as("the human may have removed an item at the gate, or its creation was skipped")
                .contains("propose it again only when the design still needs it");
    }

    @Test
    void reviewPromptChecksTheStorySpecShapeAndDecides() {
        assertThat(STORY_SPEC_REVIEW_PROMPT)
                .contains("{review_history}")
                .contains("## Tasks")
                .contains("## Revisions")
                .contains("approved")
                .contains("revised")
                .contains("escalate");
    }

    @Test
    void reviewPromptChecksEveryConflictIsAnswered() {
        String p = collapsed(STORY_SPEC_REVIEW_PROMPT);
        assertThat(p)
                .contains("{run.revision_context}")
                .contains("/workspace/in/run_input/story_spec.md")
                .contains("prior_review_v")
                .contains("amended")
                .contains("holds");
    }

    @Test
    void reviewPromptChecksEverySectionTheDraftMustGiveAnOwnerTask() {
        String ownership = "Every `###` heading under Architecture and Technical Decisions is realised by at least"
                + " one Task, and so are Testing Strategy and Manual Operations when they ask for anything.";
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT)).contains(ownership);
        assertThat(collapsed(STORY_SPEC_REVIEW_PROMPT))
                .as("a section the review does not check for an owner ships designed and never built")
                .contains(ownership);
    }

    @Test
    void draftSelfCheckCoversEverySectionThatNeedsAnOwnerTask() {
        assertThat(collapsed(DRAFT_STORY_SPEC_PROMPT))
                .as("the self-check is the drafter's last pass; a section it skips can ship with no owner")
                .contains("every Architecture and Technical Decisions heading is realised by some Task, and so are"
                        + " Testing Strategy and Manual Operations when they ask for anything.");
    }

    @Test
    void reviewPromptReshapesProposedTasksButNeverExistingOnes() {
        String p = collapsed(STORY_SPEC_REVIEW_PROMPT);
        assertThat(p)
                .as("reshaping proposed Tasks is the reviewer's own fix")
                .contains("Merging, splitting, adding, dropping or reordering proposed Tasks is ordinary review work")
                .as("existing Tasks are never edited or removed by the run")
                .contains("An existing Task is never merged, split, dropped or rewritten")
                .contains("record the mismatch as a caveat with disposition Needs human decision");

        String escalation = p.substring(p.indexOf("## When to escalate"), p.indexOf("## Reasoning requirement"));
        assertThat(escalation)
                .as("escalating every Task change would contradict the checklist's merge-or-reorder fix")
                .contains("preserve the decomposition (which components, repos, boundaries)")
                .doesNotContain("which Tasks)")
                .contains("Changing which proposed Tasks exist is not a decomposition change");
    }

    @Test
    void reviewPromptOwnsTheProposalTheGateReads() {
        String p = collapsed(STORY_SPEC_REVIEW_PROMPT);
        assertThat(p)
                .contains("propose-roadmap")
                .as("a review that skips the install hands the gate a stale copy")
                .contains("{\"epics\": []}")
                .contains("/workspace/out/story_spec.md")
                .contains("/workspace/out/story_spec_review.md");
    }

    @ParameterizedTest
    @ValueSource(strings = {"draft", "review"})
    void everyPlaceholderIsOneTheServerSupplies(String name) {
        Set<String> found = new LinkedHashSet<>();
        Matcher m = PLACEHOLDER.matcher(prompt(name));
        while (m.find()) {
            found.add(m.group(1));
        }
        assertThat(found).isSubsetOf(SUPPLIED_PLACEHOLDERS);
    }

    @ParameterizedTest
    @ValueSource(strings = {"draft", "review"})
    void noRunScopedReferences(String name) {
        String p = prompt(name);
        assertThat(p)
                .as("an ordinal resolves against whichever spec the next reader holds")
                .doesNotContainPattern("(Decision|Caveat|Task) +(N|#?[0-9]+)\\b")
                .doesNotContain("§")
                .doesNotContainPattern("(?i)\\bthe plan\\b");
    }

    @ParameterizedTest
    @ValueSource(strings = {"draft", "review"})
    void neverNamesFeatureDevelopmentNodes(String name) {
        assertThat(prompt(name))
                .doesNotContain("spec_and_plan")
                .doesNotContain("Part 1")
                .doesNotContain("Part 2");
    }
}
