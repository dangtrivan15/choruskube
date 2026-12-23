package com.choruskube.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.Named;

/**
 * The shared example-name table, {@code plain-file-names.json}, which {@code
 * agent-images/agent-base/test/test-input-download.sh} also reads. {@link #all()}, {@link #plain()}
 * and {@link #notPlain()} serve as a JUnit {@code MethodSource}, each name labelled by its row.
 */
final class PlainFileNames {

    record Row(String label, String name, boolean plain) {}

    private PlainFileNames() {}

    static List<Row> rows() {
        try (InputStream in = PlainFileNames.class.getResourceAsStream("/plain-file-names.json")) {
            if (in == null) {
                throw new IllegalStateException("plain-file-names.json is not on the test classpath");
            }
            List<Row> rows = new ArrayList<>();
            for (JsonNode row : new ObjectMapper().readTree(in).path("names")) {
                rows.add(new Row(
                        row.path("label").asText(),
                        row.path("name").asText(),
                        row.path("plain").asBoolean()));
            }
            return rows;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static Stream<Named<String>> all() {
        return rows().stream().map(r -> Named.of(r.label(), r.name()));
    }

    static Stream<Named<String>> plain() {
        return named(true);
    }

    static Stream<Named<String>> notPlain() {
        return named(false);
    }

    private static Stream<Named<String>> named(boolean plain) {
        return rows().stream().filter(r -> r.plain() == plain).map(r -> Named.of(r.label(), r.name()));
    }
}
