package com.choruskube.core.repository;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.StoryRunTask;
import com.choruskube.core.model.StoryRunTaskId;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class StoryRunTaskRepositoryTest extends SharedContextTest {

    private static final Set<WorkflowRunStatus> LIVE = Set.of(WorkflowRunStatus.running, WorkflowRunStatus.pending);
    private static final String SHA = "0123456789abcdef0123456789abcdef01234567";

    @Autowired
    private StoryRunTaskRepository repo;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager em;

    private UUID templateId;
    private UUID projectId;
    private UUID storyId;

    @BeforeEach
    void seed() {
        templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'srt-repo', '[]'::jsonb, false) RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "srt-" + projectId);
        UUID epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        storyId = jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, 's', 'd') RETURNING id",
                UUID.class,
                epicId);
    }

    private UUID task() {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id)"
                        + " VALUES (?, 't', 'd', ?) RETURNING id",
                UUID.class,
                storyId,
                projectId);
    }

    private UUID run(String status, boolean deleted) {
        UUID id = jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, deleted_at)"
                        + " VALUES (?, CAST(? AS workflow_run_status), CASE WHEN ? THEN now() END) RETURNING id",
                UUID.class,
                templateId,
                status,
                deleted);
        return id;
    }

    /** {@code now()} is one instant for the whole test transaction, so ordering needs explicit times. */
    private UUID runCreatedAt(String createdAt) {
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, created_at)"
                        + " VALUES (?, 'running', CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                templateId,
                createdAt);
    }

    private StoryRunTask row(UUID runId, UUID taskId) {
        StoryRunTask row = new StoryRunTask();
        row.setRunId(runId);
        row.setTaskId(taskId);
        return repo.saveAndFlush(row);
    }

    @Test
    void existsInLiveRun_isTrueForARunningRunsRow() {
        UUID taskId = task();
        row(run("running", false), taskId);

        assertThat(repo.existsInLiveRun(taskId, LIVE)).isTrue();
    }

    @Test
    void existsInLiveRun_isFalseForACompletedRunsRow() {
        UUID taskId = task();
        row(run("completed", false), taskId);

        assertThat(repo.existsInLiveRun(taskId, LIVE)).isFalse();
    }

    @Test
    void existsInLiveRun_isFalseForASoftDeletedRunsRow() {
        UUID taskId = task();
        row(run("running", true), taskId);

        assertThat(repo.existsInLiveRun(taskId, LIVE)).isFalse();
    }

    @Test
    void findInLiveRuns_putsTheNewerRunsRowFirst() {
        UUID taskId = task();
        UUID older = runCreatedAt("2026-01-01T00:00:00Z");
        UUID newer = runCreatedAt("2026-02-01T00:00:00Z");
        row(older, taskId);
        row(newer, taskId);

        assertThat(repo.findInLiveRuns(List.of(taskId), LIVE))
                .extracting(StoryRunTask::getRunId)
                .containsExactly(newer, older);
    }

    @Test
    void findInLiveRuns_leavesOutASoftDeletedRunsRow() {
        UUID deletedRunsTask = task();
        UUID liveRunsTask = task();
        row(run("running", true), deletedRunsTask);
        row(run("running", false), liveRunsTask);

        assertThat(repo.findInLiveRuns(List.of(deletedRunsTask, liveRunsTask), LIVE))
                .extracting(StoryRunTask::getTaskId)
                .containsExactly(liveRunsTask);
    }

    @Test
    void findByRunId_returnsOnlyThatRunsRows() {
        UUID runA = run("running", false);
        UUID runB = run("running", false);
        UUID taskA = task();
        row(runA, taskA);
        row(runB, task());

        List<StoryRunTask> rows = repo.findByRunId(runA);

        assertThat(rows).extracting(StoryRunTask::getTaskId).containsExactly(taskA);
    }

    @Test
    void branches_roundTripAsJson() throws Exception {
        UUID runId = run("running", false);
        UUID taskId = task();
        StoryRunTask row = row(runId, taskId);
        row.setState(StoryTaskState.built);
        row.setBranches("[{\"repo\":\"r\",\"branch\":\"b\",\"sha\":\"" + SHA + "\"}]");
        repo.saveAndFlush(row);
        em.clear();

        StoryRunTask loaded = repo.findLocked(runId, taskId).orElseThrow();

        assertThat(loaded.getState()).isEqualTo(StoryTaskState.built);
        assertThat(new ObjectMapper().readTree(loaded.getBranches()))
                .isEqualTo(new ObjectMapper().readTree("[{\"repo\":\"r\",\"branch\":\"b\",\"sha\":\"" + SHA + "\"}]"));
        assertThat(repo.findById(new StoryRunTaskId(runId, taskId))).isPresent();
    }
}
