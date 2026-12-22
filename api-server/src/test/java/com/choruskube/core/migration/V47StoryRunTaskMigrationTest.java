package com.choruskube.core.migration;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/**
 * Data test for {@code V47__story_run_task.sql}: one live run per Story, and Tasks stranded in_progress behind a
 * finished run go back to backlog. The test database is migrated before any row exists, so the data fix is re-run
 * here from its marker comment onward (the DDL above it cannot run twice).
 */
@Transactional
class V47StoryRunTaskMigrationTest extends SharedContextTest {

    private static final String MIGRATION = "db/migration/V47__story_run_task.sql";
    private static final String DATA_FIX_MARKER = "-- in_progress Tasks whose latest run finished go back to backlog";

    @Autowired
    private JdbcTemplate jdbc;

    private UUID templateId;
    private UUID projectId;
    private UUID storyId;

    @BeforeEach
    void seed() {
        templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'v47-check', '[]'::jsonb, false) RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "v47-" + projectId);
        UUID epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        storyId = jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, 's', 'd') RETURNING id",
                UUID.class,
                epicId);
    }

    private UUID task(String status) {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id, status)"
                        + " VALUES (?, 't', 'd', ?, CAST(? AS work_item_status)) RETURNING id",
                UUID.class,
                storyId,
                projectId,
                status);
    }

    private UUID run(String status, UUID story, UUID taskId, String createdAt) {
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, task_id, created_at)"
                        + " VALUES (?, CAST(? AS workflow_run_status), ?, ?, CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                templateId,
                status,
                story,
                taskId,
                createdAt);
    }

    private void runDataFix() throws IOException {
        String sql = new ClassPathResource(MIGRATION).getContentAsString(StandardCharsets.UTF_8);
        jdbc.execute(sql.substring(sql.indexOf(DATA_FIX_MARKER)));
    }

    private String taskStatus(UUID taskId) {
        return jdbc.queryForObject("SELECT status::text FROM task WHERE id = ?", String.class, taskId);
    }

    @Test
    void secondLiveRunOfOneStory_isRefused() {
        run("running", storyId, null, "2026-01-01T00:00:00Z");

        assertThatThrownBy(() -> run("awaiting_human", storyId, null, "2026-01-02T00:00:00Z"))
                .isInstanceOf(DuplicateKeyException.class);
    }

    @Test
    void finishedRunsIncludingBlocked_doNotCount() {
        run("blocked", storyId, null, "2026-01-01T00:00:00Z");
        run("cancelled", storyId, null, "2026-01-02T00:00:00Z");

        assertThatCode(() -> run("running", storyId, null, "2026-01-03T00:00:00Z"))
                .doesNotThrowAnyException();
    }

    @Test
    void taskRunsDoNotCountAgainstTheStory() {
        run("running", storyId, null, "2026-01-01T00:00:00Z");

        assertThatCode(() -> run("running", storyId, task("backlog"), "2026-01-02T00:00:00Z"))
                .doesNotThrowAnyException();
    }

    @Test
    void inProgressTaskWhoseLatestRunFinished_goesBackToBacklog() throws IOException {
        UUID taskId = task("in_progress");
        run("running", null, taskId, "2026-01-01T00:00:00Z");
        run("cancelled", null, taskId, "2026-01-02T00:00:00Z");

        runDataFix();

        assertThat(taskStatus(taskId)).isEqualTo("backlog");
    }

    @Test
    void inProgressTaskWithALiveLatestRun_staysInProgress() throws IOException {
        UUID taskId = task("in_progress");
        run("cancelled", null, taskId, "2026-01-01T00:00:00Z");
        run("awaiting_retry", null, taskId, "2026-01-02T00:00:00Z");

        runDataFix();

        assertThat(taskStatus(taskId)).isEqualTo("in_progress");
    }

    @Test
    void deletingATask_removesItsSetRows() {
        UUID taskId = task("backlog");
        UUID runId = run("running", storyId, null, "2026-01-01T00:00:00Z");
        jdbc.update("INSERT INTO story_run_task (run_id, task_id) VALUES (?, ?)", runId, taskId);

        jdbc.update("DELETE FROM task WHERE id = ?", taskId);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM story_run_task WHERE run_id = ?", Integer.class, runId))
                .isZero();
    }

    @Test
    void aBacklogTaskWhoseLatestRunFinished_staysInTheBacklog() throws IOException {
        UUID taskId = task("backlog");
        run("completed", null, taskId, "2026-01-01T00:00:00Z");

        runDataFix();

        assertThat(taskStatus(taskId)).isEqualTo("backlog");
    }

    @Test
    void anInProgressTaskWithoutARun_staysInProgress() throws IOException {
        UUID taskId = task("in_progress");

        runDataFix();

        assertThat(taskStatus(taskId)).isEqualTo("in_progress");
    }

    /** The index lists the finished statuses by hand; a new status must land on the right side of it. */
    @Test
    void theOneLivePerStoryIndexTreatsExactlyTheTerminalStatusesAsFinished() {
        String index = jdbc.queryForObject(
                "SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_workflow_run_one_live_per_story'", String.class);

        for (WorkflowRunStatus status : WorkflowRunStatus.values()) {
            assertThat(index.contains("'" + status.name() + "'"))
                    .as(status.name())
                    .isEqualTo(WorkflowRunStatusGroups.TERMINAL.contains(status));
        }
    }
}
