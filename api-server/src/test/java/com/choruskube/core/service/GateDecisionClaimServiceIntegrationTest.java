package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimRequest;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.dto.GateDecisionDtos.StorySpecMove;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.TaskRequest;
import com.choruskube.core.dto.TaskResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.GateStampStatus;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

/**
 * The orchestrator's gate-decision claim step against a real database: a final decision moves the
 * gate to {@code running} and voids any pending re-check; an approval claims the gate exactly as
 * the signal path does, except under a caller-assigned stamp id; a Story-spec move writes the spec
 * and guidance under the decision's own id. Every write is idempotent to a repeat of the same
 * decision, and refuses cleanly otherwise.
 *
 * <p>Not {@code @Transactional}: {@link GateDecisionClaimService} mixes a bulk compare-and-set
 * update with ordinary entity saves on the same row, across what are separate transactions in
 * production. Wrapping the whole test in one transaction would share one Hibernate session across
 * them instead, so a later read of the same id returns the session's stale pre-update copy rather
 * than re-querying — exactly the bug the real compare-and-set exists to avoid. Each fixture commits
 * for real, as in production, and {@link CommittedFixtureCleaner} tears it down afterward.
 */
class GateDecisionClaimServiceIntegrationTest extends SharedContextTest {

    @MockitoBean
    private AuditSink auditSink;

    @MockitoBean
    private UploadService uploadService;

    @MockitoBean
    private RunEventPublisher events;

    @Autowired
    private GateDecisionClaimService claimService;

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
    private GateRecheckService gateRecheck;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private TaskService taskService;

    @Autowired
    private JdbcTemplate jdbc;

    private CommittedFixtureCleaner cleaner;
    private UUID repoId;
    private TemplateNode finalApproval;
    private final AtomicInteger nextIteration = new AtomicInteger(1);

    @BeforeEach
    void setUp() {
        cleaner = new CommittedFixtureCleaner(jdbc);

        String url = "https://github.com/claim-it/repo-" + UUID.randomUUID();
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        repo.setSecrets("[]");
        repoId = cleaner.trackSoftwareProject(gitRepoRepo.save(repo).getId());

        GraphTemplate featureDev = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.FEATURE_DEVELOPMENT)
                .orElseThrow();
        List<TemplateNode> nodes = templateNodeRepo.findByGraphTemplateId(featureDev.getId());
        finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
    }

    @AfterEach
    void tearDown() {
        cleaner.deleteAll();
    }

    private WorkflowRun newRun() {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(finalApproval.getGraphTemplateId());
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("claim-it-" + UUID.randomUUID());
        run.setInputs("{\"software_project_id\":\"" + repoId + "\"}");
        return runRepo.save(run);
    }

    /** Each run's gates get successive iterations: a run may carry more than one in a test. */
    private NodeExecution newUpdateIntakeGate(WorkflowRun run) {
        NodeExecution gate = new NodeExecution();
        gate.setWorkflowRunId(run.getId());
        gate.setTemplateNodeId(finalApproval.getId());
        gate.setGraphVersion(1);
        gate.setIteration(nextIteration.getAndIncrement());
        gate.setStatus(NodeExecutionStatus.awaiting_human);
        gate.setFinalizeMode("async");
        gate.setDecisionIntake("update");
        gate.setArtifactRefs("{}");
        gate.setResult("Tests passed");
        return execRepo.save(gate);
    }

    @Test
    void finalDecision_movesToRunning_andVoidsAPendingRecheck() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        GateStamp held = gateRecheck.holdFromFinalizing(gateRecheck
                .begin(run.getId(), gate, "final_approval", StampMode.always, null, null, null)
                .getId());

        GateClaimResponse response = claimService.claim(
                run.getId(), gate.getId(), new GateClaimRequest("rereview", "fb", "{}", null, null, UUID.randomUUID()));

        assertThat(response.approvalId()).isNull();
        assertThat(response.result()).contains("Tests passed", "fb");
        assertThat(execRepo.findById(gate.getId()).orElseThrow().getStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(execRepo.findById(gate.getId()).orElseThrow().getDecision()).isEqualTo("rereview");
        assertThat(stampRepo.findById(held.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.voided);
    }

    @Test
    void approval_movesToFinalizing_andInsertsTheStampWithTheAssignedId() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        UUID decisionId = UUID.randomUUID();

        GateClaimResponse response = claimService.claim(
                run.getId(), gate.getId(), new GateClaimRequest("approved", "fb", "{}", null, null, decisionId));

        assertThat(response.approvalId()).isEqualTo(decisionId);
        assertThat(execRepo.findById(gate.getId()).orElseThrow().getStatus()).isEqualTo(NodeExecutionStatus.finalizing);
        GateStamp stamp = stampRepo.findById(decisionId).orElseThrow();
        assertThat(stamp.getId()).isEqualTo(decisionId);
        assertThat(stamp.getStatus()).isEqualTo(GateStampStatus.finalizing);
    }

    @Test
    void approval_voidsAHeldOrLeftBehindApproval() {
        WorkflowRun run = trackedRun();
        NodeExecution earlierGate = newUpdateIntakeGate(run);
        GateStamp leftBehind =
                gateRecheck.begin(run.getId(), earlierGate, "final_approval", StampMode.always, null, null, null);
        earlierGate.setStatus(NodeExecutionStatus.completed);
        execRepo.save(earlierGate);
        NodeExecution gate = newUpdateIntakeGate(run);

        claimService.claim(
                run.getId(), gate.getId(), new GateClaimRequest("approved", null, "{}", null, null, UUID.randomUUID()));

        assertThat(stampRepo.findById(leftBehind.getId()).orElseThrow().getStatus())
                .isEqualTo(GateStampStatus.voided);
    }

    @Test
    void repeatedApprovalClaim_returnsTheSameApprovalId_withExactlyOneStampRow() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        UUID decisionId = UUID.randomUUID();
        GateClaimRequest req = new GateClaimRequest("approved", "fb", "{}", null, null, decisionId);

        GateClaimResponse first = claimService.claim(run.getId(), gate.getId(), req);
        GateClaimResponse second = claimService.claim(run.getId(), gate.getId(), req);

        assertThat(first.approvalId()).isEqualTo(second.approvalId()).isEqualTo(decisionId);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(run.getId()))
                .hasSize(1);
    }

    @Test
    void repeatedFinalClaim_onAnAlreadyRunningUpdateGate_returnsTheSameResult() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        GateClaimRequest req = new GateClaimRequest("rereview", "fb", "{}", null, null, UUID.randomUUID());

        GateClaimResponse first = claimService.claim(run.getId(), gate.getId(), req);
        GateClaimResponse second = claimService.claim(run.getId(), gate.getId(), req);

        assertThat(first.result()).isEqualTo(second.result());
        assertThat(execRepo.findById(gate.getId()).orElseThrow().getStatus()).isEqualTo(NodeExecutionStatus.running);
    }

    @Test
    void storySpecMove_recordsVersion_andWritesSpecAndGuidanceUnderTheDecisionsAttemptId() {
        UUID storyId = makeStory();
        int version = StorySpecFixtures.approve(jdbc, storyId); // v1
        TaskResponse task = taskService.create(storyId, new TaskRequest("Task", "D"));
        WorkflowRun run = newRun();
        run.setTaskId(task.id());
        run.setStorySpecVersion(version);
        run = runRepo.save(run);
        NodeExecution gate = newUpdateIntakeGate(run);
        int newVersion = StorySpecFixtures.approve(jdbc, storyId); // v2
        UUID decisionId = UUID.randomUUID();
        String guidanceRefsJson = "{\"human_guidance.md\":\"prefix/runs/" + run.getId() + "/gate-attachments/"
                + gate.getId() + "/" + decisionId + "/human_guidance.md\"}";
        when(uploadService.uploadGateText(
                        anyString(), eq(run.getId()), eq(gate.getId()), eq(decisionId), anyString(), anyString()))
                .thenReturn(guidanceRefsJson);

        GateClaimResponse response = claimService.claim(
                run.getId(),
                gate.getId(),
                new GateClaimRequest(
                        "redraft",
                        null,
                        null,
                        null,
                        new StorySpecMove(version, newVersion, "Guidance text"),
                        decisionId));

        verify(uploadService).overwriteRunInput(run.getId(), "story_spec.md", "# Story spec (test fixture)");
        verify(uploadService)
                .uploadGateText(
                        anyString(),
                        eq(run.getId()),
                        eq(gate.getId()),
                        eq(decisionId),
                        eq("human_guidance.md"),
                        eq("Guidance text"));
        assertThat(runRepo.findById(run.getId()).orElseThrow().getStorySpecVersion())
                .isEqualTo(newVersion);
        assertThat(response.attachmentRefs()).contains("human_guidance.md");
    }

    @Test
    void aDifferentDecisionOnAnAlreadyClaimedGate_is409() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        claimService.claim(
                run.getId(), gate.getId(), new GateClaimRequest("approved", null, "{}", null, null, UUID.randomUUID()));

        assertThatThrownBy(() -> claimService.claim(
                        run.getId(),
                        gate.getId(),
                        new GateClaimRequest("rereview", null, "{}", null, null, UUID.randomUUID())))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void claimOnAnUnmarkedSignalPathGate_is409() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        gate.setDecisionIntake(null);
        execRepo.save(gate);

        assertThatThrownBy(() -> claimService.claim(
                        run.getId(),
                        gate.getId(),
                        new GateClaimRequest("approved", null, "{}", null, null, UUID.randomUUID())))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void aForeignAttachmentRef_isRefusedBeforeAnyWrite() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);
        String foreignRef = "{\"x\":\"other-org/runs/" + UUID.randomUUID() + "/x.txt\"}";

        assertThatThrownBy(() -> claimService.claim(
                        run.getId(),
                        gate.getId(),
                        new GateClaimRequest("approved", null, foreignRef, null, null, UUID.randomUUID())))
                .isInstanceOf(ValidationException.class);

        assertThat(execRepo.findById(gate.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.awaiting_human);
        verify(uploadService, never()).overwriteRunInput(any(), any(), any());
    }

    @Test
    void statusEvent_publishedAfterCommit_andNotOnAConflictRefusal() {
        WorkflowRun run = trackedRun();
        NodeExecution gate = newUpdateIntakeGate(run);

        claimService.claim(
                run.getId(), gate.getId(), new GateClaimRequest("rereview", null, "{}", null, null, UUID.randomUUID()));
        // The signal path's own event for a final decision, which refreshes the pending-gates feed.
        verify(events).publishNodeStatusChanged(run.getId(), gate.getId(), "signaled");

        NodeExecution alreadyGone = newUpdateIntakeGate(run);
        alreadyGone.setStatus(NodeExecutionStatus.completed);
        execRepo.save(alreadyGone);
        org.mockito.Mockito.clearInvocations(events);

        assertThatThrownBy(() -> claimService.claim(
                        run.getId(),
                        alreadyGone.getId(),
                        new GateClaimRequest("approved", null, "{}", null, null, UUID.randomUUID())))
                .isInstanceOf(ConflictException.class);
        verify(events, never()).publishNodeStatusChanged(eq(run.getId()), eq(alreadyGone.getId()), anyString());
    }

    /** A run tracked directly, since it carries no {@code task_id} for the Epic cascade to reach. */
    private WorkflowRun trackedRun() {
        WorkflowRun run = newRun();
        cleaner.trackWorkflowRun(run.getId());
        return run;
    }

    private UUID makeStory() {
        String url = "https://github.com/claim-it-story/repo-" + UUID.randomUUID();
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        GitRepo repo = gitRepoRepo.save(r);
        cleaner.trackSoftwareProject(repo.getId());
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "D", null, repo.getId()), null);
        cleaner.trackEpic(epic.id());
        StoryResponse story = storyService.create(epic.id(), new StoryRequest("Story", "D"));
        return story.id();
    }
}
