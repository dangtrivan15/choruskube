package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.assertj.core.api.Assertions.entry;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.controller.InternalRunController;
import com.choruskube.core.dto.CandidateEpicProposal;
import com.choruskube.core.dto.CandidateStoryProposal;
import com.choruskube.core.dto.CandidateTaskProposal;
import com.choruskube.core.dto.CloseTaskIssueWorkflowInput;
import com.choruskube.core.dto.GateFinalizeDtos.MaterializeResponse;
import com.choruskube.core.dto.GateFinalizeDtos.PlanResponse;
import com.choruskube.core.dto.InternalCreateTaskRequest;
import com.choruskube.core.dto.NodeExecutionResponse;
import com.choruskube.core.dto.PendingGateResponse;
import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.dto.RunResponse;
import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.dto.StoryTaskBlocker;
import com.choruskube.core.dto.StoryTaskDeletion;
import com.choruskube.core.dto.StoryTaskPlan;
import com.choruskube.core.dto.StoryTaskWaiter;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TaskGithubIssue;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.GateStampStatus;
import com.choruskube.core.model.enums.GithubIssueState;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TaskGithubIssueRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Pageable;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * Approve Plan against a real database, with the plan's {@code story_tasks.json} stubbed: an invalid
 * plan refuses the approval at the click and again at the finalize plan step, and while the gate
 * waits, run reads and the pending-gates view list the Tasks approving it would delete. Approving
 * it seeds the run's Task set and deletes the Tasks the plan leaves out, and a kept Task waiting
 * outside the Story ends the approval as blocked. Fixtures commit, since the finalize steps refuse
 * to run inside a transaction, and {@link
 * CommittedFixtureCleaner} removes them.
 */
class StoryRunPlanApprovalIntegrationTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private WorkflowClientRegistry workflowClientRegistry;

    @MockitoBean
    private StoryTaskPlanResolver planResolver;

    @MockitoBean
    private AuditSink auditSink;

    @Autowired
    private RunService runService;

    @Autowired
    private PendingGateService pendingGateService;

    @Autowired
    private GateFinalizeService gateFinalizeService;

    @Autowired
    private InternalRunController internalRunController;

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private StoryRunTaskService storyRunTaskService;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private GateStampRepository stampRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private TaskRepository taskRepo;

    @Autowired
    private TaskGithubIssueRepository taskGithubIssueRepo;

    @Autowired
    private JdbcTemplate jdbc;

    private CommittedFixtureCleaner cleaner;
    private WorkflowStub issueCloseStub;
    private UUID projectId;
    private UUID epicId;
    private UUID storyId;
    private UUID storyRunTemplateId;
    private UUID runId;
    private UUID approvePlan;
    private UUID gateExec;
    private UUID a;
    private UUID b;
    private UUID c;
    private UUID taskOfAnotherStory;

    @BeforeEach
    void seedAStoryRunAwaitingApprovePlan() {
        cleaner = new CommittedFixtureCleaner(jdbc);
        when(workflowClientRegistry.clientFor(any())).thenReturn(workflowClient);
        when(workflowClient.newUntypedWorkflowStub(anyString())).thenReturn(mock(WorkflowStub.class));
        issueCloseStub = mock(WorkflowStub.class);
        when(workflowClient.newUntypedWorkflowStub(eq("CloseTaskIssueWorkflow"), any(WorkflowOptions.class)))
                .thenReturn(issueCloseStub);

        String url = "https://github.com/test/story-plan-" + UUID.randomUUID() + ".git";
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        projectId = cleaner.trackSoftwareProject(gitRepoRepo.save(repo).getId());
        epicId = cleaner.trackEpic(jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('Epic', 'd', ?) RETURNING id",
                UUID.class,
                projectId));
        storyId = story("The Story");
        Instant created = Instant.now().minus(1, ChronoUnit.HOURS);
        a = task(storyId, "A", created);
        b = task(storyId, "B", created.plusSeconds(1));
        c = task(storyId, "C", created.plusSeconds(2));
        taskOfAnotherStory = task(story("Another Story"), "Elsewhere", created);

        GraphTemplate template = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.STORY_RUN)
                .orElseThrow();
        Map<String, UUID> nodes = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .collect(Collectors.toMap(TemplateNode::getLabel, TemplateNode::getId));
        approvePlan = nodes.get(StoryRunGraph.APPROVE_PLAN);
        storyRunTemplateId = template.getId();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setStatus(WorkflowRunStatus.awaiting_human);
        run.setStoryId(storyId);
        run.setExternalRunId("story-plan-it-" + UUID.randomUUID());
        run.setInputs("{\"software_project_id\":\"" + projectId + "\",\"story_id\":\"" + storyId + "\"}");
        runId = runRepo.save(run).getId();
        execution(nodes.get(StoryRunGraph.PLAN), NodeExecutionStatus.completed, null);
        gateExec = execution(approvePlan, NodeExecutionStatus.awaiting_human, "async");
    }

    @AfterEach
    void removeEverythingThisTestCommitted() {
        cleaner.deleteAll();
    }

    @Test
    void deletionsListEveryOpenTaskThePlanLeavesOut_withItsReason() {
        plan(keep(a), drop(b, "folded into A"));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(
                        new StoryTaskDeletion(b, "B", "folded into A", List.of()),
                        new StoryTaskDeletion(c, "C", "not mentioned by the plan", List.of()));
    }

    @Test
    void doneTasksAreNeverListed() {
        done(c);
        plan(keep(a), drop(c, "already shipped"));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(b, "B", "not mentioned by the plan", List.of()));
    }

    @Test
    void aTaskMergedInThisRun_isNeverListed() {
        merged(a);
        plan(keep(b));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(c, "C", "not mentioned by the plan", List.of()));
    }

    @Test
    void thePendingGatesViewCarriesTheSameList() {
        plan(keep(a), drop(b, "folded into A"));

        PendingGateResponse pending = pendingGateService.getPendingGates().stream()
                .filter(g -> g.nodeExecutionId().equals(gateExec))
                .findFirst()
                .orElseThrow();

        assertThat(pending.storyTaskDeletions())
                .hasSize(2)
                .isEqualTo(gateOf(runService.getRun(runId)).storyTaskDeletions());
    }

    /** Unpaged, so the gate is found whatever other committed gates the shared database holds. */
    @Test
    void thePendingGatesViewNamesItsRunsStory() {
        RunStorySummary expected = runService.getRun(runId).story();
        assertThat(expected).isNotNull();

        assertThat(pendingGateService.getPendingGates())
                .filteredOn(g -> g.nodeExecutionId().equals(gateExec))
                .singleElement()
                .extracting(PendingGateResponse::story)
                .isEqualTo(expected);
        assertThat(pendingGateService.getPendingGates(Pageable.unpaged()).getContent())
                .filteredOn(g -> g.nodeExecutionId().equals(gateExec))
                .singleElement()
                .extracting(PendingGateResponse::story)
                .isEqualTo(expected);
    }

    @Test
    void aKeptTaskWaitingOnAnOutsideTask_isShownBeforeTheClick() {
        dependency(taskOfAnotherStory, a);
        plan(keep(a));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers())
                .containsExactly(new StoryTaskBlocker(a, "A", "task", taskOfAnotherStory, "Elsewhere"));
    }

    @Test
    void theStoryWaitingOnAnotherStory_isShownWithoutATask() {
        UUID other = jdbc.queryForObject("SELECT story_id FROM task WHERE id = ?", UUID.class, taskOfAnotherStory);
        dependency("story", other, "story", storyId);
        plan(keep(a));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers())
                .containsExactly(new StoryTaskBlocker(null, null, "story", other, "Another Story"));
    }

    /** A merged Task stays in the set whatever the plan says, so its blocker still ends the run blocked. */
    @Test
    void aTaskMergedInThisRunWaitingOutside_isShownThoughThePlanDoesNotKeepIt() {
        merged(a);
        dependency(taskOfAnotherStory, a);
        plan(keep(b));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers())
                .containsExactly(new StoryTaskBlocker(a, "A", "task", taskOfAnotherStory, "Elsewhere"));
    }

    @Test
    void aTaskThePlanLeavesOut_waitsOnNothingTheApprovalKeeps() {
        dependency(taskOfAnotherStory, b);
        plan(keep(a));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers()).isEmpty();
    }

    /** The seed deletes a set Task the re-approval drops, so its blocker cannot end the run blocked. */
    @Test
    void aSetTaskTheReapprovalDrops_isNotShownAsABlocker_andTheApprovalEndsApproved() {
        jdbc.update("INSERT INTO story_run_task (run_id, task_id) VALUES (?, ?)", runId, b);
        dependency(taskOfAnotherStory, b);
        plan(keep(a, c), drop(b, "not needed after all"));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers()).isEmpty();

        approveWith(plan(keep(a, c), drop(b, "not needed after all")), null);
        assertThat(gate().getDecision()).isEqualTo("approved");
    }

    /** A kept Task that is not in the backlog does not join the set, so its blocker cannot end the run blocked. */
    @Test
    void aKeptTaskThatWillNotJoin_isNotShownAsABlocker_andTheApprovalEndsApproved() {
        jdbc.update("UPDATE task SET status = 'in_progress' WHERE id = ?", c);
        dependency(taskOfAnotherStory, c);
        plan(keep(a, b, c));

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers()).isEmpty();

        approveWith(plan(keep(a, b, c)), null);
        assertThat(gate().getDecision()).isEqualTo("approved");
        assertThat(states(runId)).containsOnlyKeys(a, b);
    }

    @Test
    void thePendingGatesViewCarriesTheSameBlockers_andReadsThePlanOnce() {
        dependency(taskOfAnotherStory, a);
        plan(keep(a));

        PendingGateResponse pending = pendingGateService.getPendingGates().stream()
                .filter(g -> g.nodeExecutionId().equals(gateExec))
                .findFirst()
                .orElseThrow();

        assertThat(pending.storyTaskBlockers())
                .containsExactly(new StoryTaskBlocker(a, "A", "task", taskOfAnotherStory, "Elsewhere"));
        verify(planResolver, times(1)).resolve(eq(runId), anyList());
        verify(planResolver, never()).resolve(runId, approvePlan);
    }

    @Test
    void aRunReadReadsTheGatesPlanOnce() {
        plan(keep(a));

        runService.getRun(runId);

        verify(planResolver, times(1)).resolve(eq(runId), anyList());
        verify(planResolver, never()).resolve(runId, approvePlan);
    }

    @Test
    void approveRefusesKeepOfForeignTask() {
        plan(keep(taskOfAnotherStory));
        long tasksBefore = taskRepo.count();

        assertThatThrownBy(() -> runService.signalHumanDecision(runId, gateExec, approve()))
                .isInstanceOf(ValidationException.class)
                .satisfies(e -> assertThat(((ValidationException) e).getErrors())
                        .anyMatch(s -> s.contains(taskOfAnotherStory.toString())));
        assertThat(taskRepo.count()).isEqualTo(tasksBefore);
        assertThat(statusOf(gateExec)).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions()).isNull();
    }

    @Test
    void approveRefusesKeepOfADoneOrUnknownTask() {
        done(c);
        UUID unknown = UUID.randomUUID();
        plan(keep(a, c, unknown));

        assertThat(refusal())
                .containsExactly(
                        "keep names " + c + ", which is not an open Task of this Story",
                        "keep names " + unknown + ", which is not an open Task of this Story");
    }

    @Test
    void replanCannotDropAMergedTask() {
        merged(a);
        plan(keep(b), drop(a, "superseded"));

        assertThat(refusal()).containsExactly("drop names " + a + ", which is merged in this run");
    }

    @Test
    void anIdInBothLists_refusesTheApproval() {
        plan(keep(a, b), drop(b, "not needed"));

        assertThat(refusal()).containsExactly(b + " is in both keep and drop");
    }

    @Test
    void anUnreadableFile_refusesTheApproval() {
        IllegalArgumentException unreadable = new IllegalArgumentException("story_tasks.json is not a readable plan");
        when(planResolver.resolve(runId, approvePlan)).thenThrow(unreadable);
        when(planResolver.resolve(eq(runId), anyList())).thenThrow(unreadable);

        assertThat(refusal()).containsExactly("story_tasks.json is missing or unreadable");
        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions()).isNull();
        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers()).isNull();
    }

    /** The click and the finalize plan step are apart in time: a kept Task can close in between. */
    @Test
    void theFinalizePlanStep_refusesAPlanThatTurnedInvalidAfterTheClick() {
        plan(keep(a, b, c));
        assertThat(runService.signalHumanDecision(runId, gateExec, approve()).outcome())
                .isEqualTo("finalizing");
        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions()).isNull();
        UUID approvalId =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();
        done(a);

        PlanResponse planned = gateFinalizeService.plan(runId, gateExec, approvalId);

        assertThat(gateOf(runService.getRun(runId)).storyTaskBlockers()).isNull();
        assertThat(planned.outcome()).isEqualTo(GateFinalizeService.REFUSED);
        assertThat(planned.reason())
                .isEqualTo("The approved Task plan is invalid: keep names " + a
                        + ", which is not an open Task of this Story");
    }

    @Test
    void approvalSeedsTheSetAndDeletesTheLeftOutTasksInOneStep() {
        approveWith(plan(keep(a, c), drop(b, "not needed")), proposalWithNewTask("N"));

        UUID n = newTask("N");
        assertThat(states(runId))
                .containsOnly(
                        entry(a, StoryTaskState.planned),
                        entry(c, StoryTaskState.planned),
                        entry(n, StoryTaskState.planned));
        assertThat(taskRepo.existsById(b)).isFalse();
        assertThat(gate().getDecision()).isEqualTo("approved");
        assertThat(gate().getResult())
                .contains("Plan approved: 3 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'B' (not needed)");
        verify(auditSink).record(eq(AuditSink.TASK_DELETED), eq("task"), eq(b), anyString());
        verify(runEventPublisher).publishRoadmapItemChanged("task", b, "deleted");
        verify(runEventPublisher).publishStoryTasksChanged(runId);
        verify(runEventPublisher).publishTaskStoryRunChanged(a, "planned");
        verify(runEventPublisher).publishTaskStoryRunChanged(c, "planned");
        verify(runEventPublisher).publishTaskStoryRunChanged(n, "planned");
        verify(runEventPublisher, never()).publishTaskStoryRunChanged(eq(b), anyString());
    }

    /** A re-approval may delete a Task the previous approval put in the set: its row goes with it. */
    @Test
    void aReapprovalThatDeletesASetTask_announcesItsRowGone() {
        jdbc.update("INSERT INTO story_run_task (run_id, task_id) VALUES (?, ?)", runId, b);

        approveWith(plan(keep(a, c), drop(b, "not needed after all")), null);

        assertThat(taskRepo.existsById(b)).isFalse();
        verify(runEventPublisher).publishTaskStoryRunChanged(b, "removed");
        verify(runEventPublisher, never()).publishTaskStoryRunChanged(c, "removed");
    }

    @Test
    void aPlanWithoutAProposalStillSeeds() {
        approveWith(plan(keep(a, b, c)), null);

        assertThat(states(runId))
                .containsOnly(
                        entry(a, StoryTaskState.planned),
                        entry(b, StoryTaskState.planned),
                        entry(c, StoryTaskState.planned));
        assertThat(gate().getDecision()).isEqualTo("approved");
        assertThat(gate().getResult()).isEqualTo("Plan approved: 3 Task(s) in this run's set");
    }

    @Test
    void reapprovalKeepsMergedTasksInTheSet() {
        merged(a);

        approveWith(plan(keep(b)), null);

        assertThat(states(runId)).containsOnly(entry(a, StoryTaskState.merged), entry(b, StoryTaskState.planned));
        assertThat(taskRepo.existsById(c)).isFalse();
        assertThat(gate().getResult())
                .contains("Plan approved: 2 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'C' (not mentioned by the plan)");
    }

    @Test
    void aKeptTaskWaitingOutsideTheStory_endsTheApprovalAsBlocked() {
        dependency(taskOfAnotherStory, a);

        approveWith(plan(keep(a)), null);

        assertThat(gate().getDecision()).isEqualTo("blocked");
        assertThat(gate().getResult()).contains("Ended as blocked", taskOfAnotherStory.toString());
        assertThat(states(runId)).containsOnly(entry(a, StoryTaskState.planned));
    }

    @Test
    void aRepeatedMaterializeWritesNothingTwice() {
        plan(keep(a, c), drop(b, "not needed"));
        UUID approvalId = click(proposalWithNewTask("N"));
        assertThat(gateFinalizeService.plan(runId, gateExec, approvalId).writesRoadmap())
                .isTrue();

        MaterializeResponse first = gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());
        MaterializeResponse again = gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());

        assertThat(again).isEqualTo(first);
        assertThat(tasksTitled("N")).isEqualTo(1);
        assertThat(states(runId)).containsOnlyKeys(a, c, newTask("N"));
        verify(auditSink, times(1)).record(eq(AuditSink.TASK_DELETED), eq("task"), eq(b), anyString());
        verify(runEventPublisher, times(1)).publishRoadmapItemChanged("task", b, "deleted");
    }

    @Test
    void deletedTaskIssueClosesWithoutRecording() {
        linkIssue(b, 42);

        approveWith(plan(keep(a)), null);

        assertThat(taskRepo.existsById(b)).isFalse();
        verify(issueCloseStub)
                .start(argThat((CloseTaskIssueWorkflowInput in) ->
                        in.taskId().equals(b) && in.issueNumber() == 42 && in.skipRecord()));
    }

    /**
     * A publish that fails once the seed has committed, as the publisher's after-commit send can,
     * neither stops the deleted Task's issue close nor reads as a failed seed.
     */
    @Test
    void aPublishFailingAfterTheSeedCommits_neitherStopsTheIssueCloseNorFailsTheNote() {
        linkIssue(b, 42);
        doAnswer(failingAfterCommit()).when(runEventPublisher).publishRoadmapItemChanged("task", b, "deleted");

        approveWith(plan(keep(a, c), drop(b, "not needed")), null);

        assertThat(taskRepo.existsById(b)).isFalse();
        verify(issueCloseStub)
                .start(argThat((CloseTaskIssueWorkflowInput in) ->
                        in.taskId().equals(b) && in.issueNumber() == 42 && in.skipRecord()));
        verify(runEventPublisher).publishStoryTasksChanged(runId);
        assertThat(gate().getDecision()).isEqualTo("approved");
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 2 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'B' (not needed)");
    }

    /** Without a roadmap to write, a seed gate still finalizes in steps, or nothing would seed its set. */
    @Test
    void aSeedGateNeedsFinalizingWithoutARoadmapWrite() {
        ObjectNode snapshot = new ObjectMapper().createObjectNode();
        UUID node = UUID.randomUUID();
        snapshot.putArray("nodes")
                .addObject()
                .put("template_node_id", node.toString())
                .putObject("config_overrides")
                .put("story_task_set", "seed");

        assertThat(runService.needsFinalizing(snapshot, node)).isTrue();
    }

    /** No one saw a Task added after the click in the deletion list, so it is never deleted. */
    @Test
    void aTaskAddedAfterTheClick_survivesTheSeed() {
        plan(keep(a, b, c));
        UUID approvalId = click(null);
        UUID late = task(
                storyId,
                "Added meanwhile",
                stampRepo.findById(approvalId).orElseThrow().getCreatedAt().plusMillis(1));

        finalizeAfterTheClick(approvalId);

        assertThat(taskRepo.findById(late).orElseThrow().getStatus()).isEqualTo(WorkItemStatus.backlog);
        assertThat(states(runId)).containsOnlyKeys(a, b, c);
        assertThat(gate().getResult()).isEqualTo("Plan approved: 3 Task(s) in this run's set");
    }

    /** A Delivery Check that took a kept Task between the click and the seed keeps it out of the set. */
    @Test
    void aKeptTaskThatGotARunOfItsOwnAfterTheClick_doesNotJoin() {
        plan(keep(a, b, c));
        UUID approvalId = click(null);
        liveRunOf(c);
        jdbc.update("UPDATE task SET status = 'in_progress' WHERE id = ?", c);

        finalizeAfterTheClick(approvalId);

        assertThat(states(runId)).containsOnlyKeys(a, b);
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 2 Task(s) in this run's set;"
                        + " did not add 1 Task(s) that are not in the backlog: 'C' (in_progress)");
    }

    /** This run could never start a Task its own finished run left in progress, so it does not join. */
    @Test
    void aKeptTaskLeftInProgressByItsOwnFinishedRun_doesNotJoin() {
        UUID ownRun = liveRunOf(c);
        jdbc.update("UPDATE workflow_run SET status = 'failed' WHERE id = ?", ownRun);
        jdbc.update("UPDATE task SET status = 'in_progress' WHERE id = ?", c);

        approveWith(plan(keep(a, b, c)), null);

        assertThat(states(runId)).containsOnlyKeys(a, b);
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 2 Task(s) in this run's set;"
                        + " did not add 1 Task(s) that are not in the backlog: 'C' (in_progress)");
    }

    @Test
    void aTaskWithALiveRunOfItsOwn_isNeitherListedNorDeleted() {
        liveRunOf(c);
        plan(keep(a));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(b, "B", "not mentioned by the plan", List.of()));

        approveWith(plan(keep(a)), null);

        assertThat(taskRepo.existsById(b)).isFalse();
        assertThat(taskRepo.existsById(c)).isTrue();
        verify(auditSink, never()).record(eq(AuditSink.TASK_DELETED), eq("task"), eq(c), anyString());
    }

    /** Only the Tasks the click listed are deleted; one its own live run hid stays after that run ends. */
    @Test
    void aTaskWhoseOwnRunEndsAfterTheClick_survivesTheSeed() {
        UUID ownRun = liveRunOf(c);
        plan(keep(a));
        UUID approvalId = click(null);
        jdbc.update("UPDATE workflow_run SET status = 'failed' WHERE id = ?", ownRun);

        finalizeAfterTheClick(approvalId);

        assertThat(taskRepo.existsById(c)).isTrue();
        assertThat(taskRepo.existsById(b)).isFalse();
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 1 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'B' (not mentioned by the plan)");
    }

    /** An approval recorded without a deletion list, such as one older than the list, deletes nothing. */
    @Test
    void anApprovalWithoutAStoredList_deletesNothing() {
        plan(keep(a));

        finalizeAfterTheClick(approvalRecordedWithoutAList());

        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(taskRepo.existsById(c)).isTrue();
        assertThat(states(runId)).containsOnly(entry(a, StoryTaskState.planned));
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 1 Task(s) in this run's set; nothing deleted: this approval recorded"
                        + " no list of Tasks to delete");
    }

    /** A retry after a claim that stored nothing must not seed or delete a second time. */
    @Test
    void aRetryAfterAClaimThatStoredNothing_appliesNothingOfThePlan() {
        plan(keep(a), drop(b, "not needed"));
        UUID approvalId = click(null);
        gateFinalizeService.plan(runId, gateExec, approvalId);
        jdbc.update("UPDATE gate_stamp SET materialized_at = now() WHERE id = ?", approvalId);

        gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());
        gateFinalizeService.complete(runId, gateExec, approvalId, List.of(), List.of());

        assertThat(states(runId)).isEmpty();
        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(gate().getResult())
                .isEqualTo("Applying the approved plan stopped partway, so this run's Task set and the approved"
                        + " changes may be incomplete.");
    }

    /** The plan is read again at the seed: one that turned invalid deletes nothing. */
    @Test
    void aSeedThatFindsThePlanInvalid_deletesNothing() {
        plan(keep(a), drop(b, "not needed"));
        UUID approvalId = click(null);
        assertThat(gateFinalizeService.plan(runId, gateExec, approvalId).outcome())
                .isEqualTo(GateFinalizeService.PROCEED);
        done(a);

        gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());
        gateFinalizeService.complete(runId, gateExec, approvalId, List.of(), List.of());

        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(taskRepo.existsById(c)).isTrue();
        assertThat(states(runId)).isEmpty();
        assertThat(gate().getResult()).isEqualTo("Seeding this run's Task set failed");
    }

    /** A failed seed leaves the set empty: Build can neither fill it nor finish on it, so it replans. */
    @Test
    void afterAFailedSeed_buildCanNeitherFillNorFinishTheEmptySet() {
        plan(keep(a), drop(b, "not needed"));
        UUID approvalId = click(null);
        gateFinalizeService.plan(runId, gateExec, approvalId);
        done(a);
        gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());
        gateFinalizeService.complete(runId, gateExec, approvalId, List.of(), List.of());
        assertThat(gate().getResult()).isEqualTo(GateFinalizeService.SEED_FAILED);
        UUID build = execution(nodeOf(StoryRunGraph.BUILD), NodeExecutionStatus.running, null);

        assertThatThrownBy(() -> internalRunController.createTask(
                        runId, build, epicId, storyId, new InternalCreateTaskRequest("Rebuilt from the plan", "d")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("replan");
        assertThatThrownBy(() -> internalRunService.submitDecision(runId, build, "built"))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("Task set is empty");
        assertThat(internalRunService.submitDecision(runId, build, "replan")).isEqualTo("replan");
        assertThat(tasksTitled("Rebuilt from the plan")).isZero();
    }

    /** A Task the approval created and someone deleted before the seed locked it is named, not dropped. */
    @Test
    void aCreatedTaskDeletedBeforeTheSeed_isNamedInTheNote() {
        plan(keep(a, b, c));
        UUID gone = UUID.randomUUID();

        String note = storyRunTaskService
                .seedAtPlanApproval(
                        runId,
                        approvePlan,
                        List.of(gone),
                        new StoryRunTaskService.ListedDeletions(List.of(), List.of()))
                .note();

        assertThat(note)
                .isEqualTo("Plan approved: 3 Task(s) in this run's set; did not add 1 Task(s) deleted since the"
                        + " approval: " + gone);
    }

    /** Only the materialize step seeds; completing without it would drop the approved plan. */
    @Test
    void aCompletionThatSkipsTheSeed_isRefused() {
        plan(keep(a));
        UUID approvalId = click(null);
        gateFinalizeService.plan(runId, gateExec, approvalId);

        assertThatThrownBy(() -> gateFinalizeService.complete(runId, gateExec, approvalId, List.of(), List.of()))
                .isInstanceOf(ConflictException.class);

        assertThat(gate().getDecision()).isNull();
        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(states(runId)).isEmpty();
    }

    // ── work outside the Story that waits on a Task the plan deletes ─────────────

    /** Only what sits outside the Story is listed: the Task's own waits and edges inside the Story go unnamed. */
    @Test
    void aTaskThePlanDeletes_listsTheWorkOutsideTheStoryThatWaitsOnIt() {
        UUID other = jdbc.queryForObject("SELECT story_id FROM task WHERE id = ?", UUID.class, taskOfAnotherStory);
        dependency("task", c, "task", taskOfAnotherStory);
        dependency("task", c, "story", other);
        dependency("task", c, "epic", epicId);
        dependency("task", c, "task", a);
        dependency("task", c, "story", storyId);
        dependency("task", taskOfAnotherStory, "task", c);
        jdbc.update(
                "UPDATE work_item_dependency SET created_at = now() + (CASE blocked_item_type"
                        + " WHEN 'task' THEN interval '0 s' WHEN 'story' THEN interval '1 s' ELSE interval '2 s' END)"
                        + " WHERE blocking_item_id = ?",
                c);
        plan(keep(a, b));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(
                        c,
                        "C",
                        "not mentioned by the plan",
                        List.of(
                                new StoryTaskWaiter(
                                        edge("task", c, "task", taskOfAnotherStory),
                                        "task",
                                        taskOfAnotherStory,
                                        "Elsewhere",
                                        "story",
                                        other,
                                        "Another Story"),
                                new StoryTaskWaiter(
                                        edge("task", c, "story", other),
                                        "story",
                                        other,
                                        "Another Story",
                                        "epic",
                                        epicId,
                                        "Epic"),
                                new StoryTaskWaiter(
                                        edge("task", c, "epic", epicId), "epic", epicId, "Epic", null, null, null))));
    }

    @Test
    void aConfirmedOutsideWait_isDeletedWithItsTask() {
        dependency(b, taskOfAnotherStory);
        UUID wait = edge("task", b, "task", taskOfAnotherStory);
        plan(keep(a, c), drop(b, "not needed"));

        finalizeAfterTheClick(clickConfirming(List.of(wait)));

        assertThat(taskRepo.existsById(b)).isFalse();
        assertThat(edgeExists(wait)).isFalse();
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 2 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'B' (not needed)");
    }

    /** An approval that confirms nothing, such as one sent without the field, keeps a Task something outside waits on. */
    @Test
    void anUnconfirmedOutsideWait_keepsItsTask_andTheNoteNamesIt() {
        dependency(b, taskOfAnotherStory);
        UUID wait = edge("task", b, "task", taskOfAnotherStory);
        plan(keep(a), drop(b, "not needed"));

        approveWith(plan(keep(a), drop(b, "not needed")), null);

        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(edgeExists(wait)).isTrue();
        assertThat(taskRepo.existsById(c)).isFalse();
        assertThat(states(runId)).containsOnly(entry(a, StoryTaskState.planned));
        assertThat(gate().getResult())
                .isEqualTo("Plan approved: 1 Task(s) in this run's set; deleted 1 Task(s) the plan leaves out:"
                        + " 'C' (not mentioned by the plan); did not delete 1 Task(s) that work outside this Story"
                        + " waits on, which the approval did not confirm: 'B' (Task 'Elsewhere' ("
                        + taskOfAnotherStory + ") waits on it)");
    }

    /** No one confirmed a wait added after the click, so its Task survives the seed. */
    @Test
    void anOutsideWaitAddedAfterTheClick_keepsItsTask() {
        plan(keep(a, c), drop(b, "not needed"));
        UUID approvalId = clickConfirming(List.of());
        dependency(b, taskOfAnotherStory);

        finalizeAfterTheClick(approvalId);

        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(gate().getResult()).contains("did not delete 1 Task(s) that work outside this Story waits on");
    }

    /** The approval stores only waits the gate listed: an id it never showed confirms nothing. */
    @Test
    void theApprovalRecordsOnlyConfirmationsOfWaitsTheGateListed() {
        dependency(b, taskOfAnotherStory);
        UUID wait = edge("task", b, "task", taskOfAnotherStory);
        plan(keep(a, c), drop(b, "not needed"));

        UUID approvalId = clickConfirming(List.of(UUID.randomUUID(), wait, wait));

        assertThat(jdbc.queryForObject(
                        "SELECT story_task_waits::text FROM gate_stamp WHERE id = ?", String.class, approvalId))
                .isEqualTo("[\"" + wait + "\"]");
    }

    /** An approval held from before waits were confirmed carries a deletion list and no confirmations. */
    @Test
    void anApprovalRecordedBeforeWaitsWereConfirmed_keepsOnlyTasksWaitedOn() {
        dependency(b, taskOfAnotherStory);
        plan(keep(a), drop(b, "not needed"));
        UUID approvalId = approvalRecordedWithoutAList();
        jdbc.update(
                "UPDATE gate_stamp SET story_task_deletions = ?::jsonb WHERE id = ?",
                "[\"" + b + "\", \"" + c + "\"]",
                approvalId);

        finalizeAfterTheClick(approvalId);

        assertThat(taskRepo.existsById(b)).isTrue();
        assertThat(taskRepo.existsById(c)).isFalse();
    }

    /** The click, then plan, materialize and complete, as the workflow drives them. */
    private void approveWith(StoryTaskPlan plan, RoadmapCandidatesDocument proposal) {
        finalizeAfterTheClick(click(proposal));
    }

    private UUID click(RoadmapCandidatesDocument proposal) {
        return clickWith(new SignalRequest("approved", null, null, proposal));
    }

    /** Approves as a reviewer who confirmed deleting {@code confirmedWaits} with the listed Tasks. */
    private UUID clickConfirming(List<UUID> confirmedWaits) {
        return clickWith(new SignalRequest("approved", null, null, null, confirmedWaits));
    }

    private UUID clickWith(SignalRequest request) {
        assertThat(runService.signalHumanDecision(runId, gateExec, request).outcome())
                .isEqualTo("finalizing");
        return stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();
    }

    private void finalizeAfterTheClick(UUID approvalId) {
        PlanResponse planned = gateFinalizeService.plan(runId, gateExec, approvalId);
        assertThat(planned.outcome()).isEqualTo(GateFinalizeService.PROCEED);
        assertThat(planned.writesRoadmap()).isTrue();
        gateFinalizeService.materialize(runId, gateExec, approvalId, List.of());
        assertThat(gateFinalizeService
                        .complete(runId, gateExec, approvalId, List.of(), List.of())
                        .outcome())
                .isEqualTo(GateFinalizeService.COMPLETED);
    }

    /** A new Task under this run's Story, as Plan's roadmap proposal would add it. */
    private RoadmapCandidatesDocument proposalWithNewTask(String title) {
        CandidateTaskProposal task = new CandidateTaskProposal(title, "d", null, null, null, null);
        CandidateStoryProposal story = new CandidateStoryProposal(null, null, List.of(task), null, null, storyId);
        CandidateEpicProposal epic =
                new CandidateEpicProposal(null, null, null, null, null, List.of(story), null, null, epicId);
        return new RoadmapCandidatesDocument(null, List.of(epic), null);
    }

    private Map<UUID, StoryTaskState> states(UUID run) {
        Map<UUID, StoryTaskState> states = new HashMap<>();
        jdbc.query(
                "SELECT task_id, state::text AS state FROM story_run_task WHERE run_id = ?",
                rs -> {
                    states.put(rs.getObject("task_id", UUID.class), StoryTaskState.valueOf(rs.getString("state")));
                },
                run);
        return states;
    }

    private UUID newTask(String title) {
        return jdbc.queryForObject("SELECT id FROM task WHERE story_id = ? AND title = ?", UUID.class, storyId, title);
    }

    private int tasksTitled(String title) {
        return jdbc.queryForObject(
                "SELECT count(*) FROM task WHERE story_id = ? AND title = ?", Integer.class, storyId, title);
    }

    private NodeExecution gate() {
        return execRepo.findById(gateExec).orElseThrow();
    }

    private void dependency(UUID blocking, UUID blocked) {
        dependency("task", blocking, "task", blocked);
    }

    private void dependency(String blockingType, UUID blocking, String blockedType, UUID blocked) {
        jdbc.update(
                "INSERT INTO work_item_dependency"
                        + " (blocking_item_type, blocking_item_id, blocked_item_type, blocked_item_id)"
                        + " VALUES (?, ?, ?, ?)",
                blockingType,
                blocking,
                blockedType,
                blocked);
    }

    private UUID edge(String blockingType, UUID blocking, String blockedType, UUID blocked) {
        return jdbc.queryForObject(
                "SELECT id FROM work_item_dependency WHERE blocking_item_type = ? AND blocking_item_id = ?"
                        + " AND blocked_item_type = ? AND blocked_item_id = ?",
                UUID.class,
                blockingType,
                blocking,
                blockedType,
                blocked);
    }

    private boolean edgeExists(UUID id) {
        return jdbc.queryForObject("SELECT count(*) FROM work_item_dependency WHERE id = ?", Integer.class, id) > 0;
    }

    private void linkIssue(UUID task, int number) {
        TaskGithubIssue issue = new TaskGithubIssue();
        issue.setTaskId(task);
        issue.setGitRepoId(projectId);
        issue.setIssueNumber(number);
        issue.setIssueUrl("https://github.com/test/story-plan/issues/" + number);
        issue.setState(GithubIssueState.open);
        taskGithubIssueRepo.save(issue);
    }

    private UUID liveRunOf(UUID task) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(storyRunTemplateId);
        run.setStatus(WorkflowRunStatus.running);
        run.setTaskId(task);
        run.setExternalRunId("task-run-it-" + UUID.randomUUID());
        return runRepo.save(run).getId();
    }

    /** Claims the gate with an approval record that carries no deletion list. */
    private UUID approvalRecordedWithoutAList() {
        jdbc.update("UPDATE node_execution SET status = 'finalizing' WHERE id = ?", gateExec);
        GateStamp stamp = new GateStamp();
        stamp.setWorkflowRunId(runId);
        stamp.setGateTemplateNodeId(approvePlan);
        stamp.setGateLabel(StoryRunGraph.APPROVE_PLAN);
        stamp.setStampedNodeExecutionId(gateExec);
        stamp.setStampMode(StampMode.always);
        stamp.setRecheckRounds(0);
        stamp.setStatus(GateStampStatus.finalizing);
        return stampRepo.save(stamp).getId();
    }

    /** Stubs both reads of the plan: from the gate's node, and from its already-resolved artifacts. */
    private StoryTaskPlan plan(List<UUID> keep, StoryTaskPlan.Drop... drop) {
        StoryTaskPlan plan = new StoryTaskPlan(keep, List.of(drop));
        when(planResolver.resolve(runId, approvePlan)).thenReturn(Optional.of(plan));
        when(planResolver.resolve(eq(runId), anyList())).thenReturn(Optional.of(plan));
        return plan;
    }

    private static List<UUID> keep(UUID... ids) {
        return List.of(ids);
    }

    private static StoryTaskPlan.Drop drop(UUID id, String reason) {
        return new StoryTaskPlan.Drop(id, reason);
    }

    /** Fails a send as the publisher does: after the commit inside a transaction, at once outside one. */
    private static Answer<Void> failingAfterCommit() {
        return invocation -> {
            RuntimeException failure = new IllegalStateException("the message broker is unavailable");
            if (!TransactionSynchronizationManager.isSynchronizationActive()) {
                throw failure;
            }
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    throw failure;
                }
            });
            return null;
        };
    }

    private static SignalRequest approve() {
        return new SignalRequest("approved", null, null, null);
    }

    /** The click's refusal, after which the gate still waits for a person. */
    private List<String> refusal() {
        Throwable thrown = catchThrowable(() -> runService.signalHumanDecision(runId, gateExec, approve()));
        assertThat(thrown).isInstanceOf(ValidationException.class);
        assertThat(statusOf(gateExec)).isEqualTo(NodeExecutionStatus.awaiting_human);
        return ((ValidationException) thrown).getErrors();
    }

    private NodeExecutionResponse gateOf(RunResponse run) {
        return run.nodeExecutions().stream()
                .filter(e -> e.id().equals(gateExec))
                .findFirst()
                .orElseThrow();
    }

    private UUID nodeOf(String label) {
        return templateNodeRepo.findByGraphTemplateId(storyRunTemplateId).stream()
                .filter(n -> label.equals(n.getLabel()))
                .findFirst()
                .orElseThrow()
                .getId();
    }

    private NodeExecutionStatus statusOf(UUID exec) {
        return execRepo.findById(exec).orElseThrow().getStatus();
    }

    private UUID story(String title) {
        return jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, ?, 'd') RETURNING id",
                UUID.class,
                epicId,
                title);
    }

    private UUID task(UUID story, String title, Instant createdAt) {
        return jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id, created_at)"
                        + " VALUES (?, ?, 'd', ?, ?) RETURNING id",
                UUID.class,
                story,
                title,
                projectId,
                Timestamp.from(createdAt));
    }

    private void done(UUID task) {
        jdbc.update("UPDATE task SET status = 'done' WHERE id = ?", task);
    }

    private void merged(UUID task) {
        jdbc.update(
                "INSERT INTO story_run_task (run_id, task_id, state, branches)"
                        + " VALUES (?, ?, 'merged', CAST(? AS jsonb))",
                runId,
                task,
                "[{\"repo\":\"repo\",\"branch\":\"choruskube-run-" + runId + "\",\"sha\":\"" + "a".repeat(40) + "\"}]");
    }

    private UUID execution(UUID templateNode, NodeExecutionStatus status, String finalizeMode) {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(templateNode);
        exec.setGraphVersion(1);
        exec.setStatus(status);
        exec.setFinalizeMode(finalizeMode);
        exec.setArtifactRefs("{}");
        if (status == NodeExecutionStatus.completed) {
            exec.setCompletedAt(Instant.now().minusSeconds(60));
        }
        return execRepo.save(exec).getId();
    }
}
