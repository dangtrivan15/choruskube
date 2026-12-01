package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** The passage is the only place an agent learns the first screen's shape, so a dropped clause is silent. */
class SpecFirstScreenTest {

    private static final String P = SpecFirstScreen.AT_A_GLANCE;

    @Test
    void namesTheThreeDiffClassesAndTheirStrokes() {
        assertThat(P)
                .contains("## At a glance")
                .contains("classDef added stroke-width:3px")
                .contains("classDef removed stroke-dasharray:5 5")
                .contains("classDef changed stroke-width:2px")
                .contains("`==>`")
                .contains("`-.->`")
                .contains("A e1@==> B")
                .contains("class e1 added");
    }

    @Test
    void neverAsksForAColor() {
        assertThat(P).doesNotContainPattern("(?i)#[0-9a-f]{3,6}\\b|\\b(fill|color)\\s*:");
        assertThat(P.replaceAll("\\s+", " ")).contains("never with a color");
    }

    @Test
    void definesEveryFirstScreenLine() {
        assertThat(P)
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
    void dropsALineWithNothingToSay() {
        assertThat(P.replaceAll("\\s+", " ")).contains("never write a line as \"None\"");
    }

    @Test
    void hasNoPlaceholder() {
        assertThat(P).doesNotContainPattern("\\{[a-zA-Z_][a-zA-Z0-9_.]*\\}");
    }
}
