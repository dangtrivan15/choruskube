package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.controller.InternalRunController;
import com.choruskube.core.dto.InternalCreateTaskRequest;
import com.choruskube.core.dto.RoadmapGraphSnapshot;
import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.dto.RunSummary;
import com.choruskube.core.dto.TaskResponse;
import com.choruskube.core.dto.TaskStoryRun;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import jakarta.persistence.EntityManager;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class StoryRunSetSurfacesIntegrationTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @Autowired
    private InternalRunController internalRunController;

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private TaskService taskService;

    @Autowired
    private TaskDeliveryCheckService deliveryCheckService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private EntityManager em;

    @Autowired
    private JdbcTemplate jdbc;

    private CommittedFixtureCleaner cleaner;
    private UUID projectId;
    private UUID templateId;
    private UUID epicId;
    private UUID storyId;
    private UUID otherStoryId;
    private UUID runId;
    private UUID planExec;
    private UUID buildExec;
    private UUID reviewExec;
    private UUID a;
    private UUID planned;
    private UUID outsideSet;

    @BeforeEach
    void seed() {
        cleaner = new CommittedFixtureCleaner(jdbc);
        projectId = cleaner.trackSoftwareProject(UUID.randomUUID());
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "srss-" + projectId);
        jdbc.update(
                "INSERT INTO public.git_repo (id, url) VALUES (?, 'https://example.test/org/mock-repo.git')",
                projectId);
        epicId = cleaner.trackEpic(jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId));
        storyId = newStory("The Story");
        otherStoryId = newStory("Another Story");

        templateId = jdbc.queryForObject(
                "SELECT id FROM graph_template WHERE graph_id = ? ORDER BY version DESC LIMIT 1",
                UUID.class,
                GraphIds.STORY_RUN);
        runId = newRun("running", storyId, null, "2026-06-01T00:00:00Z");
        planExec = exec(runId, StoryRunGraph.PLAN);
        buildExec = exec(runId, StoryRunGraph.BUILD);
        reviewExec = exec(runId, StoryRunGraph.REVIEW);

        a = newTask("Task A", "in_progress");
        planned = newTask("Planned Task", "backlog");
        outsideSet = newTask("Not in the set", "backlog");
        row(a, "started");
        row(planned, "planned");
    }

    /** The test outside a test transaction commits its fixture, and the shared database is never reset. */
    @AfterEach
    void removeWhatATestCommitted() {
        cleaner.deleteAll();
    }

    private UUID newStory(String title) {
        return jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, ?, 'd') RETURNING id",
                UUID.class,
                epicId,
                title);
    }

    private UUID newRun(String status, UUID story, UUID taskId, String createdAt) {
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, task_id, inputs, created_at)"
                        + " VALUES (?, CAST(? AS workflow_run_status), ?, ?, CAST(? AS jsonb),"
                        + " CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                templateId,
                status,
                story,
                taskId,
                "{\"software_project_id\":\"" + projectId + "\"}",
                createdAt);
    }

    private UUID exec(UUID run, String label) {
        return jdbc.queryForObject(
                "INSERT INTO node_execution (workflow_run_id, template_node_id, graph_version)"
                        + " SELECT ?, id, 1 FROM template_node WHERE graph_template_id = ? AND label = ?"
                        + " RETURNING id",
                UUID.class,
                run,
                templateId,
                label);
    }

    private UUID newTask(String title, String status) {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id, status)"
                        + " VALUES (?, ?, 'd', ?, CAST(? AS work_item_status)) RETURNING id",
                UUID.class,
                storyId,
                title,
                projectId,
                status);
    }

    private void row(UUID task, String state) {
        jdbc.update(
                "INSERT INTO story_run_task (run_id, task_id, state) VALUES (?, ?, CAST(? AS story_task_state))",
                runId,
                task,
                state);
    }

    private String rowState(UUID task) {
        return jdbc.queryForObject(
                "SELECT state::text FROM story_run_task WHERE run_id = ? AND task_id = ?", String.class, runId, task);
    }

    private long tasksTitled(String title) {
        return jdbc.queryForObject("SELECT count(*) FROM task WHERE title = ?", Long.class, title);
    }

    private TaskResponse create(UUID exec, UUID story, String title) {
        return internalRunController.createTask(
                runId, exec, epicId, story, new InternalCreateTaskRequest(title, "split off"));
    }

    private static TaskResponse taskIn(RoadmapGraphSnapshot graph, UUID taskId) {
        return graph.tasks().stream()
                .filter(t -> t.id().equals(taskId))
                .findFirst()
                .orElseThrow();
    }

    private void finishRun() {
        jdbc.update("UPDATE workflow_run SET status = 'completed' WHERE id = ?", runId);
    }

    @Test
    void buildMayCreateATaskInItsOwnStory_andItJoinsTheSet() {
        TaskResponse created = create(buildExec, storyId, "Split from Task A");

        assertThat(rowState(created.id())).isEqualTo("planned");
        assertThat(created.storyRun()).isEqualTo(new TaskStoryRun(runId, "planned"));
        assertThat(created.status()).isEqualTo("backlog");
        verify(runEventPublisher).publishStoryTasksChanged(runId);
        verify(runEventPublisher).publishTaskStoryRunChanged(created.id(), "planned");
    }

    /** No test transaction: the create's own transaction must be the one the join runs in. */
    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void aCarveOutCreateCommitsTheTaskAndItsJoinTogether() {
        TaskResponse created = create(buildExec, storyId, "Committed split");

        assertThat(rowState(created.id())).isEqualTo("planned");
        assertThat(created.storyRun()).isEqualTo(new TaskStoryRun(runId, "planned"));
    }

    @Test
    void reviewMayCreateATaskInItsOwnStory_andItJoinsTheSet() {
        TaskResponse created = create(reviewExec, storyId, "Found in review");

        assertThat(rowState(created.id())).isEqualTo("planned");
    }

    @Test
    void buildMayNotCreateATaskInAnotherStory() {
        assertThatThrownBy(() -> create(buildExec, otherStoryId, "Elsewhere"))
                .isInstanceOf(ForbiddenException.class)
                .hasMessageContaining("'" + StoryRunGraph.FINAL_APPROVAL + "' gate");
        assertThat(tasksTitled("Elsewhere")).isZero();
    }

    @Test
    void planMayNotCreateTasksDirectly() {
        assertThatThrownBy(() -> create(planExec, storyId, "From the plan"))
                .isInstanceOf(ForbiddenException.class)
                .hasMessageContaining("'" + StoryRunGraph.APPROVE_PLAN + "' gate");
        assertThat(tasksTitled("From the plan")).isZero();
    }

    @Test
    void buildOfARunStartedFromATask_mayNotCreateTasksDirectly() {
        UUID taskRun = newRun("running", storyId, a, "2026-06-02T00:00:00Z");
        UUID taskRunBuild = exec(taskRun, StoryRunGraph.BUILD);

        assertThatThrownBy(() -> internalRunController.createTask(
                        taskRun, taskRunBuild, epicId, storyId, new InternalCreateTaskRequest("Via a Task run", "d")))
                .isInstanceOf(ForbiddenException.class);
        assertThat(tasksTitled("Via a Task run")).isZero();
    }

    @Test
    void theAgentGraphCarriesEachTasksStateInThisRun() {
        RoadmapGraphSnapshot g = internalRunService.getGraphForTriggeringTask(runId, buildExec);

        assertThat(taskIn(g, a).storyRun()).isEqualTo(new TaskStoryRun(runId, "started"));
        assertThat(taskIn(g, planned).storyRun()).isEqualTo(new TaskStoryRun(runId, "planned"));
        assertThat(taskIn(g, outsideSet).storyRun()).isNull();
    }

    @Test
    void aTaskReadCarriesItsLiveRunRow_andNoneOnceTheRunFinished() {
        assertThat(taskService.get(a).storyRun()).isEqualTo(new TaskStoryRun(runId, "started"));
        assertThat(taskService.list(storyId))
                .filteredOn(t -> t.id().equals(a))
                .extracting(TaskResponse::storyRun)
                .containsExactly(new TaskStoryRun(runId, "started"));

        finishRun();

        assertThat(taskService.get(a).storyRun()).isNull();
        assertThat(taskService.list(storyId)).extracting(TaskResponse::storyRun).containsOnlyNulls();
    }

    @Test
    void aPlannedTaskReadsPlannedWhileStillBacklog() {
        TaskResponse read = taskService.get(planned);

        assertThat(read.storyRun()).isEqualTo(new TaskStoryRun(runId, "planned"));
        assertThat(read.status()).isEqualTo("backlog");
    }

    @Test
    void aTasksRunHistoryIncludesTheStoryRunsThatCarriedIt() {
        UUID ownRun = newRun("completed", null, a, "2026-05-01T00:00:00Z");

        List<RunSummary> runs = taskService
                .listRuns(a, PageRequest.of(0, 20, Sort.by(Sort.Direction.DESC, "createdAt")))
                .getContent();

        assertThat(runs).extracting(RunSummary::id).containsExactly(runId, ownRun);
        assertThat(taskService.listRuns(a, PageRequest.of(0, 1)).getTotalElements())
                .isEqualTo(2);
        assertThat(taskService.get(a).latestRunId()).isEqualTo(runId);
        assertThat(taskService.listRuns(outsideSet, PageRequest.of(0, 20)).getContent())
                .isEmpty();
    }

    /** A Task's own run carries its Story id too; only a run with a Story and no Task names it. */
    @Test
    void aTasksRunHistoryNamesTheStoryOfItsStoryRun_only() {
        UUID ownRun = newRun("completed", storyId, a, "2026-05-01T00:00:00Z");

        List<RunSummary> runs = taskService
                .listRuns(a, PageRequest.of(0, 20, Sort.by(Sort.Direction.DESC, "createdAt")))
                .getContent();

        assertThat(runs).extracting(RunSummary::id).containsExactly(runId, ownRun);
        assertThat(runs.get(0).story()).isEqualTo(new RunStorySummary(storyId, "The Story", epicId, "e"));
        assertThat(runs.get(1).story()).isNull();
    }

    @Test
    void completingATaskWhileItsStoryRunIsLive_isRefused() {
        assertThatThrownBy(() -> taskService.complete(a))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("still active");
    }

    @Test
    void deliveryCheckRefusesATaskInALiveRunsSet() {
        assertThatThrownBy(() -> deliveryCheckService.start(
                        planned, List.of("https://github.com/org/mock-repo/pull/1"), "merged by hand"))
                .isInstanceOf(ConflictException.class)
                .hasMessage("Cannot close as delivered while the Task is in a live story run; cancel the run first");
    }

    @Test
    void deliveryCheckLooksPastAFinishedStoryRun() {
        finishRun();

        // The project's repo is not on GitHub, so the next check refuses the URL instead.
        assertThatThrownBy(() -> deliveryCheckService.start(
                        planned, List.of("https://github.com/org/mock-repo/pull/1"), "merged by hand"))
                .isInstanceOf(BadRequestException.class);
    }

    /** Every Task in the backlog, as through Plan and Approve Plan: only the run itself holds the Story. */
    @Test
    void deletingAStoryALiveStoryRunHolds_isRefused() {
        jdbc.update("UPDATE task SET status = 'backlog' WHERE id = ?", a);

        assertThatThrownBy(() -> storyService.delete(storyId))
                .isInstanceOf(ConflictException.class)
                .hasMessage("Cannot delete a Story while a live story run holds it; cancel the run first");
        em.flush();
        assertThat(jdbc.queryForObject("SELECT story_id FROM workflow_run WHERE id = ?", UUID.class, runId))
                .isEqualTo(storyId);
    }

    @Test
    void deletingTheEpicOfAStoryALiveStoryRunHolds_isRefused() {
        jdbc.update("UPDATE task SET status = 'backlog' WHERE id = ?", a);

        assertThatThrownBy(() -> epicService.delete(epicId))
                .isInstanceOf(ConflictException.class)
                .hasMessage("Cannot delete an Epic while a live story run holds one of its Stories; cancel the run"
                        + " first");
    }

    @Test
    void aStoryWhoseRunFinished_canBeDeleted() {
        jdbc.update("UPDATE task SET status = 'backlog' WHERE id = ?", a);
        finishRun();

        storyService.delete(storyId);
        em.flush();

        assertThat(jdbc.queryForObject("SELECT count(*) FROM story WHERE id = ?", Long.class, storyId))
                .isZero();
    }

    @Test
    void deletingAPlannedTask_announcesItsRowGone() {
        taskService.delete(planned);

        verify(runEventPublisher).publishStoryTasksChanged(runId);
        verify(runEventPublisher).publishTaskStoryRunChanged(planned, "removed");
        verify(runEventPublisher).publishRoadmapItemChanged("task", planned, "deleted");
    }

    @Test
    void deletingATaskNoRunHolds_announcesNoSetChange() {
        taskService.delete(outsideSet);

        verify(runEventPublisher, never()).publishStoryTasksChanged(any());
        verify(runEventPublisher, never()).publishTaskStoryRunChanged(any(), any());
    }

    /** A finished run's page still lists its set, so the row going away is announced to it. */
    @Test
    void deletingAStory_announcesTheSetRowsOfItsFinishedRuns() {
        jdbc.update("UPDATE task SET status = 'backlog' WHERE id = ?", a);
        finishRun();

        storyService.delete(storyId);

        verify(runEventPublisher).publishStoryTasksChanged(runId);
        verify(runEventPublisher, never()).publishTaskStoryRunChanged(any(), any());
    }

    /** No approval fixed an empty set, so neither Build nor Review may fill it: the run replans. */
    @Test
    void anEmptySetIsNotFilledByCreateTask() {
        jdbc.update("DELETE FROM story_run_task WHERE run_id = ?", runId);

        for (UUID exec : List.of(buildExec, reviewExec)) {
            assertThatThrownBy(() -> create(exec, storyId, "Refill"))
                    .isInstanceOf(ConflictException.class)
                    .hasMessageContaining("Task set is empty")
                    .hasMessageContaining("replan");
        }
        assertThat(tasksTitled("Refill")).isZero();
    }
}
