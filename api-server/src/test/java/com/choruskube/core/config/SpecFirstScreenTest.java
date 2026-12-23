package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** The passage is the only place an agent learns the first screen's shape, so a dropped clause is silent. */
class SpecFirstScreenTest {

    private static final String P = SpecFirstScreen.AT_A_GLANCE;
    private static final String PLAN = SpecFirstScreen.PLAN_AT_A_GLANCE;

    private static String screen(String name) {
        return switch (name) {
            case "spec" -> P;
            case "plan" -> PLAN;
            default -> throw new IllegalArgumentException(name);
        };
    }

    @ParameterizedTest
    @ValueSource(strings = {"spec", "plan"})
    void namesTheThreeDiffClassesAndTheirStrokes(String name) {
        assertThat(screen(name))
                .contains("## At a glance")
                .contains("classDef added stroke-width:3px")
                .contains("classDef removed stroke-dasharray:5 5")
                .contains("classDef changed stroke-width:2px")
                .contains("`==>`")
                .contains("`-.->`")
                .contains("A e1@==> B")
                .contains("class e1 added");
    }

    @ParameterizedTest
    @ValueSource(strings = {"spec", "plan"})
    void neverAsksForAColor(String name) {
        assertThat(screen(name)).doesNotContainPattern("(?i)#[0-9a-f]{3,6}\\b|\\b(fill|color)\\s*:");
        assertThat(screen(name).replaceAll("\\s+", " ")).contains("never with a color");
    }

    @ParameterizedTest
    @ValueSource(strings = {"spec", "plan"})
    void definesEveryFirstScreenLine(String name) {
        assertThat(screen(name))
                .contains("**What & why**")
                .contains("**Adds**")
                .contains("**Needs you**")
                .contains("**My calls**")
                .contains("**Not doing**")
                .contains("Nothing — my calls are below");
    }

    @Test
    void needsYouIsOneLinePerHumanDecision() {
        assertThat(P.replaceAll("\\s+", " "))
                .as("a Caveat title alone leaves the reviewer to dig out the question, options and default")
                .contains("one line per decision only the human can make")
                .contains("the question, the options, and the default that approving accepts")
                .contains("`② <question> — A / B; approving accepts A (Caveat: <title>)`")
                .contains("Nothing — my calls are below");
    }

    @Test
    void planNeedsYouIsOneLinePerHumanDecisionAndARisk() {
        assertThat(PLAN.replaceAll("\\s+", " "))
                .contains("one line per decision only the human can make, each also under Risks")
                .contains("the question, the options, and the default that approving accepts")
                .contains("`② <question> — A / B; approving accepts A`");
    }

    @Test
    void planNamesOnlySectionsAPlanHas() {
        assertThat(PLAN)
                .as("a story plan has Context, Approach, Tasks, Dropped Tasks and Risks; no Caveats, Technical"
                        + " Decisions or Architecture to point at")
                .doesNotContain("Caveat")
                .doesNotContain("Technical Decision")
                .doesNotContain("Architecture");
    }

    @ParameterizedTest
    @ValueSource(strings = {"spec", "plan"})
    void dropsALineWithNothingToSay(String name) {
        assertThat(screen(name).replaceAll("\\s+", " ")).contains("never write a line as \"None\"");
    }

    @ParameterizedTest
    @ValueSource(strings = {"spec", "plan"})
    void hasNoPlaceholder(String name) {
        assertThat(screen(name)).doesNotContainPattern("\\{[a-zA-Z_][a-zA-Z0-9_.]*\\}");
    }
}
