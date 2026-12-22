package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.exception.ConflictException;
import jakarta.persistence.EntityManager;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class StoryRunBuildCheckIntegrationTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private StoryRunTaskService storyRunTaskService;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager em;

    private UUID projectId;
    private UUID epicId;
    private UUID storyId;
    private UUID templateId;
    private UUID runId;
    private UUID buildExec;
    private UUID reviewExec;
    private UUID a;
    private UUID b;

    @BeforeEach
    void seed() {
        projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "srbc-" + projectId);
        jdbc.update(
                "INSERT INTO public.git_repo (id, url) VALUES (?, 'https://example.test/org/mock-repo.git')",
                projectId);
        epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        storyId = newStory("The Story");
        templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'srbc', '[{\"name\":\"project\",\"type\":\"software_project_id\"}]'::jsonb, false)"
                        + " RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        UUID build = node("build", "{\"story_task_check\":true}", true);
        UUID review = node("review", "{}", false);
        UUID end = node("end", "{}", false);
        edge(build, end, "built");
        edge(build, end, "replan");
        edge(build, end, "blocked");
        edge(review, end, "approved");
        runId = jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, inputs)"
                        + " VALUES (?, 'running', ?, CAST(? AS jsonb)) RETURNING id",
                UUID.class,
                templateId,
                storyId,
                "{\"project\":\"" + projectId + "\"}");
        buildExec = exec(build);
        reviewExec = exec(review);
        a = newTask(storyId, "Task A");
        b = newTask(storyId, "Wire the API");
        row(a, "merged");
        row(b, "merged");
    }

    private UUID newStory(String title) {
        return jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, ?, 'd') RETURNING id",
                UUID.class,
                epicId,
                title);
    }

    private UUID node(String label, String config, boolean entrypoint) {
        UUID def = jdbc.queryForObject(
                "INSERT INTO node_definition (name, executor_type, image, prompt_template)"
                        + " VALUES (?, 'ai', 'img', 'p') RETURNING id",
                UUID.class,
                "nd-" + UUID.randomUUID());
        return jdbc.queryForObject(
                "INSERT INTO template_node (graph_template_id, node_definition_id, label, is_entrypoint, config_overrides)"
                        + " VALUES (?, ?, ?, ?, CAST(? AS jsonb)) RETURNING id",
                UUID.class,
                templateId,
                def,
                label,
                entrypoint,
                config);
    }

    private void edge(UUID from, UUID to, String condition) {
        jdbc.update(
                "INSERT INTO template_edge (graph_template_id, source_node_id, target_node_id, condition)"
                        + " VALUES (?, ?, ?, ?)",
                templateId,
                from,
                to,
                condition);
    }

    private UUID exec(UUID templateNode) {
        return jdbc.queryForObject(
                "INSERT INTO node_execution (workflow_run_id, template_node_id, graph_version)"
                        + " VALUES (?, ?, 1) RETURNING id",
                UUID.class,
                runId,
                templateNode);
    }

    private UUID newTask(UUID story, String title) {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id)"
                        + " VALUES (?, ?, 'd', ?) RETURNING id",
                UUID.class,
                story,
                title,
                projectId);
    }

    private void row(UUID task, String state) {
        jdbc.update(
                "INSERT INTO story_run_task (run_id, task_id, state) VALUES (?, ?, CAST(? AS story_task_state))",
                runId,
                task,
                state);
    }

    /** An in-progress Task of another Story in the Epic that blocks {@code blocked}; returns that Task. */
    private UUID outsideBlocker(String blockedType, UUID blocked) {
        UUID otherTask = newTask(newStory("Other Story"), "Outside work");
        jdbc.update("UPDATE task SET status = 'in_progress' WHERE id = ?", otherTask);
        dependency(otherTask, blockedType, blocked);
        return otherTask;
    }

    /** A jdbc write the persistence context would otherwise hide: it caches the items a check read. */
    private void finishTask(UUID taskId) {
        em.flush();
        jdbc.update("UPDATE task SET status = 'done' WHERE id = ?", taskId);
        em.clear();
    }

    private void dependency(UUID blockingTask, String blockedType, UUID blocked) {
        jdbc.update(
                "INSERT INTO work_item_dependency"
                        + " (blocking_item_type, blocking_item_id, blocked_item_type, blocked_item_id)"
                        + " VALUES ('task', ?, ?, ?)",
                blockingTask,
                blockedType,
                blocked);
    }

    @Test
    void builtWithAnUnmergedTask_isRefusedNamingIt() {
        jdbc.update("UPDATE story_run_task SET state = 'built' WHERE task_id = ?", b);

        assertThatThrownBy(() -> internalRunService.submitDecision(runId, buildExec, "built"))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("Task 'Wire the API' (" + b + ") is built, not merged");
        assertThat(jdbc.queryForObject("SELECT decision FROM node_execution WHERE id = ?", String.class, buildExec))
                .isNull();
    }

    @Test
    void builtWithEveryTaskMerged_isAccepted() {
        assertThat(internalRunService.submitDecision(runId, buildExec, "BUILT")).isEqualTo("built");
    }

    @Test
    void builtWithAnEmptySet_isRefused() {
        jdbc.update("DELETE FROM story_run_task WHERE run_id = ?", runId);

        assertThatThrownBy(() -> internalRunService.submitDecision(runId, buildExec, "built"))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("Task set is empty");
    }

    @Test
    void builtWhileAMergedTaskWaitsOutside_isRefused() {
        outsideBlocker("task", a);

        assertThatThrownBy(() -> internalRunService.submitDecision(runId, buildExec, "built"))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("Task 'Task A' (" + a + ") waits on task 'Outside work'")
                .hasMessageContaining("outside this Story");
    }

    @Test
    void blockedWithoutAnOutsideBlocker_isRefused() {
        assertThatThrownBy(() -> internalRunService.submitDecision(runId, buildExec, "blocked"))
                .isInstanceOf(ConflictException.class)
                .hasMessage("Cannot finish with 'blocked': neither this Story, its Epic nor a Task of this run"
                        + " waits on unfinished work outside the Story");
    }

    @Test
    void blockedWithAnOutsideBlocker_isAccepted() {
        outsideBlocker("task", a);

        assertThat(internalRunService.submitDecision(runId, buildExec, "blocked"))
                .isEqualTo("blocked");
    }

    @Test
    void theOrchestratorsReadRefusesWhenABlockerAppearedAfterTheWrite() {
        assertThat(internalRunService.submitDecision(runId, buildExec, "built")).isEqualTo("built");
        outsideBlocker("story", storyId);

        assertThatThrownBy(() -> internalRunService.getDecision(runId, buildExec, true))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("This Story waits on task 'Outside work'");
        assertThat(internalRunService.getDecision(runId, buildExec, false)).isEqualTo("built");
    }

    @Test
    void aNodeWithoutTheCheck_isUnaffected() {
        jdbc.update("UPDATE story_run_task SET state = 'started' WHERE task_id = ?", b);

        assertThat(internalRunService.submitDecision(runId, reviewExec, "approved"))
                .isEqualTo("approved");
        assertThat(internalRunService.getDecision(runId, reviewExec, true)).isEqualTo("approved");
    }

    @Test
    void theOrchestratorsReadReleasesBuiltOnceTheBlockerFinished() {
        assertThat(internalRunService.submitDecision(runId, buildExec, "built")).isEqualTo("built");
        UUID blocker = outsideBlocker("task", a);
        assertThatThrownBy(() -> internalRunService.getDecision(runId, buildExec, true))
                .isInstanceOf(ConflictException.class);

        finishTask(blocker);

        assertThat(internalRunService.getDecision(runId, buildExec, true)).isEqualTo("built");
    }

    @Test
    void aStoredBlockedWhoseBlockerFinished_isRefusedOnTheOrchestratorsRead() {
        UUID blocker = outsideBlocker("task", a);
        assertThat(internalRunService.submitDecision(runId, buildExec, "blocked"))
                .isEqualTo("blocked");

        finishTask(blocker);

        assertThatThrownBy(() -> internalRunService.getDecision(runId, buildExec, true))
                .isInstanceOf(ConflictException.class)
                .hasMessageStartingWith("Cannot finish with 'blocked'");
        assertThat(internalRunService.getDecision(runId, buildExec, false)).isEqualTo("blocked");
    }

    /** Story delete sets a run's story_id to null; a delete the guards miss must not turn Build's check into a 500. */
    @Test
    void aRunThatLostItsStory_hasNoOutsideBlockers() {
        outsideBlocker("task", a);
        jdbc.update("UPDATE workflow_run SET story_id = NULL WHERE id = ?", runId);

        assertThat(storyRunTaskService.outsideBlockers(runId)).isEmpty();
        assertThat(storyRunTaskService.outsideBlockerItems(runId)).isEmpty();
        assertThatThrownBy(() -> internalRunService.submitDecision(runId, buildExec, "blocked"))
                .isInstanceOf(ConflictException.class)
                .hasMessageStartingWith("Cannot finish with 'blocked'");
    }
}
