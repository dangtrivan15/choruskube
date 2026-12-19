package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.tuple;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.TaskRunFixtures;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.dto.CreateDependencyRequest;
import com.choruskube.core.dto.DependencyEdgeResponse;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.RunSummary;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.TaskRequest;
import com.choruskube.core.dto.TaskResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ForbiddenException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.RunPullRequest;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.TaskGithubIssue;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.GithubIssueState;
import com.choruskube.core.model.enums.Readiness;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.RunPullRequestRepository;
import com.choruskube.core.repository.TaskGithubIssueRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.WorkItemDependencyRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.mockito.Mockito;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.services.s3.S3Client;

@Transactional
public class DefaultTaskServiceTest extends SharedContextTest {

    @Autowired
    private TaskService service;

    @Autowired
    private RunService runService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private WorkItemDependencyService dependencyService;

    @Autowired
    private WorkItemDependencyRepository dependencyRepo;

    @Autowired
    private TaskRepository taskRepo;

    @Autowired
    private RunPullRequestRepository prRepo;

    @Autowired
    private TaskGithubIssueRepository taskGithubIssueRepository;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private S3Client s3Client;

    @PersistenceContext
    private EntityManager entityManager;

    @BeforeEach
    void setUp() {
        WorkflowStub mockStub = Mockito.mock(WorkflowStub.class);
        Mockito.when(workflowClient.newUntypedWorkflowStub(
                        ArgumentMatchers.anyString(), ArgumentMatchers.any(WorkflowOptions.class)))
                .thenReturn(mockStub);
    }

    @Test
    void create_underStory_denormalizesSoftwareProjectIdFromAncestorEpic() {
        GitRepo r = makeRepo("https://github.com/test/task-one.git");
        StoryResponse story = makeStory(r.getId());

        TaskResponse task = service.create(story.id(), new TaskRequest("Task title", "Task desc"));

        assertThat(task.storyId()).isEqualTo(story.id());
        assertThat(task.softwareProject()).isNotNull();
        assertThat(task.softwareProject().id()).isEqualTo(r.getId());
        assertThat(task.status()).isEqualTo("backlog");
        assertThat(task.priority()).isEqualTo("medium");
    }

    @Test
    void get_taskWhoseSoftwareProjectSoftDeleted_stillResolvesRefByName() {
        GitRepo r = makeRepo("https://github.com/test/task-soft-deleted-project.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("Task title", "Task desc"));

        // Soft-delete the project, then flush+clear so the re-read goes through @SQLRestriction
        // rather than the session cache — the cache would serve the just-deleted row and mask the
        // filter that the read path must now tolerate.
        r.setDeletedAt(Instant.now());
        gitRepoRepo.saveAndFlush(r);
        entityManager.flush();
        entityManager.clear();

        TaskResponse read = service.get(task.id());

        assertThat(read.softwareProject()).isNotNull();
        assertThat(read.softwareProject().id()).isEqualTo(r.getId());
        assertThat(read.softwareProject().name()).isEqualTo(r.getName());
    }

    @Test
    void create_withoutPriority_defaultsToMedium() {
        GitRepo r = makeRepo("https://github.com/test/task-priority-default.git");
        StoryResponse story = makeStory(r.getId());

        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        assertThat(task.priority()).isEqualTo("medium");
    }

    @Test
    void create_withExplicitPriority_persistsAndReadsBack() {
        GitRepo r = makeRepo("https://github.com/test/task-priority-explicit.git");
        StoryResponse story = makeStory(r.getId());

        TaskResponse task =
                service.create(story.id(), new TaskRequest("T", "D", com.choruskube.core.model.enums.Priority.high));

        assertThat(task.priority()).isEqualTo("high");
        assertThat(service.get(task.id()).priority()).isEqualTo("high");
    }

    @Test
    void create_underUnknownStory_throwsNotFound() {
        UUID unknown = UUID.randomUUID();
        assertThatThrownBy(() -> service.create(unknown, new TaskRequest("T", "D")))
                .isInstanceOf(NotFoundException.class);
    }

    @Test
    void create_withRunId_underStoryInRunsSoftwareProject_succeeds() {
        GitRepo r = makeRepo("https://github.com/test/task-runid-proj-ok.git");
        StoryResponse story = makeStory(r.getId());

        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"), UUID.randomUUID(), r.getId());

        assertThat(task.storyId()).isEqualTo(story.id());
        assertThat(task.title()).isEqualTo("T");
    }

    @Test
    void create_withRunId_underStoryOutsideRunsSoftwareProject_throwsForbidden() {
        GitRepo r1 = makeRepo("https://github.com/test/task-runid-proj-a.git");
        GitRepo r2 = makeRepo("https://github.com/test/task-runid-proj-b.git");
        StoryResponse story = makeStory(r1.getId());

        // r2 is a real, different SoftwareProject in the same (only, OSS single-tenant) org — the
        // run's resolved software_project_id must still match the ancestor Epic's own, or the
        // Task would silently attach to a Story outside the run's actual target project.
        assertThatThrownBy(() -> service.create(story.id(), new TaskRequest("T", "D"), UUID.randomUUID(), r2.getId()))
                .isInstanceOf(ForbiddenException.class);
    }

    @Test
    void update_nonBacklogTask_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-update-blocked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        linkRun(task.id(), "running");

        assertThatThrownBy(() -> service.update(task.id(), new TaskRequest("New", "D")))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void delete_withDependencyEdge_alsoRemovesDependency() {
        GitRepo r = makeRepo("https://github.com/test/task-delete-dep.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        TaskResponse other = service.create(story.id(), new TaskRequest("Other", "D"));
        DependencyEdgeResponse edge =
                dependencyService.create(new CreateDependencyRequest("task", other.id(), "task", task.id()));

        service.delete(task.id());

        assertThat(dependencyRepo.findById(edge.id())).isEmpty();
    }

    @Test
    void delete_nonBacklogTask_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-delete-blocked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        linkRun(task.id(), "running");

        assertThatThrownBy(() -> service.delete(task.id())).isInstanceOf(ConflictException.class);
    }

    @Test
    void delete_reopenedTaskWithFinishedRun_keepsTheRunUnlinked() {
        GitRepo r = makeRepo("https://github.com/test/task-delete-keeps-run.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.cancelled);
        service.updateStatus(task.id(), WorkItemStatus.backlog, null, null);

        service.delete(task.id());
        entityManager.flush();

        assertThat(taskRepo.existsById(task.id())).isFalse();
        assertThat(jdbc.queryForList("SELECT task_id FROM workflow_run WHERE id = ?", UUID.class, runId))
                .hasSize(1)
                .containsOnlyNulls();
    }

    // ── Run DTOs ─────────────────────────────────────────

    @Test
    void runDtos_carryTheStorySpecVersionTheRunPlannedAgainst() {
        GitRepo r = makeRepo("https://github.com/test/task-run-dto-spec-version.git");
        StoryResponse story = makeStory(r.getId());
        approve(story.id());
        String title = "Spec v2 " + UUID.randomUUID().toString().substring(0, 8);
        TaskResponse task = service.create(story.id(), new TaskRequest(title, "D"));

        UUID runId = linkRun(task.id(), "running");
        jdbc.update("UPDATE workflow_run SET story_spec_version = 2, name = ? WHERE id = ?", title, runId);

        assertThat(service.listRuns(task.id(), PageRequest.of(0, 20)).getContent())
                .extracting(RunSummary::storySpecVersion)
                .containsExactly(2);
        assertThat(runService.getRun(runId).storySpecVersion()).isEqualTo(2);
        assertThat(runService.listRuns(null, title, PageRequest.of(0, 20)).getContent())
                .extracting(RunSummary::id, RunSummary::storySpecVersion)
                .containsExactly(tuple(runId, 2));
    }

    @Test
    void aSecondUnfinishedRunForOneTask_isRefusedByTheDatabase() {
        GitRepo r = makeRepo("https://github.com/test/task-one-live-run.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        WorkflowRun live = runRepo.findById(linkRun(task.id(), "running")).orElseThrow();

        // Written straight through the repository, deliberately going around startCore's row lock
        // and its most-recent-run guard: this asserts the SCHEMA refuses a second unfinished run,
        // so a future caller that starts one without taking that lock fails instead of quietly
        // giving one Task two agents on the same repository.
        WorkflowRun second = new WorkflowRun();
        second.setGraphTemplateId(live.getGraphTemplateId());
        second.setStatus(WorkflowRunStatus.running);
        second.setTaskId(task.id());

        assertThatThrownBy(() -> runRepo.saveAndFlush(second)).isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void complete_beforeMostRecentRunTerminal_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-complete-blocked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        linkRun(task.id(), "running");

        assertThatThrownBy(() -> service.complete(task.id())).isInstanceOf(ConflictException.class);
    }

    @Test
    void complete_afterMostRecentRunTerminal_transitionsToDone() {
        GitRepo r = makeRepo("https://github.com/test/task-complete-ok.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    @Test
    void complete_backlogTask_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-complete-backlog.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        assertThatThrownBy(() -> service.complete(task.id())).isInstanceOf(ConflictException.class);
    }

    // ── "done" means merged: the closure guard ──────────────────────

    @Test
    void complete_withUnmergedPullRequest_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-pr-unmerged.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        registerPr(runId, r.getId(), "https://github.com/test/task-pr-unmerged/pull/1", null);
        markRunTerminal(runId, WorkflowRunStatus.completed);

        assertThatThrownBy(() -> service.complete(task.id()))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("pull/1");
    }

    // ── GitHub issue linkage: the close is a workflow started after commit ──────────────
    //
    // This class is @Transactional, so afterCommit never fires here; TaskIssueCloseIntegrationTest
    // covers the start itself. These pin that completion succeeds whatever the linked issue's state
    // and leaves an open linkage for that workflow to close.

    @Test
    void complete_withOpenLinkedIssue_completesWithNoGitHubClient() {
        GitRepo r = makeRepo("https://github.com/acme/task-issue-linked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);
        TaskGithubIssue linkage = makeLinkage(task.id(), r.getId(), 7, GithubIssueState.open);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
        TaskGithubIssue reloaded =
                taskGithubIssueRepository.findById(linkage.getId()).orElseThrow();
        assertThat(reloaded.getState()).isEqualTo(GithubIssueState.open);
    }

    @Test
    void complete_withNoLinkedIssue_completesWithNoGitHubClient() {
        GitRepo r = makeRepo("https://github.com/acme/task-issue-none.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    @Test
    void complete_withAlreadyClosedLinkedIssue_completesWithNoGitHubClient() {
        GitRepo r = makeRepo("https://github.com/acme/task-issue-already-closed.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);
        makeLinkage(task.id(), r.getId(), 9, GithubIssueState.closed);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    private TaskGithubIssue makeLinkage(UUID taskId, UUID gitRepoId, int issueNumber, GithubIssueState state) {
        TaskGithubIssue issue = new TaskGithubIssue();
        issue.setTaskId(taskId);
        issue.setGitRepoId(gitRepoId);
        issue.setIssueNumber(issueNumber);
        issue.setIssueUrl("https://github.com/acme/repo/issues/" + issueNumber);
        issue.setState(state);
        return taskGithubIssueRepository.saveAndFlush(issue);
    }

    @Test
    void complete_withMergedPullRequest_transitionsToDone() {
        GitRepo r = makeRepo("https://github.com/test/task-pr-merged.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        registerPr(runId, r.getId(), "https://github.com/test/task-pr-merged/pull/1", Instant.now());
        markRunTerminal(runId, WorkflowRunStatus.completed);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    /**
     * The OSS zero-config guarantee: with no GitHub credential configured an agent cannot push,
     * so no PR is ever registered and the board must keep working. Never weaken this test.
     */
    @Test
    void complete_withNoRegisteredPullRequests_transitionsToDone() {
        GitRepo r = makeRepo("https://github.com/test/task-pr-none.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    /**
     * Decision B: only the MOST RECENT run's PRs gate closure. A PR abandoned by an earlier,
     * retried run would otherwise freeze the Task forever, since it will never merge.
     */
    @Test
    void complete_withUnmergedPrFromEarlierRun_stillTransitionsToDone() {
        GitRepo r = makeRepo("https://github.com/test/task-pr-superseded.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        UUID firstRun = linkRun(task.id(), "failed");
        // Both rows share the transaction's now(); the older one must sort as the earlier run.
        jdbc.update("UPDATE workflow_run SET created_at = created_at - interval '1 hour' WHERE id = ?", firstRun);
        registerPr(firstRun, r.getId(), "https://github.com/test/task-pr-superseded/pull/1", null);
        service.updateStatus(task.id(), WorkItemStatus.backlog, null, "run failed");

        UUID secondRun = linkRun(task.id(), "completed");
        registerPr(secondRun, r.getId(), "https://github.com/test/task-pr-superseded/pull/2", Instant.now());

        TaskResponse completed = service.complete(task.id());

        assertThat(completed.status()).isEqualTo("done");
    }

    // ── list(status, pageable): global Kanban board listing ──────────────────────
    // Note: unlike the cloud overlay, OSS core has no organization/tenant concept on Task at all
    // (no org_id column — see V2__work_hierarchy.sql) and its sole ScopeProvider implementation,
    // NoOpScopeProvider, always returns an unconditional conjunction (see NoOpScopeProviderTest) —
    // single-tenant sees everything. So there is no second org to construct here to prove
    // cross-tenant isolation; that guarantee is exercised in the cloud overlay's own
    // DefaultTaskServiceTest against its real (TenantContext-backed) ScopeProvider instead.

    @Test
    void list_unfiltered_returnsAllTasks() {
        GitRepo r = makeRepo("https://github.com/test/task-board-list-all.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse t1 = service.create(story.id(), new TaskRequest("T1", "D"));
        TaskResponse t2 = service.create(story.id(), new TaskRequest("T2", "D"));

        Page<TaskResponse> page =
                service.list(null, PageRequest.of(0, 20, Sort.by("createdAt").descending()));

        assertThat(page.getContent()).extracting(TaskResponse::id).contains(t1.id(), t2.id());
        assertThat(page.getTotalElements()).isGreaterThanOrEqualTo(2);
    }

    @Test
    void list_filteredByStatus_returnsOnlyMatchingRows() {
        GitRepo r = makeRepo("https://github.com/test/task-board-list-filtered.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse backlogTask = service.create(story.id(), new TaskRequest("Still Backlog", "D"));
        TaskResponse startedTask = service.create(story.id(), new TaskRequest("Started", "D"));
        linkRun(startedTask.id(), "running");

        Page<TaskResponse> backlogPage = service.list(
                WorkItemStatus.backlog,
                PageRequest.of(0, 20, Sort.by("createdAt").descending()));
        Page<TaskResponse> inProgressPage = service.list(
                WorkItemStatus.in_progress,
                PageRequest.of(0, 20, Sort.by("createdAt").descending()));

        assertThat(backlogPage.getContent()).extracting(TaskResponse::id).contains(backlogTask.id());
        assertThat(backlogPage.getContent()).extracting(TaskResponse::id).doesNotContain(startedTask.id());
        assertThat(inProgressPage.getContent()).extracting(TaskResponse::id).contains(startedTask.id());
        assertThat(inProgressPage.getContent()).extracting(TaskResponse::id).doesNotContain(backlogTask.id());
    }

    @Test
    void list_readinessStaysNull_usesSharedSingleItemMapper() {
        // The plain listing endpoint deliberately reuses the shared single-item mapper (the same
        // one get()/create() use), NOT the Roadmap Graph View's EpicReadinessAssembler-backed path
        // — readiness is intentionally null here, unlike list(storyId).
        GitRepo r = makeRepo("https://github.com/test/task-board-list-readiness.git");
        StoryResponse story = makeStory(r.getId());
        service.create(story.id(), new TaskRequest("T", "D"));

        Page<TaskResponse> page =
                service.list(null, PageRequest.of(0, 20, Sort.by("createdAt").descending()));

        assertThat(page.getContent()).extracting(TaskResponse::readiness).containsOnlyNulls();
    }

    // ── updateStatus ─────────────────────────

    @Test
    void updateStatus_backlogToInProgress_isRefusedAndStartsNoRun() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-start.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        assertThatThrownBy(() -> service.updateStatus(task.id(), WorkItemStatus.in_progress, null, null))
                .isInstanceOf(ConflictException.class)
                .hasMessage(DefaultTaskService.START_THROUGH_STORY);

        assertThat(service.get(task.id()).status()).isEqualTo("backlog");
        assertThat(service.listRuns(task.id(), PageRequest.of(0, 20)).getContent())
                .isEmpty();
    }

    @Test
    void updateStatus_inProgressToDone_afterMostRecentRunTerminal_transitionsToDone() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-done.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);

        TaskResponse updated = service.updateStatus(
                task.id(), com.choruskube.core.model.enums.WorkItemStatus.done, null, "agent-reported success");

        assertThat(updated.status()).isEqualTo("done");
    }

    @Test
    void updateStatus_inProgressToDone_withMismatchedRunId_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-done-mismatch.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.completed);

        assertThatThrownBy(() -> service.updateStatus(
                        task.id(), com.choruskube.core.model.enums.WorkItemStatus.done, UUID.randomUUID(), null))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void updateStatus_inProgressToBacklog_afterMostRecentRunTerminal_reopens() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-reopen.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        UUID runId = linkRun(task.id(), "running");
        markRunTerminal(runId, WorkflowRunStatus.failed);

        TaskResponse updated = service.updateStatus(
                task.id(), com.choruskube.core.model.enums.WorkItemStatus.backlog, null, "agent-reported failure");

        assertThat(updated.status()).isEqualTo("backlog");
    }

    @Test
    void updateStatus_inProgressToBacklog_beforeMostRecentRunTerminal_throwsConflict() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-reopen-blocked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));
        linkRun(task.id(), "running");

        assertThatThrownBy(() -> service.updateStatus(
                        task.id(), com.choruskube.core.model.enums.WorkItemStatus.backlog, null, null))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void updateStatus_backlogToDone_rejectedAsInvalidTransition() {
        GitRepo r = makeRepo("https://github.com/test/task-updatestatus-invalid.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        assertThatThrownBy(() -> service.updateStatus(
                        task.id(), com.choruskube.core.model.enums.WorkItemStatus.done, null, null))
                .isInstanceOf(com.choruskube.core.exception.InvalidStatusTransitionException.class);
    }

    // ── readiness — the flat list endpoint now populates the field the Roadmap
    // Graph View has always computed, via the same shared EpicReadinessAssembler ──────────────

    @Test
    void list_taskWithNoDependencyEdges_isReady() {
        GitRepo r = makeRepo("https://github.com/test/task-readiness-none.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        List<TaskResponse> result = service.list(story.id());

        assertThat(result).extracting(TaskResponse::readiness).containsExactly(Readiness.READY);
        assertThat(task.readiness())
                .isNull(); // create() itself still returns null (real readiness is scoped to list() only)
    }

    @Test
    void list_taskBlockedByUnfinishedDependency_isBlocked() {
        GitRepo r = makeRepo("https://github.com/test/task-readiness-blocked.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse blocking = service.create(story.id(), new TaskRequest("Blocking", "D"));
        TaskResponse blocked = service.create(story.id(), new TaskRequest("Blocked", "D"));
        dependencyService.create(new CreateDependencyRequest("task", blocking.id(), "task", blocked.id()));

        List<TaskResponse> result = service.list(story.id());

        assertThat(readinessOf(result, blocked.id())).isEqualTo(Readiness.BLOCKED);
        assertThat(readinessOf(result, blocking.id())).isEqualTo(Readiness.READY);
    }

    @Test
    void list_taskBlockedBySiblingStorysTask_underSameEpic_isBlocked() {
        // A Task list request is scoped to its OWNING EPIC's full Story/Task set, not
        // just the requested Story's own Tasks — a Task can be blocked by a Task under a
        // completely different sibling Story in the same Epic.
        GitRepo r = makeRepo("https://github.com/test/task-readiness-cross-story.git");
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "Epic desc", null, r.getId()), null);
        StoryResponse blockerStory = storyService.create(epic.id(), new StoryRequest("Blocker Story", "D"));
        TaskResponse blockerTask = service.create(blockerStory.id(), new TaskRequest("Blocker Task", "D"));
        StoryResponse blockedStory = storyService.create(epic.id(), new StoryRequest("Blocked Story", "D"));
        TaskResponse blockedTask = service.create(blockedStory.id(), new TaskRequest("Blocked Task", "D"));
        dependencyService.create(new CreateDependencyRequest("task", blockerTask.id(), "task", blockedTask.id()));

        List<TaskResponse> result = service.list(blockedStory.id());

        assertThat(readinessOf(result, blockedTask.id())).isEqualTo(Readiness.BLOCKED);
    }

    @Test
    void list_blockerBecomesDone_flipsBlockedTaskToReady() {
        GitRepo r = makeRepo("https://github.com/test/task-readiness-flip.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse blocking = service.create(story.id(), new TaskRequest("Blocking", "D"));
        TaskResponse blocked = service.create(story.id(), new TaskRequest("Blocked", "D"));
        dependencyService.create(new CreateDependencyRequest("task", blocking.id(), "task", blocked.id()));

        assertThat(readinessOf(service.list(story.id()), blocked.id())).isEqualTo(Readiness.BLOCKED);

        markDone(blocking.id());

        assertThat(readinessOf(service.list(story.id()), blocked.id())).isEqualTo(Readiness.READY);
    }

    @Test
    void get_doesNotPopulateReadiness() {
        // Only the flat list endpoints (and the Roadmap Graph View) compute
        // readiness — single-item reads are unaffected and keep returning null.
        GitRepo r = makeRepo("https://github.com/test/task-readiness-get-null.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse blocking = service.create(story.id(), new TaskRequest("Blocking", "D"));
        TaskResponse blocked = service.create(story.id(), new TaskRequest("Blocked", "D"));
        dependencyService.create(new CreateDependencyRequest("task", blocking.id(), "task", blocked.id()));

        TaskResponse fetched = service.get(blocked.id());

        assertThat(fetched.readiness()).isNull();
    }

    private void markDone(UUID taskId) {
        Task t = taskRepo.findById(taskId).orElseThrow();
        t.setStatus(WorkItemStatus.done);
        taskRepo.saveAndFlush(t);
    }

    private static Readiness readinessOf(List<TaskResponse> tasks, UUID taskId) {
        return tasks.stream()
                .filter(t -> t.id().equals(taskId))
                .findFirst()
                .orElseThrow()
                .readiness();
    }

    @Test
    void listRuns_emptyHistory_returnsEmptyPage() {
        GitRepo r = makeRepo("https://github.com/test/task-empty-history.git");
        StoryResponse story = makeStory(r.getId());
        TaskResponse task = service.create(story.id(), new TaskRequest("T", "D"));

        Page<RunSummary> history = service.listRuns(task.id(), PageRequest.of(0, 20));
        assertThat(history.getContent()).isEmpty();
    }

    private UUID linkRun(UUID taskId, String runStatus) {
        entityManager.flush();
        UUID runId = TaskRunFixtures.linkRun(
                jdbc, taskId, TaskRunFixtures.templateId(jdbc, GraphIds.TASK_DELIVERY), runStatus);
        entityManager.clear();
        return runId;
    }

    private void markRunTerminal(UUID runId, WorkflowRunStatus status) {
        WorkflowRun run = runRepo.findById(runId).orElseThrow();
        run.setStatus(status);
        runRepo.saveAndFlush(run);
    }

    private void registerPr(UUID runId, UUID gitRepoId, String prUrl, Instant mergedAt) {
        RunPullRequest pr = new RunPullRequest();
        pr.setWorkflowRunId(runId);
        pr.setGitRepoId(gitRepoId);
        pr.setPrUrl(prUrl);
        pr.setMergedAt(mergedAt);
        prRepo.saveAndFlush(pr);
    }

    private StoryResponse makeStory(UUID softwareProjectId) {
        StoryResponse story = makeUndesignedStory(softwareProjectId);
        approve(story.id());
        return story;
    }

    private StoryResponse makeUndesignedStory(UUID softwareProjectId) {
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "Epic desc", null, softwareProjectId), null);
        return storyService.create(epic.id(), new StoryRequest("Story", "Story desc"));
    }

    private void approve(UUID storyId) {
        entityManager.flush();
        StorySpecFixtures.approve(jdbc, storyId);
    }

    private GitRepo makeRepo(String url) {
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        return gitRepoRepo.save(r);
    }
}
