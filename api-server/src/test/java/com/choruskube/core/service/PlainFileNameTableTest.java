package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/**
 * Holds {@link UploadService#isPlainFileName} to the example table that {@code
 * agent-images/agent-base/test/test-input-download.sh} holds the agent entrypoint to, so a change
 * to either statement of the rule that the other misses fails one of the two.
 */
class PlainFileNameTableTest {

    @Test
    void tableHasBothKindsOfRow_andUniqueLabels() {
        List<PlainFileNames.Row> rows = PlainFileNames.rows();
        assertThat(rows).anyMatch(PlainFileNames.Row::plain);
        assertThat(rows).anyMatch(r -> !r.plain());
        Set<String> labels = new HashSet<>();
        assertThat(rows).allSatisfy(r -> assertThat(labels.add(r.label()))
                .as("duplicate label %s", r.label())
                .isTrue());
    }

    @ParameterizedTest
    @MethodSource("com.choruskube.core.service.PlainFileNames#plain")
    void plainRow_isPlain(String name) {
        assertThat(UploadService.isPlainFileName(name)).isTrue();
    }

    @ParameterizedTest
    @MethodSource("com.choruskube.core.service.PlainFileNames#notPlain")
    void notPlainRow_isNotPlain(String name) {
        assertThat(UploadService.isPlainFileName(name)).isFalse();
    }
}
