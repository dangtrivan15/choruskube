package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.entry;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.CloseTaskIssueWorkflowInput;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.InternalUpdateRunStatusRequest;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.StoryRunTaskUpdateRequest;
import com.choruskube.core.dto.TaskRequest;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.RunPullRequest;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.TaskGithubIssue;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.RunPullRequestRepository;
import com.choruskube.core.repository.StoryRunTaskRepository;
import com.choruskube.core.repository.TaskGithubIssueRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import java.sql.SQLException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.IllegalTransactionStateException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * A run finishing and its Task closing are one state change: the Task closes in the transaction
 * that moves its run to a terminal status, and only once every pull request the run registered
 * has merged. A story run settles its whole Task set in that same transaction.
 *
 * <p>Deliberately NOT {@code @Transactional}. "Same transaction" and "after commit" are only
 * observable when something actually commits, so every write here does, and {@link
 * CommittedFixtureCleaner} removes it afterwards.
 */
public class TaskSettlementIntegrationTest extends SharedContextTest {

    private static final String LOCK_NOT_AVAILABLE = "55P03";

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private RunService runService;

    @Autowired
    private TaskSettlementService taskSettlementService;

    @Autowired
    private StoryRunTaskService storyRunTaskService;

    @Autowired
    private TaskService taskService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private TaskRepository taskRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private RunPullRequestRepository prRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private TaskGithubIssueRepository taskGithubIssueRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private StoryRunTaskRepository storyRunTaskRepo;

    @Autowired
    private PlatformTransactionManager txManager;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private WorkflowClientRegistry workflowClientRegistry;

    private CommittedFixtureCleaner cleaner;
    private WorkflowStub issueCloseStub;
    private final List<UUID> graphTemplateIds = new ArrayList<>();
    private GitRepo repo;
    private UUID graphTemplateId;

    @BeforeEach
    void setUp() {
        cleaner = new CommittedFixtureCleaner(jdbc);
        issueCloseStub = mock(WorkflowStub.class);
        when(workflowClient.newUntypedWorkflowStub(any())).thenReturn(mock(WorkflowStub.class));
        when(workflowClient.newUntypedWorkflowStub(eq("CloseTaskIssueWorkflow"), any(WorkflowOptions.class)))
                .thenReturn(issueCloseStub);
        when(workflowClientRegistry.clientFor(any())).thenReturn(workflowClient);

        repo = makeRepo();
        GraphTemplate template = new GraphTemplate();
        template.setName("Task settlement template");
        template.setGraphId("task-settlement-" + UUID.randomUUID());
        template.setVersion(1);
        graphTemplateId = graphTemplateRepo.save(template).getId();
        graphTemplateIds.add(graphTemplateId);
    }

    @AfterEach
    void removeEverythingThisTestCommitted() {
        cleaner.deleteAll();
        graphTemplateIds.forEach(id -> jdbc.update("DELETE FROM graph_template WHERE id = ?", id));
    }

    @Test
    void aRunFinishingWithEveryPullRequestMerged_closesItsTask() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        registerPullRequest(run, 2, Instant.now());

        finish(run, "completed");

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.done);
        assertThat(runRepo.findById(run.getId()).orElseThrow().getStatus()).isEqualTo(WorkflowRunStatus.completed);
    }

    @Test
    void anUnmergedPullRequest_leavesTheTaskOpenAndTheRunStillFinishes() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        registerPullRequest(run, 2, null);

        finish(run, "completed");

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.in_progress);
        assertThat(runRepo.findById(run.getId()).orElseThrow().getStatus()).isEqualTo(WorkflowRunStatus.completed);
    }

    /** Nothing merged, so nothing says the work landed. */
    @Test
    void aRunThatOpenedNoPullRequest_leavesTheTaskOpen() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);

        finish(run, "completed");

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.in_progress);
    }

    /** A late report for a run the Task has moved past: only the latest run may close the Task. */
    @Test
    void aSupersededRunReportingLate_leavesTheTaskToItsLatestRun() {
        UUID taskId = inProgressTask();
        WorkflowRun superseded = runFor(taskId, WorkflowRunStatus.cancelled);
        registerPullRequest(superseded, 1, Instant.now());
        runFor(taskId);

        finish(superseded, "cancelled");

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.in_progress);
    }

    @Test
    void reportingTheSameFinishTwice_closesTheTaskOnce() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());

        finish(run, "completed");
        finish(run, "completed");

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.done);
        verify(runEventPublisher, times(1)).publishRoadmapItemChanged("task", taskId, "done");
    }

    @Test
    void aTaskSomeoneAlreadyClosed_doesNotStopTheRunFinishing() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        Task task = taskRepo.findById(taskId).orElseThrow();
        task.setStatus(WorkItemStatus.done);
        taskRepo.save(task);

        finish(run, "completed");

        assertThat(runRepo.findById(run.getId()).orElseThrow().getStatus()).isEqualTo(WorkflowRunStatus.completed);
        verify(runEventPublisher, never()).publishRoadmapItemChanged("task", taskId, "done");
    }

    /**
     * The other half of "one state change": a closure that fails takes the finish down with it, so
     * the orchestrator's retry finds the run still open rather than a finished run whose Task can
     * now only be closed by hand.
     */
    @Test
    void aClosureThatFails_rollsTheRunFinishBack() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        doThrow(new IllegalStateException("broker down"))
                .when(runEventPublisher)
                .publishRoadmapItemChanged("task", taskId, "done");

        assertThatThrownBy(() -> finish(run, "completed")).isInstanceOf(IllegalStateException.class);

        assertThat(runRepo.findById(run.getId()).orElseThrow().getStatus()).isEqualTo(WorkflowRunStatus.running);
        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.in_progress);
    }

    @Test
    void cancellingARunWhoseEveryPullRequestMerged_closesItsTask() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());

        runService.cancelRun(run.getId());

        assertThat(statusOf(taskId)).isEqualTo(WorkItemStatus.done);
        assertThat(runRepo.findById(run.getId()).orElseThrow().getStatus()).isEqualTo(WorkflowRunStatus.cancelled);
    }

    /** The close starts after the commit, naming the run whose finish settled the Task. */
    @Test
    void theLinkedGithubIssue_closesAfterTheCommit() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        TaskGithubIssue issue = new TaskGithubIssue();
        issue.setTaskId(taskId);
        issue.setGitRepoId(repo.getId());
        issue.setIssueNumber(42);
        issue.setIssueUrl(repo.getUrl() + "/issues/42");
        taskGithubIssueRepo.save(issue);

        finish(run, "completed");

        ArgumentCaptor<Object> input = ArgumentCaptor.forClass(Object.class);
        verify(issueCloseStub, times(1)).start(input.capture());
        assertThat(input.getValue()).isInstanceOfSatisfying(CloseTaskIssueWorkflowInput.class, in -> {
            assertThat(in.taskId()).isEqualTo(taskId);
            assertThat(in.runId()).isEqualTo(run.getId());
            assertThat(in.ownerRepo()).isEqualTo(repo.getName());
            assertThat(in.issueNumber()).isEqualTo(42);
        });
    }

    /**
     * Fails after the Task is already marked done, so only deferring the start to after commit keeps
     * it from closing the issue of a finish that is then rolled back.
     */
    @Test
    void aRolledBackFinish_neverClosesTheLinkedGithubIssue() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);
        registerPullRequest(run, 1, Instant.now());
        TaskGithubIssue issue = new TaskGithubIssue();
        issue.setTaskId(taskId);
        issue.setGitRepoId(repo.getId());
        issue.setIssueNumber(43);
        issue.setIssueUrl(repo.getUrl() + "/issues/43");
        taskGithubIssueRepo.save(issue);
        doThrow(new IllegalStateException("broker down"))
                .when(runEventPublisher)
                .publishRunStatusChanged(run.getId(), "completed");

        assertThatThrownBy(() -> finish(run, "completed")).isInstanceOf(IllegalStateException.class);

        verify(workflowClient, never())
                .newUntypedWorkflowStub(eq("CloseTaskIssueWorkflow"), any(WorkflowOptions.class));
        verify(issueCloseStub, never()).start(any());
    }

    /** A story run's merged Task closes its issue after commit, as a Task run's does. */
    @Test
    void aRolledBackStoryRunFinish_neverClosesAMergedTasksIssue() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        registerPullRequest(run, 1, Instant.now());
        linkIssue(merged, 46);
        doThrow(new IllegalStateException("broker down"))
                .when(runEventPublisher)
                .publishRunStatusChanged(run.getId(), "completed");

        assertThatThrownBy(() -> finish(run, "completed")).isInstanceOf(IllegalStateException.class);

        verify(issueCloseStub, never()).start(any());
        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.in_progress);
    }

    @Test
    void settlingOutsideATransaction_isRefused() {
        UUID taskId = inProgressTask();
        WorkflowRun run = runFor(taskId);

        assertThatThrownBy(() -> taskSettlementService.closeIfSettledBy(run))
                .isInstanceOf(IllegalTransactionStateException.class);
    }

    /** The rest of the set, still unfinished, goes back to the backlog for the Story's next run. */
    @Test
    void aStoryRunFinishingWithEveryPrMerged_closesItsMergedTasks() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID alsoMerged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID started = taskIn(storyId, WorkItemStatus.in_progress);
        UUID built = taskIn(storyId, WorkItemStatus.in_progress);
        UUID planned = taskIn(storyId, WorkItemStatus.backlog);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, alsoMerged, StoryTaskState.merged);
        inSet(run, started, StoryTaskState.started);
        inSet(run, built, StoryTaskState.built);
        inSet(run, planned, StoryTaskState.planned);
        registerPullRequest(run, 1, Instant.now());
        registerPullRequest(run, 2, Instant.now());
        linkIssue(merged, 44);
        clearInvocations(runEventPublisher);

        finish(run, "completed");

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.done);
        assertThat(statusOf(alsoMerged)).isEqualTo(WorkItemStatus.done);
        assertThat(statusOf(started)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(built)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(planned)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statesOf(run))
                .containsOnly(
                        entry(merged, StoryTaskState.merged),
                        entry(alsoMerged, StoryTaskState.merged),
                        entry(started, StoryTaskState.started),
                        entry(built, StoryTaskState.built),
                        entry(planned, StoryTaskState.planned));
        verify(runEventPublisher).publishRoadmapItemChanged("task", merged, "done");
        verify(runEventPublisher).publishRoadmapItemChanged("task", started, "backlog");
        verify(runEventPublisher).publishRoadmapItemChanged("task", built, "backlog");
        verify(runEventPublisher, never()).publishRoadmapItemChanged(eq("task"), eq(planned), any());
        ArgumentCaptor<Object> input = ArgumentCaptor.forClass(Object.class);
        verify(issueCloseStub, times(1)).start(input.capture());
        assertThat(input.getValue()).isInstanceOfSatisfying(CloseTaskIssueWorkflowInput.class, in -> {
            assertThat(in.taskId()).isEqualTo(merged);
            assertThat(in.runId()).isEqualTo(run.getId());
            assertThat(in.skipRecord()).isFalse();
        });
    }

    /** Settled as a Task run's finish is: what decides is whether the work landed, not how the run ended. */
    @Test
    void cancellingAStoryRunWhoseEveryPrMerged_closesItsMergedTasks() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID started = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, started, StoryTaskState.started);
        registerPullRequest(run, 1, Instant.now());

        runService.cancelRun(run.getId());

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.done);
        assertThat(statusOf(started)).isEqualTo(WorkItemStatus.backlog);
    }

    @Test
    void aBlockedOrCancelledStoryRun_returnsItsTasksToBacklog() {
        UUID blockedStory = newStory();
        UUID blockedStarted = taskIn(blockedStory, WorkItemStatus.in_progress);
        UUID blockedMerged = taskIn(blockedStory, WorkItemStatus.in_progress);
        WorkflowRun blocked = storyRunFor(blockedStory);
        inSet(blocked, blockedStarted, StoryTaskState.started);
        inSet(blocked, blockedMerged, StoryTaskState.merged);

        UUID cancelledStory = newStory();
        UUID cancelledBuilt = taskIn(cancelledStory, WorkItemStatus.in_progress);
        UUID cancelledMerged = taskIn(cancelledStory, WorkItemStatus.in_progress);
        WorkflowRun cancelled = storyRunFor(cancelledStory);
        inSet(cancelled, cancelledBuilt, StoryTaskState.built);
        inSet(cancelled, cancelledMerged, StoryTaskState.merged);
        registerPullRequest(cancelled, 1, Instant.now());
        registerPullRequest(cancelled, 2, null);

        finish(blocked, "blocked");
        runService.cancelRun(cancelled.getId());

        assertThat(statusOf(blockedStarted)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(blockedMerged)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(cancelledBuilt)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(cancelledMerged)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statesOf(blocked)).containsKeys(blockedStarted, blockedMerged);
        assertThat(statesOf(cancelled)).containsKeys(cancelledBuilt, cancelledMerged);
        verify(runEventPublisher, never()).publishRoadmapItemChanged(eq("task"), any(), eq("done"));
    }

    /** A failed run waiting for a retry has not ended, so its Tasks are still being worked on. */
    @Test
    void awaitingRetryKeepsTasksInProgress() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID started = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, started, StoryTaskState.started);
        registerPullRequest(run, 1, Instant.now());
        clearInvocations(runEventPublisher);

        finish(run, "awaiting_retry");

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.in_progress);
        assertThat(statusOf(started)).isEqualTo(WorkItemStatus.in_progress);
        verify(runEventPublisher, never()).publishRoadmapItemChanged(eq("task"), any(), any());
    }

    /** Nothing merged, so nothing says the work landed, even for a Task the run recorded merged. */
    @Test
    void aCompletedStoryRunWithoutPrs_closesNothing() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID built = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, built, StoryTaskState.built);

        finish(run, "completed");

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statusOf(built)).isEqualTo(WorkItemStatus.backlog);
        verify(runEventPublisher, never()).publishRoadmapItemChanged(eq("task"), any(), eq("done"));
    }

    @Test
    void reportingTheSameStoryRunFinishTwice_isHarmless() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID started = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, started, StoryTaskState.started);
        registerPullRequest(run, 1, Instant.now());
        clearInvocations(runEventPublisher);

        finish(run, "completed");
        finish(run, "completed");

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.done);
        assertThat(statusOf(started)).isEqualTo(WorkItemStatus.backlog);
        verify(runEventPublisher, times(1)).publishRoadmapItemChanged("task", merged, "done");
        verify(runEventPublisher, times(1)).publishRoadmapItemChanged("task", started, "backlog");
    }

    /** Settling is idempotent on its own, not only behind the finish's repeat-end short-circuit. */
    @Test
    void settlingTheSameStoryRunTwiceInOneTransaction_changesNothingTheSecondTime() {
        UUID storyId = newStory();
        UUID merged = taskIn(storyId, WorkItemStatus.in_progress);
        UUID started = taskIn(storyId, WorkItemStatus.in_progress);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, merged, StoryTaskState.merged);
        inSet(run, started, StoryTaskState.started);
        registerPullRequest(run, 1, Instant.now());
        linkIssue(merged, 45);

        new TransactionTemplate(txManager).executeWithoutResult(status -> {
            WorkflowRun locked = runRepo.findByIdForUpdate(run.getId()).orElseThrow();
            locked.setStatus(WorkflowRunStatus.completed);
            runRepo.save(locked);

            assertThat(storyRunTaskService.settle(locked)).isTrue();
            clearInvocations(runEventPublisher);
            assertThat(storyRunTaskService.settle(locked)).isFalse();
            verifyNoInteractions(runEventPublisher);
        });

        assertThat(statusOf(merged)).isEqualTo(WorkItemStatus.done);
        assertThat(statusOf(started)).isEqualTo(WorkItemStatus.backlog);
        verify(issueCloseStub, times(1)).start(any());
    }

    /**
     * An agent's move queued behind the finish's lock on its Task sees the run ended. Let through, it
     * would start a Task that no run settles any more.
     */
    @Test
    void aMoveQueuedBehindTheFinish_isRefused() throws Exception {
        UUID storyId = newStory();
        UUID planned = taskIn(storyId, WorkItemStatus.backlog);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, planned, StoryTaskState.planned);
        UUID build = buildExecution(run);

        TransactionTemplate tx = new TransactionTemplate(txManager);
        CountDownLatch settled = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> finishing = pool.submit(() -> tx.executeWithoutResult(status -> {
                finish(run, "cancelled");
                settled.countDown();
                awaitOrFail(release);
            }));
            assertThat(settled.await(30, TimeUnit.SECONDS)).isTrue();

            Future<Throwable> move = pool.submit(() -> {
                try {
                    storyRunTaskService.move(
                            run.getId(),
                            build,
                            planned,
                            new StoryRunTaskUpdateRequest(StoryTaskState.started, null, null));
                    return null;
                } catch (Throwable t) {
                    return t;
                }
            });
            awaitALockWait();
            release.countDown();
            finishing.get(30, TimeUnit.SECONDS);

            assertThat(move.get(30, TimeUnit.SECONDS)).isInstanceOf(ForbiddenException.class);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(statusOf(planned)).isEqualTo(WorkItemStatus.backlog);
        assertThat(statesOf(run)).containsOnly(entry(planned, StoryTaskState.planned));
    }

    /**
     * Every Task deleter locks the Task and then, through the cascade, its set row. A move that took
     * the row first and then waited on the Task would deadlock against such a delete.
     */
    @Test
    void aMoveWaitingOnItsTaskHoldsNoLockOnTheSetRow() throws Exception {
        UUID storyId = newStory();
        UUID planned = taskIn(storyId, WorkItemStatus.backlog);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, planned, StoryTaskState.planned);
        UUID build = buildExecution(run);

        TransactionTemplate tx = new TransactionTemplate(txManager);
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> holder = pool.submit(() -> tx.executeWithoutResult(status -> {
                taskRepo.findWithLockById(planned).orElseThrow();
                locked.countDown();
                awaitOrFail(release);
            }));
            assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();
            Future<?> move = pool.submit(() -> storyRunTaskService.move(
                    run.getId(), build, planned, new StoryRunTaskUpdateRequest(StoryTaskState.started, null, null)));
            awaitALockWait();

            assertThat(jdbc.queryForObject(
                            "SELECT 1 FROM story_run_task WHERE run_id = ? AND task_id = ? FOR NO KEY UPDATE NOWAIT",
                            Integer.class,
                            run.getId(),
                            planned))
                    .isEqualTo(1);

            release.countDown();
            holder.get(30, TimeUnit.SECONDS);
            move.get(30, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(statesOf(run)).containsOnly(entry(planned, StoryTaskState.started));
    }

    /** Two moves of one Task serialise: the second reads the first's committed state. */
    @Test
    void twoMovesOfOneTask_applyOneAfterTheOther() throws Exception {
        UUID storyId = newStory();
        UUID planned = taskIn(storyId, WorkItemStatus.backlog);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, planned, StoryTaskState.planned);
        UUID build = buildExecution(run);
        StoryRunTaskUpdateRequest start = new StoryRunTaskUpdateRequest(StoryTaskState.started, null, null);

        TransactionTemplate tx = new TransactionTemplate(txManager);
        CountDownLatch moved = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> first = pool.submit(() -> tx.executeWithoutResult(status -> {
                storyRunTaskService.move(run.getId(), build, planned, start);
                moved.countDown();
                awaitOrFail(release);
            }));
            assertThat(moved.await(30, TimeUnit.SECONDS)).isTrue();
            Future<Throwable> second = pool.submit(() -> {
                try {
                    storyRunTaskService.move(run.getId(), build, planned, start);
                    return null;
                } catch (Throwable t) {
                    return t;
                }
            });
            awaitALockWait();
            release.countDown();
            first.get(30, TimeUnit.SECONDS);

            assertThat(second.get(30, TimeUnit.SECONDS))
                    .isInstanceOf(ConflictException.class)
                    .hasMessage("A Task cannot move from started to started");
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
        assertThat(statusOf(planned)).isEqualTo(WorkItemStatus.in_progress);
    }

    /**
     * A move holds its row FOR NO KEY UPDATE: another writer of the row waits, while the KEY SHARE an
     * insert's foreign-key check takes does not.
     */
    @Test
    void theRowLockerHoldsTheRowForNoKeyUpdate() throws Exception {
        UUID storyId = newStory();
        UUID planned = taskIn(storyId, WorkItemStatus.backlog);
        WorkflowRun run = storyRunFor(storyId);
        inSet(run, planned, StoryTaskState.planned);
        String probe = "SELECT 1 FROM story_run_task WHERE run_id = ? AND task_id = ? FOR %s NOWAIT";

        TransactionTemplate tx = new TransactionTemplate(txManager);
        CountDownLatch locked = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<?> holder = pool.submit(() -> tx.executeWithoutResult(status -> {
                storyRunTaskRepo.findLocked(run.getId(), planned).orElseThrow();
                locked.countDown();
                awaitOrFail(release);
            }));
            assertThat(locked.await(30, TimeUnit.SECONDS)).isTrue();

            assertThatThrownBy(() ->
                            jdbc.queryForObject(probe.formatted("NO KEY UPDATE"), Integer.class, run.getId(), planned))
                    .rootCause()
                    .isInstanceOf(SQLException.class)
                    .extracting(e -> ((SQLException) e).getSQLState())
                    .isEqualTo(LOCK_NOT_AVAILABLE);
            assertThat(jdbc.queryForObject(probe.formatted("KEY SHARE"), Integer.class, run.getId(), planned))
                    .isEqualTo(1);

            release.countDown();
            holder.get(30, TimeUnit.SECONDS);
        } finally {
            release.countDown();
            pool.shutdownNow();
        }
    }

    private void finish(WorkflowRun run, String status) {
        internalRunService.updateRunStatus(run.getId(), new InternalUpdateRunStatusRequest(status));
    }

    private WorkItemStatus statusOf(UUID taskId) {
        return taskRepo.findById(taskId).orElseThrow().getStatus();
    }

    private UUID inProgressTask() {
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "Epic desc", null, repo.getId()), null);
        cleaner.trackEpic(epic.id());
        StoryResponse story = storyService.create(epic.id(), new StoryRequest("Story", "Story desc"));
        UUID taskId = taskService
                .create(story.id(), new TaskRequest("Task", "Task desc"))
                .id();
        Task task = taskRepo.findById(taskId).orElseThrow();
        task.setStatus(WorkItemStatus.in_progress);
        taskRepo.save(task);
        return taskId;
    }

    private WorkflowRun runFor(UUID taskId) {
        return runFor(taskId, WorkflowRunStatus.running);
    }

    private WorkflowRun runFor(UUID taskId, WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(graphTemplateId);
        run.setTaskId(taskId);
        run.setStatus(status);
        run.setExternalRunId("choruskube-run-" + UUID.randomUUID());
        return runRepo.save(run);
    }

    private UUID newStory() {
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "Epic desc", null, repo.getId()), null);
        cleaner.trackEpic(epic.id());
        return storyService
                .create(epic.id(), new StoryRequest("Story", "Story desc"))
                .id();
    }

    private UUID taskIn(UUID storyId, WorkItemStatus status) {
        UUID taskId = taskService
                .create(storyId, new TaskRequest("Task", "Task desc"))
                .id();
        Task task = taskRepo.findById(taskId).orElseThrow();
        task.setStatus(status);
        taskRepo.save(task);
        return taskId;
    }

    /** A live run of the Story Run template, the shape a Story's start gives it: no Task of its own. */
    private WorkflowRun storyRunFor(UUID storyId) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(graphTemplateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.STORY_RUN)
                .orElseThrow()
                .getId());
        run.setStoryId(storyId);
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("choruskube-run-" + UUID.randomUUID());
        run.setInputs("{\"software_project_id\":\"" + repo.getId() + "\",\"story_id\":\"" + storyId + "\"}");
        return runRepo.save(run);
    }

    private void inSet(WorkflowRun run, UUID taskId, StoryTaskState state) {
        jdbc.update(
                "INSERT INTO story_run_task (run_id, task_id, state) VALUES (?, ?, CAST(? AS story_task_state))",
                run.getId(),
                taskId,
                state.name());
    }

    private Map<UUID, StoryTaskState> statesOf(WorkflowRun run) {
        Map<UUID, StoryTaskState> states = new HashMap<>();
        jdbc.query(
                "SELECT task_id, state::text AS state FROM story_run_task WHERE run_id = ?",
                rs -> {
                    states.put(rs.getObject("task_id", UUID.class), StoryTaskState.valueOf(rs.getString("state")));
                },
                run.getId());
        return states;
    }

    private UUID buildExecution(WorkflowRun run) {
        UUID buildNode = templateNodeRepo.findByGraphTemplateId(run.getGraphTemplateId()).stream()
                .filter(n -> StoryRunGraph.BUILD.equals(n.getLabel()))
                .findFirst()
                .orElseThrow()
                .getId();
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(buildNode);
        exec.setGraphVersion(1);
        exec.setStatus(NodeExecutionStatus.running);
        exec.setArtifactRefs("{}");
        return execRepo.save(exec).getId();
    }

    private void linkIssue(UUID taskId, int number) {
        TaskGithubIssue issue = new TaskGithubIssue();
        issue.setTaskId(taskId);
        issue.setGitRepoId(repo.getId());
        issue.setIssueNumber(number);
        issue.setIssueUrl(repo.getUrl() + "/issues/" + number);
        taskGithubIssueRepo.save(issue);
    }

    /** Waits until some backend in this database is blocked on a lock: the move, queued on the Task row. */
    private void awaitALockWait() throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject(
                    "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
                    Integer.class);
            if (waiting != null && waiting > 0) {
                return;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("the move never queued on the Task row");
    }

    private static void awaitOrFail(CountDownLatch latch) {
        try {
            if (!latch.await(30, TimeUnit.SECONDS)) {
                throw new IllegalStateException("latch not released");
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException(e);
        }
    }

    private void registerPullRequest(WorkflowRun run, int number, Instant mergedAt) {
        RunPullRequest pr = new RunPullRequest();
        pr.setWorkflowRunId(run.getId());
        pr.setGitRepoId(repo.getId());
        pr.setPrUrl(repo.getUrl().replace(".git", "") + "/pull/" + number);
        pr.setPrNumber(number);
        pr.setMergedAt(mergedAt);
        prRepo.save(pr);
    }

    private GitRepo makeRepo() {
        String url = "https://github.com/test/task-settlement-"
                + UUID.randomUUID().toString().substring(0, 8) + ".git";
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        GitRepo saved = gitRepoRepo.save(r);
        cleaner.trackSoftwareProject(saved.getId());
        return saved;
    }
}
