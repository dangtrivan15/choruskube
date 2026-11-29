package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Asserts {@link UploadService#isPlainFileName} against the example-name table that
 * {@code agent-images/claude-code/test/test-input-download.sh} also reads, so a change to either
 * statement of the rule that the other misses fails here or there.
 */
class PlainFileNameTableTest {

    @Test
    void everyPlainEntryIsPlain_everyNotPlainEntryIsNot() {
        List<String> plain = PlainFileNames.plain();
        List<String> notPlain = PlainFileNames.notPlain();

        assertThat(plain).isNotEmpty();
        assertThat(notPlain).isNotEmpty();

        for (String name : plain) {
            assertThat(UploadService.isPlainFileName(name))
                    .as("plain: %s", name)
                    .isTrue();
        }
        for (String name : notPlain) {
            assertThat(UploadService.isPlainFileName(name))
                    .as("notPlain: %s", name)
                    .isFalse();
        }
    }
}
