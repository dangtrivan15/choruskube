package com.choruskube.core.migration;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/**
 * Data test for {@code V43__workflow_run_runtime_backfill.sql}: a run created before runtime selection gets the
 * runtime it actually ran (claude-code, vendor anthropic), and a run that already names one keeps it. The test
 * database is migrated before any run exists, so the migration's SQL is re-run here over seeded rows inside a
 * rolled-back transaction.
 */
@Transactional
class V43RunRuntimeBackfillMigrationTest extends SharedContextTest {

    private static final String MIGRATION = "db/migration/V43__workflow_run_runtime_backfill.sql";

    @Autowired
    private JdbcTemplate jdbc;

    private UUID seedRun(String inputsJson) {
        UUID templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'v43-check', '[]'::jsonb, false) RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, inputs)"
                        + " VALUES (?, 'awaiting_retry', CAST(? AS jsonb)) RETURNING id",
                UUID.class,
                templateId,
                inputsJson);
    }

    private void runMigration() throws IOException {
        jdbc.execute(new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8));
    }

    private String input(UUID runId, String key) {
        return jdbc.queryForObject("SELECT inputs ->> ? FROM workflow_run WHERE id = ?", String.class, key, runId);
    }

    @Test
    void runWithoutRuntime_getsClaudeCodeAndKeepsItsInputs() throws IOException {
        UUID run = seedRun("{\"story_request\": \"keep me\"}");

        runMigration();

        assertThat(input(run, "runtime")).isEqualTo("claude-code");
        assertThat(input(run, "model_vendor")).isEqualTo("anthropic");
        assertThat(input(run, "story_request")).isEqualTo("keep me");
    }

    @Test
    void runWithEmptyInputs_getsClaudeCode() throws IOException {
        UUID run = seedRun("{}");

        runMigration();

        assertThat(input(run, "runtime")).isEqualTo("claude-code");
        assertThat(input(run, "model_vendor")).isEqualTo("anthropic");
    }

    @Test
    void runThatNamesARuntime_isLeftAlone() throws IOException {
        UUID run = seedRun("{\"runtime\": \"mock\", \"model_vendor\": \"none\"}");

        runMigration();

        assertThat(input(run, "runtime")).isEqualTo("mock");
        assertThat(input(run, "model_vendor")).isEqualTo("none");
    }
}
