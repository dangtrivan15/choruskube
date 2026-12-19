package com.choruskube.core.migration;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/**
 * Data test for {@code V49__story_spec_version_review_captured.sql}: a version recorded before reviews were
 * captured is marked captured with no review, as of its approval, and a captured version keeps what it has. The
 * test database is migrated before any version exists, so the migration's SQL is re-run here over seeded rows
 * inside a rolled-back transaction.
 */
@Transactional
class V49StorySpecVersionReviewCapturedMigrationTest extends SharedContextTest {

    private static final String MIGRATION = "db/migration/V49__story_spec_version_review_captured.sql";

    @Autowired
    private JdbcTemplate jdbc;

    private UUID storyId;

    @BeforeEach
    void seed() {
        UUID projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "v49-" + projectId);
        UUID epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        storyId = jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, 's', 'd') RETURNING id",
                UUID.class,
                epicId);
    }

    private UUID version(int number, String finalReview, Instant capturedAt) {
        return jdbc.queryForObject(
                "INSERT INTO story_spec_version (story_id, version, content, approved_at, final_review,"
                        + " review_captured_at) VALUES (?, ?, '# spec', CAST(? AS timestamptz), ?,"
                        + " CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                storyId,
                number,
                "2026-01-0" + number + "T00:00:00Z",
                finalReview,
                capturedAt == null ? null : capturedAt.toString());
    }

    private Map<String, Object> row(UUID id) {
        return jdbc.queryForMap(
                "SELECT approved_at, review_captured_at, final_review FROM story_spec_version WHERE id = ?", id);
    }

    private void runMigration() throws IOException {
        jdbc.execute(new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8));
    }

    @Test
    void anUncapturedVersion_isCapturedWithNoReviewAsOfItsApproval() throws IOException {
        UUID uncaptured = version(1, null, null);

        runMigration();

        Map<String, Object> after = row(uncaptured);
        assertThat(after.get("review_captured_at")).isNotNull().isEqualTo(after.get("approved_at"));
        assertThat(after.get("final_review")).isNull();
    }

    @Test
    void aCapturedVersion_keepsItsReviewAndCaptureTime() throws IOException {
        Instant capturedAt = Instant.parse("2026-02-01T00:00:00Z");
        UUID captured = version(2, "Findings", capturedAt);
        Map<String, Object> before = row(captured);

        runMigration();

        assertThat(row(captured)).isEqualTo(before);
        assertThat(row(captured).get("final_review")).isEqualTo("Findings");
    }
}
