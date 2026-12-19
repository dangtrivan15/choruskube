package com.choruskube.core.config;

import static com.choruskube.core.config.DeliveryPrompts.SpecSource.FEATURE_DEVELOPMENT;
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
    // that uses it: CURRENT_VERSION with these hashes.
    static final String IMPLEMENT_SHA256 = "2d3d45e53fc068a321d7190a390a780505a6e2cdb2ce61ef74e7fb0303f29e9e";
    static final String CODE_REVIEW_SHA256 = "2103455131033faf70f4759d3ca4450fa358e6283a7da040a6fb0cc2e9febb6a";

    /** A slot marker anywhere in the text, including an inline or indented one the slot filler never replaces. */
    static final Pattern SLOT_MARKER = Pattern.compile("<<[A-Z0-9_]+>>");

    private static String sha256(String text) throws Exception {
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(digest);
    }

    @Test
    void featureDevelopmentPromptsAreByteIdentical() throws Exception {
        assertThat(BaseFeatureDevSeeder.CURRENT_VERSION).isEqualTo(59);
        assertThat(sha256(DeliveryPrompts.implement(FEATURE_DEVELOPMENT))).isEqualTo(IMPLEMENT_SHA256);
        assertThat(sha256(DeliveryPrompts.codeReview(FEATURE_DEVELOPMENT))).isEqualTo(CODE_REVIEW_SHA256);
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
    void sharedTextReachesEverySource() {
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
