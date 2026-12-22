package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.dto.StoryRunTaskResponse;
import com.choruskube.core.dto.StoryRunTaskUpdateRequest;
import com.choruskube.core.dto.StoryTaskBranch;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.repository.TaskRepository;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class StoryRunTaskServiceIntegrationTest extends SharedContextTest {

    private static final String SHA1 = "1".repeat(40);
    private static final String SHA2 = "2".repeat(40);
    private static final String SHA3 = "3".repeat(40);

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @Autowired
    private StoryRunTaskService service;

    @Autowired
    private TaskRepository taskRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager em;

    private UUID projectId;
    private UUID storyId;
    private UUID templateId;
    private UUID runId;
    private UUID buildExec;
    private UUID humanExec;
    private UUID a;
    private UUID b;

    @BeforeEach
    void seed() {
        projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "srts-" + projectId);
        jdbc.update(
                "INSERT INTO public.git_repo (id, url) VALUES (?, 'https://example.test/org/mock-repo.git')",
                projectId);
        UUID epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        storyId = newStory(epicId);
        templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'srts', '[{\"name\":\"project\",\"type\":\"software_project_id\"}]'::jsonb, false)"
                        + " RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        UUID build = node("build", "ai");
        UUID approve = node("approve", "human");
        runId = newRun("running", storyId);
        buildExec = exec(runId, build);
        humanExec = exec(runId, approve);
        a = newTask(storyId, "Task A", "2026-01-01T00:00:00Z");
        b = newTask(storyId, "Task B", "2026-01-02T00:00:00Z");
        row(runId, a);
        row(runId, b);
    }

    private UUID newStory(UUID epicId) {
        return jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, 's', 'd') RETURNING id",
                UUID.class,
                epicId);
    }

    private UUID node(String label, String executorType) {
        UUID def = jdbc.queryForObject(
                "INSERT INTO node_definition (name, executor_type, image, prompt_template)"
                        + " VALUES (?, CAST(? AS executor_type), 'img', 'p') RETURNING id",
                UUID.class,
                "nd-" + UUID.randomUUID(),
                executorType);
        return jdbc.queryForObject(
                "INSERT INTO template_node (graph_template_id, node_definition_id, label, is_entrypoint)"
                        + " VALUES (?, ?, ?, ?) RETURNING id",
                UUID.class,
                templateId,
                def,
                label,
                "build".equals(label));
    }

    private UUID newRun(String status, UUID story) {
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, inputs)"
                        + " VALUES (?, CAST(? AS workflow_run_status), ?, CAST(? AS jsonb)) RETURNING id",
                UUID.class,
                templateId,
                status,
                story,
                "{\"project\":\"" + projectId + "\"}");
    }

    private UUID exec(UUID run, UUID templateNode) {
        return jdbc.queryForObject(
                "INSERT INTO node_execution (workflow_run_id, template_node_id, graph_version)"
                        + " VALUES (?, ?, 1) RETURNING id",
                UUID.class,
                run,
                templateNode);
    }

    private UUID newTask(UUID story, String title, String createdAt) {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id, created_at)"
                        + " VALUES (?, ?, 'd', ?, CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                story,
                title,
                projectId,
                createdAt);
    }

    private void row(UUID run, UUID task) {
        jdbc.update("INSERT INTO story_run_task (run_id, task_id) VALUES (?, ?)", run, task);
    }

    private Task task(UUID id) {
        em.flush();
        em.clear();
        return taskRepo.findById(id).orElseThrow();
    }

    private static StoryRunTaskUpdateRequest started() {
        return new StoryRunTaskUpdateRequest(StoryTaskState.started, null, null);
    }

    private static StoryRunTaskUpdateRequest built(String branch) {
        return new StoryRunTaskUpdateRequest(StoryTaskState.built, List.of(parse(branch)), null);
    }

    private static StoryRunTaskUpdateRequest merged(String branch) {
        return new StoryRunTaskUpdateRequest(StoryTaskState.merged, List.of(parse(branch)), null);
    }

    private static StoryTaskBranch parse(String s) {
        int eq = s.indexOf('=');
        int at = s.lastIndexOf('@');
        return new StoryTaskBranch(s.substring(0, eq), s.substring(eq + 1, at), s.substring(at + 1));
    }

    private StoryRunTaskResponse move(UUID task, StoryRunTaskUpdateRequest req) {
        return service.move(runId, buildExec, task, req);
    }

    @Test
    void startingAPlannedTask_marksItInProgressAndPublishes() {
        move(a, started());

        assertThat(task(a).getStatus()).isEqualTo(WorkItemStatus.in_progress);
        verify(runEventPublisher).publishStoryTasksChanged(runId);
        verify(runEventPublisher).publishRoadmapItemChanged("task", a, "in_progress");
        verify(runEventPublisher).publishTaskStoryRunChanged(a, "started");
    }

    /** The Task's status stays in progress, so only the run-state announcement tells the board. */
    @Test
    void aMoveThatLeavesTheStatus_stillAnnouncesTheTasksNewState() {
        move(a, started());
        clearInvocations(runEventPublisher);

        move(a, built("mock-repo=br@" + SHA1));

        verify(runEventPublisher).publishTaskStoryRunChanged(a, "built");
        verify(runEventPublisher, never()).publishRoadmapItemChanged(any(), any(), any());
    }

    @Test
    void theHappyPathRecordsTheStoryBranchCommit() {
        move(a, started());
        move(a, built("mock-repo=choruskube-run-" + runId + "-task-" + a + "@" + SHA1));

        assertThat(move(a, merged("mock-repo=choruskube-run-" + runId + "@" + SHA2))
                        .branches())
                .containsExactly(new StoryTaskBranch("mock-repo", "choruskube-run-" + runId, SHA2));
    }

    @Test
    void mergedAgain_reRecordsTheCommit() {
        String story = "mock-repo=choruskube-run-" + runId + "@";
        move(a, started());
        move(a, built(story + SHA1));
        move(a, merged(story + SHA2));

        assertThat(move(a, merged(story + SHA3)).branches())
                .containsExactly(new StoryTaskBranch("mock-repo", "choruskube-run-" + runId, SHA3));
    }

    @Test
    void anIllegalMove_is409() {
        assertThatThrownBy(() -> move(a, merged("mock-repo=br@" + SHA1)))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("planned")
                .hasMessageContaining("merged");
    }

    @Test
    void aTaskOutsideTheSet_is404() {
        UUID outsider = newTask(storyId, "Outsider", "2026-01-03T00:00:00Z");

        assertThatThrownBy(() -> move(outsider, started())).isInstanceOf(NotFoundException.class);
    }

    @Test
    void aHumanNodeOrAFinishedRun_is403() {
        assertThatThrownBy(() -> service.move(runId, humanExec, a, started())).isInstanceOf(ForbiddenException.class);

        jdbc.update("UPDATE workflow_run SET status = 'completed' WHERE id = ?", runId);
        em.clear();
        assertThatThrownBy(() -> move(a, started())).isInstanceOf(ForbiddenException.class);
    }

    @Test
    void aRowForATaskOfAnotherStory_is403AndChangesNothing() {
        UUID epicId = jdbc.queryForObject("SELECT epic_id FROM story WHERE id = ?", UUID.class, storyId);
        UUID otherTask = newTask(newStory(epicId), "Foreign", "2026-01-04T00:00:00Z");
        row(runId, otherTask);

        assertThatThrownBy(() -> move(otherTask, started())).isInstanceOf(ForbiddenException.class);
        assertThat(task(otherTask).getStatus()).isEqualTo(WorkItemStatus.backlog);
    }

    @Test
    void mergedWithoutABranch_orAForeignRepo_orABadSha_is400() {
        move(a, started());
        move(a, built("mock-repo=br@" + SHA1));

        assertThatThrownBy(() -> move(a, new StoryRunTaskUpdateRequest(StoryTaskState.merged, List.of(), null)))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> move(a, merged("other-repo=br@" + SHA2))).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> move(a, merged("mock-repo=br@abc"))).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> move(a, merged("mock-repo=br with space@" + SHA2)))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void startingATaskThatIsNotInBacklog_isRefused() {
        jdbc.update("UPDATE task SET status = 'done' WHERE id = ?", a);
        em.clear();

        assertThatThrownBy(() -> move(a, started()))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("done");
    }

    @Test
    void aRunWithoutASet_listsNothing() {
        UUID bare = newRun("completed", storyId);

        assertThat(service.listForAgent(
                        bare,
                        exec(
                                bare,
                                jdbc.queryForObject(
                                        "SELECT id FROM template_node WHERE graph_template_id = ? AND label = 'build'",
                                        UUID.class,
                                        templateId))))
                .isEmpty();
    }

    @Test
    void theSetIsOrderedByTaskCreation() {
        assertThat(service.listForAgent(runId, buildExec))
                .extracting(StoryRunTaskResponse::title)
                .containsExactly("Task A", "Task B");
    }

    @Test
    void theWebReadOfAnUnknownRun_is404() {
        UUID unknown = UUID.randomUUID();

        assertThatThrownBy(() -> service.listForRun(unknown))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("Workflow run not found: " + unknown);
    }
}
