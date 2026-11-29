package com.choruskube.core.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.List;

/**
 * The shared example-name table, {@code plain-file-names.json}, which {@code
 * agent-images/claude-code/test/test-input-download.sh} also reads. Usable as a JUnit {@code
 * MethodSource}, e.g. {@code "com.choruskube.core.service.PlainFileNames#notPlain"}.
 */
final class PlainFileNames {

    private PlainFileNames() {}

    static List<String> plain() {
        return read("plain");
    }

    static List<String> notPlain() {
        return read("notPlain");
    }

    private static List<String> read(String list) {
        try (InputStream in = PlainFileNames.class.getResourceAsStream("/plain-file-names.json")) {
            List<String> names = new ArrayList<>();
            new ObjectMapper().readTree(in).get(list).forEach(node -> names.add(node.asText()));
            return names;
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
