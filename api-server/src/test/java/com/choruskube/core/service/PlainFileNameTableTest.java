package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * Asserts {@link UploadService#isPlainFileName} against the example-name table that
 * {@code agent-images/claude-code/test/test-input-download.sh} also reads, so a change to either
 * statement of the rule that the other misses fails here or there.
 */
class PlainFileNameTableTest {

    @Test
    void everyPlainEntryIsPlain_everyNotPlainEntryIsNot() throws Exception {
        ObjectMapper objectMapper = new ObjectMapper();
        JsonNode table;
        try (InputStream in = getClass().getResourceAsStream("/plain-file-names.json")) {
            table = objectMapper.readTree(in);
        }

        List<String> plain = toList(table.get("plain"));
        List<String> notPlain = toList(table.get("notPlain"));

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

    private static List<String> toList(JsonNode array) {
        List<String> values = new ArrayList<>();
        array.forEach(node -> values.add(node.asText()));
        return values;
    }
}
