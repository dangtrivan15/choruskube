package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.catchThrowable;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.GateFinalizeDtos.PlanResponse;
import com.choruskube.core.dto.NodeExecutionResponse;
import com.choruskube.core.dto.PendingGateResponse;
import com.choruskube.core.dto.RunResponse;
import com.choruskube.core.dto.SignalRequest;
import com.choruskube.core.dto.StoryTaskDeletion;
import com.choruskube.core.dto.StoryTaskPlan;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TaskRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import io.temporal.client.WorkflowStub;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * Approve Plan against a real database, with the plan's {@code story_tasks.json} stubbed: an invalid
 * plan refuses the approval at the click and again at the finalize plan step, and while the gate
 * waits, run reads and the pending-gates view list the Tasks approving it would delete. Fixtures
 * commit, since the finalize steps refuse to run inside a transaction, and {@link
 * CommittedFixtureCleaner} removes them.
 */
class StoryRunPlanApprovalIntegrationTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private WorkflowClientRegistry workflowClientRegistry;

    @MockitoBean
    private StoryTaskPlanResolver planResolver;

    @Autowired
    private RunService runService;

    @Autowired
    private PendingGateService pendingGateService;

    @Autowired
    private GateFinalizeService gateFinalizeService;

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
    private JdbcTemplate jdbc;

    private CommittedFixtureCleaner cleaner;
    private UUID projectId;
    private UUID epicId;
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

        String url = "https://github.com/test/story-plan-" + UUID.randomUUID() + ".git";
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        projectId = cleaner.trackSoftwareProject(gitRepoRepo.save(repo).getId());
        epicId = cleaner.trackEpic(jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('Epic', 'd', ?) RETURNING id",
                UUID.class,
                projectId));
        UUID storyId = story("The Story");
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
                        new StoryTaskDeletion(b, "B", "folded into A"),
                        new StoryTaskDeletion(c, "C", "not mentioned by the plan"));
    }

    @Test
    void doneTasksAreNeverListed() {
        done(c);
        plan(keep(a), drop(c, "already shipped"));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(b, "B", "not mentioned by the plan"));
    }

    @Test
    void aTaskMergedInThisRun_isNeverListed() {
        merged(a);
        plan(keep(b));

        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions())
                .containsExactly(new StoryTaskDeletion(c, "C", "not mentioned by the plan"));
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
        when(planResolver.resolve(runId, approvePlan))
                .thenThrow(new IllegalArgumentException("story_tasks.json is not a readable plan"));

        assertThat(refusal()).containsExactly("story_tasks.json is missing or unreadable");
        assertThat(gateOf(runService.getRun(runId)).storyTaskDeletions()).isNull();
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

        assertThat(planned.outcome()).isEqualTo(GateFinalizeService.REFUSED);
        assertThat(planned.reason())
                .isEqualTo("The approved Task plan is invalid: keep names " + a
                        + ", which is not an open Task of this Story");
    }

    private void plan(List<UUID> keep, StoryTaskPlan.Drop... drop) {
        when(planResolver.resolve(runId, approvePlan)).thenReturn(Optional.of(new StoryTaskPlan(keep, List.of(drop))));
    }

    private static List<UUID> keep(UUID... ids) {
        return List.of(ids);
    }

    private static StoryTaskPlan.Drop drop(UUID id, String reason) {
        return new StoryTaskPlan.Drop(id, reason);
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
