package com.choruskube.core.config;

import static com.choruskube.core.config.DeliveryPrompts.SpecSource.FEATURE_DEVELOPMENT;
import static com.choruskube.core.config.DeliveryPrompts.SpecSource.TASK_DELIVERY;
import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

class DeliveryPromptsTest {

    // Feature Development's rendered text at its CURRENT_VERSION. Shared text bumps every template
    // that uses it: CURRENT_VERSION with these hashes, and Task Delivery's VERSION with the tripwire
    // in BaseTaskDeliverySeederTest.
    static final String IMPLEMENT_SHA256 = "128c891870ac27924c7d73ab4dbc1db677d949e2ce49299410b8874ea7590bec";
    static final String CODE_REVIEW_SHA256 = "d3703e276ae2dd37bd193ff441fbace4b0e1a1f6df314639550f6a46b0a94f6c";

    /** A slot marker anywhere in the text, including an inline or indented one the slot filler never replaces. */
    static final Pattern SLOT_MARKER = Pattern.compile("<<[A-Z0-9_]+>>");

    private static String sha256(String text) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(digest);
    }

    @Test
    void featureDevelopmentPromptsAreByteIdentical() throws Exception {
        assertThat(BaseFeatureDevSeeder.CURRENT_VERSION).isEqualTo(55);
        assertThat(sha256(DeliveryPrompts.implement(FEATURE_DEVELOPMENT))).isEqualTo(IMPLEMENT_SHA256);
        assertThat(sha256(DeliveryPrompts.codeReview(FEATURE_DEVELOPMENT))).isEqualTo(CODE_REVIEW_SHA256);
    }

    @Test
    void taskDeliveryVariants_readPlanAndStorySpec() {
        String implement = DeliveryPrompts.implement(TASK_DELIVERY);
        assertThat(implement)
                .contains("/workspace/in/plan/plan.md")
                .contains("/workspace/in/plan/task_spec.md")
                .contains("/workspace/in/run_input/story_spec.md")
                .contains("Realises:")
                .doesNotContain("{input.draft_spec_and_plan.result}")
                .doesNotContain("spec_review/spec_and_plan.md");

        String codeReview = DeliveryPrompts.codeReview(TASK_DELIVERY);
        assertThat(codeReview).contains("/workspace/in/plan/plan.md").contains("Revisions");

        for (String prompt : new String[] {implement, codeReview}) {
            assertThat(prompt)
                    .as("an {input.<label>} placeholder for a node on the optional branch fails the node")
                    .doesNotContain("{input.");
        }
    }

    @Test
    void taskDeliveryVariantsNameNoFeatureDevelopmentNodeOrSpecPart() {
        for (String prompt :
                new String[] {DeliveryPrompts.implement(TASK_DELIVERY), DeliveryPrompts.codeReview(TASK_DELIVERY)}) {
            assertThat(prompt)
                    .as("Task Delivery has none of these nodes; an agent told to read them finds nothing")
                    .doesNotContain("draft_spec_and_plan")
                    .doesNotContain("spec_review")
                    .doesNotContain("approve_spec_and_plan")
                    .as("the spec-and-plan document's two parts do not exist in Task Delivery")
                    .doesNotContain("Part 1")
                    .doesNotContain("Part 2")
                    .doesNotContainPattern("§\\s*[0-9]");
        }
    }

    @Test
    void taskDeliveryImplementTakesThePrBodyAndDecisionsFromTheSpecThatStatesThem() {
        String collapsed = DeliveryPrompts.implement(TASK_DELIVERY).replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("plan.md is executed; the specs settle what it leaves ambiguous, Task spec first")
                .contains("EXECUTE it step by step")
                .contains("When `plan.md` is ambiguous about intent, read `task_spec.md` first")
                .as("PR bodies draw Context and Approach from the Task spec, else the realised story sections")
                .contains("`task_spec.md` when it is present; otherwise it is the story spec")
                .as("a story spec section another Task realises is that Task's to graduate")
                .contains("Take each decision from whichever spec states it");
    }

    @Test
    void taskDeliveryImplementProposesOnlyTheTaskSpecsDeferrals() {
        String prompt = DeliveryPrompts.implement(TASK_DELIVERY);
        int start = prompt.indexOf("## Proposing deferred work to the roadmap");
        int end = prompt.indexOf("A deferral criterion is one of:", start);
        assertThat(start).isGreaterThanOrEqualTo(0);
        assertThat(end).isGreaterThan(start);
        String section = prompt.substring(start, end).replaceAll("\\s+", " ");
        assertThat(section)
                .as("the Story's deferrals were proposed at the Story gate; re-proposing them per Task duplicates them")
                .contains("containing every Caveat tagged Future work in `task_spec.md`")
                .contains("without a `task_spec.md`, propose only those additions")
                .contains("The story spec's Future-work caveats are not this run's to propose")
                .as("an unscoped 'every Caveat' read against the story spec re-proposes the Story's deferrals")
                .doesNotContain("The spec already decided what to defer")
                .doesNotContain("containing every Caveat tagged Future work,");
        assertThat(prompt.replaceAll("\\s+", " "))
                .as("the scope is stated once, where the proposal is written")
                .doesNotContain("never propose them again");
    }

    @Test
    void taskDeliveryNamesTheTaskSpecWhereverItRoutesFutureWorkCaveats() {
        String implement = DeliveryPrompts.implement(TASK_DELIVERY).replaceAll("\\s+", " ");
        String codeReview = DeliveryPrompts.codeReview(TASK_DELIVERY).replaceAll("\\s+", " ");
        assertThat(implement)
                .as("without a task_spec.md, an unqualified caveat reads as the story spec's, which this run never"
                        + " proposes")
                .contains("- The Task spec's Future-work caveats -> the roadmap proposal")
                .doesNotContain("- Caveats tagged \"Future work\" ->");
        assertThat(codeReview)
                .contains("Implement turns the Task spec's Future-work caveats into a roadmap proposal")
                .doesNotContain("Implement turns the spec's Future-work caveats");
    }

    @Test
    void taskDeliveryCodeReviewRemovesAReProposedStoryCaveat() {
        String prompt = DeliveryPrompts.codeReview(TASK_DELIVERY);
        int start = prompt.indexOf("Fix what you find:");
        int end = prompt.indexOf("Install the result", start);
        assertThat(start).isGreaterThanOrEqualTo(0);
        assertThat(end).isGreaterThan(start);
        assertThat(prompt.substring(start, end).replaceAll("\\s+", " "))
                .as("a story caveat in the PR body passes the Origin check, so the fix list must not keep it")
                .contains("- An entry approved with the spec: keep it when its caveat is one of `task_spec.md`'s,")
                .doesNotContain("keep it, unless the change already did it")
                .contains("- An entry that proposes one of the story spec's Future-work caveats again, whatever its"
                        + " Origin line says: remove it.")
                .as("the PR body must not keep claiming a removed entry was proposed")
                .contains("set the cell back to the caveat's own Disposition, `Future work`, with `gh pr edit`");
        assertThat(prompt.replaceAll("\\s+", " "))
                .as("a second rule outside the fix list contradicts it")
                .doesNotContain("Check every new Task against the story spec's Future-work caveats too");
    }

    @Test
    void slotMarkerPatternMatchesOnlyTheSlotSyntax() {
        assertThat("sequenceDiagram\n  A->>B: call\ncat <<EOF\nok\nEOF\necho done >> log.txt\n")
                .as("mermaid arrows, heredocs and appends are prompt text, not slot markers")
                .doesNotContainPattern(SLOT_MARKER);
        for (String marker : new String[] {"<<SPEC_INPUTS>>\n", "an inline <<OPENING>> marker", "  <<STEP_2>>"}) {
            assertThat(marker).containsPattern(SLOT_MARKER);
        }
    }

    @Test
    void taskDeliveryCodeReviewClosesEscalationWithItsOwnReviewTarget() {
        String collapsed = DeliveryPrompts.codeReview(TASK_DELIVERY).replaceAll("\\s+", " ");
        assertThat(collapsed)
                .as("the closing rule must allow every escalation the review target allows")
                .doesNotContain("do not re-litigate its design choices outside the merged-run case above")
                .contains("unless the plan no longer holds: it contradicts the story spec, or the merged-run case"
                        + " above applies")
                .contains("Do not push speculative commits when you escalate.");
    }

    @Test
    void taskDeliveryCodeReviewChecksThePlanAndEscalatesWhenItNoLongerHolds() {
        String collapsed = DeliveryPrompts.codeReview(TASK_DELIVERY).replaceAll("\\s+", " ");
        assertThat(collapsed)
                .contains("Check the change against this Task's plan, `/workspace/in/plan/plan.md`")
                .contains("is context only")
                .as("a story revision mid-Task makes its Revisions entries the round's check target")
                .contains("those entries are the check target")
                .as("only Analyze raises a Story conflict")
                .contains("If the Task's plan no longer holds")
                .contains("Do not rewrite the plan yourself");
    }

    @Test
    void sharedTextReachesBothSources() {
        for (DeliveryPrompts.SpecSource source : DeliveryPrompts.SpecSource.values()) {
            assertThat(DeliveryPrompts.implement(source))
                    .as("%s implement", source)
                    .contains("## Opening and updating pull requests")
                    .contains("## Proposing deferred work to the roadmap")
                    .contains("git push --force-with-lease origin HEAD")
                    .endsWith("{review_history}");
            assertThat(DeliveryPrompts.codeReview(source))
                    .as("%s code review", source)
                    .contains("## Roadmap proposal")
                    .contains("## When to escalate")
                    .contains("{review_history}");
        }
    }

    private static String collapsedImplement(DeliveryPrompts.SpecSource source) {
        return DeliveryPrompts.implement(source).replaceAll("\\s+", " ");
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyOpensWithTheFirstScreen(DeliveryPrompts.SpecSource source) {
        assertThat(collapsedImplement(source))
                .contains("**a. `## At a glance`**")
                .contains("**b. `## How verified`**")
                .contains("**c. `## You must`**")
                .doesNotContain("**a. `## Context`**");
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyDrawsTheDiagramForASpecWithoutAFirstScreen(DeliveryPrompts.SpecSource source) {
        assertThat(collapsedImplement(source)).contains("When the specification has no At a glance");
    }

    private static String collapsedCodeReview(DeliveryPrompts.SpecSource source) {
        return DeliveryPrompts.codeReview(source).replaceAll("\\s+", " ");
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyMarksNodesByClassAndEdgesByStrokeAlone(DeliveryPrompts.SpecSource source) {
        for (String body : new String[] {collapsedImplement(source), collapsedCodeReview(source)}) {
            assertThat(body)
                    .contains("classDef added stroke-width:3px")
                    .contains("class N added")
                    .contains("never a color")
                    .as("GitHub's mermaid may predate edge ids, and one parse error loses the whole diagram")
                    .contains("edge ids and edge classes")
                    .doesNotContain("e1@")
                    .doesNotContain("class e1");
        }
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyFlagsADepartureFromTheSpecInsteadOfReclassingIt(DeliveryPrompts.SpecSource source) {
        for (String body : new String[] {collapsedImplement(source), collapsedCodeReview(source)}) {
            assertThat(body)
                    .as("a departure reclassed `changed` hides what the spec approved")
                    .contains("keeps the class the specification gave it")
                    .contains("its label says \"departs from spec\"")
                    .contains("that number's line says how and why")
                    .doesNotContain("Mark any departure from the specification `changed`");
        }
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void codeReviewPrBodyOpensWithTheFirstScreen(DeliveryPrompts.SpecSource source) {
        assertThat(collapsedCodeReview(source))
                .contains("**`## At a glance`**")
                .contains("**`## How verified`**")
                .contains("**`## You must`**")
                .doesNotContain("**`## Context`**")
                .doesNotContain("**`## Test plan`**");
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyFoldsBetweenYouMustAndApproach(DeliveryPrompts.SpecSource source) {
        String fold = "a blank line, then a line holding only `---`";
        String implement = collapsedImplement(source);
        int implementMust = implement.indexOf("**c. `## You must`**");
        int implementFold = implement.indexOf(fold);
        int implementApproach = implement.indexOf("**d. `## Approach`**");
        assertThat(implementMust).isNotNegative();
        assertThat(implementFold)
                .as("without the blank line GitHub turns the paragraph above into a setext heading")
                .isGreaterThan(implementMust);
        assertThat(implementApproach).isGreaterThan(implementFold);

        String codeReview = collapsedCodeReview(source);
        int reviewMust = codeReview.indexOf("**`## You must`**");
        int reviewFold = codeReview.indexOf(fold, reviewMust);
        int reviewApproach = codeReview.indexOf("**`## Approach`**", reviewMust);
        assertThat(reviewMust).isNotNegative();
        assertThat(reviewFold).isGreaterThan(reviewMust);
        assertThat(reviewApproach).isGreaterThan(reviewFold);
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyWritesYouMustOnlyWhenThereIsSomethingToDo(DeliveryPrompts.SpecSource source) {
        assertThat(collapsedImplement(source))
                .as("an empty You must above the fold reads as a task the merger cannot find")
                .contains("**c. `## You must`** — ONLY if it is non-empty")
                .contains("a section with nothing in it is omitted: no heading, no \"none\" note");
        assertThat(collapsedCodeReview(source))
                .contains("**`## You must`**, only if non-empty")
                .contains("with any empty section omitted (never a \"none\" note)");
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void prBodyKeepsNoSectionFromBeforeTheFirstScreen(DeliveryPrompts.SpecSource source) {
        for (String body : new String[] {collapsedImplement(source), collapsedCodeReview(source)}) {
            assertThat(body)
                    .as("You must and How verified replaced these; keeping both asks for every item twice")
                    .doesNotContain("`## Test plan`")
                    .doesNotContain("`## Operator actions`")
                    .doesNotContain("Open decisions")
                    .as("the PR body copies the At a glance diagram, the only one the spec still draws")
                    .doesNotContain("Approach diagram")
                    .doesNotContain("two diagrams");
        }
    }

    @ParameterizedTest
    @EnumSource(DeliveryPrompts.SpecSource.class)
    void publicRepoBodyGeneralisesTheFirstScreenAndApproach(DeliveryPrompts.SpecSource source) {
        assertThat(collapsedImplement(source))
                .contains("At a glance and Approach: redraw the diagram with only components a public reader can see");
        assertThat(collapsedCodeReview(source))
                .contains("A PUBLIC repo's PR, in At a glance and Approach,")
                .contains("justifies the change only on grounds that hold within this repo");
    }
}
