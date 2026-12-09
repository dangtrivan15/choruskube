package com.choruskube.core.model.enums;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.NullSource;
import org.junit.jupiter.params.provider.ValueSource;

class ExecutorTypeLaunchesAgentTest {

    @ParameterizedTest
    @ValueSource(strings = {"ai", "AI", "both", "Both"})
    void aiAndBoth_launchAnAgent(String type) {
        assertThat(ExecutorType.launchesAgent(type)).isTrue();
    }

    @ParameterizedTest
    @ValueSource(strings = {"script", "human", "", "garbage"})
    @NullSource
    void everythingElse_doesNot(String type) {
        assertThat(ExecutorType.launchesAgent(type)).isFalse();
    }
}
