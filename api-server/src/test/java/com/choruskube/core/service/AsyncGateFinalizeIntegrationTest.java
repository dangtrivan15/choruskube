package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.CommittedFixtureCleaner;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.dto.InternalUpdateNodeExecutionRequest;
import com.choruskube.core.model.DriftRecheckConfig.StampMode;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.NodeExecutionRepoBase;
import com.choruskube.core.model.RunPullRequest;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.GateStampStatus;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.repository.EpicRepository;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepoBaseRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.RunPullRequestRepository;
import com.choruskube.core.repository.TaskGithubIssueRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.jayway.jsonpath.JsonPath;
import io.temporal.client.WorkflowStub;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;

/**
 * The shipped Final Approval on the asynchronous path, against a real database: the click claims
 * the gate and replies at once, and the internal steps the workflow drives merge and write the
 * roadmap exactly once, send a refused approval back to waiting, and re-apply a held one.
 */
class AsyncGateFinalizeIntegrationTest extends SharedContextTest {

    private static final String STEPS = "/internal/runs/{runId}/node-executions/{exec}/gate-finalize";

    @MockitoBean
    private AuditSink auditSink;

    @MockitoBean
    private UploadService uploadService;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private NodeExecutionRepoBaseRepository baseRepo;

    @Autowired
    private GateStampRepository stampRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private RunPullRequestRepository prRepo;

    @Autowired
    private EpicRepository epicRepo;

    @Autowired
    private TaskGithubIssueRepository taskGithubIssueRepo;

    @Autowired
    private JdbcTemplate jdbc;

    private CommittedFixtureCleaner cleaner;
    private UUID runId;
    private UUID repoId;
    private String ownerRepo;
    private TemplateNode testNode;
    private TemplateNode finalApproval;
    private NodeExecution gateExec;
    private WorkflowStub stub;

    @BeforeEach
    void setUp() {
        cleaner = new CommittedFixtureCleaner(jdbc);
        stub = mock(WorkflowStub.class);
        when(workflowClient.newUntypedWorkflowStub(anyString())).thenReturn(stub);

        String url = "https://github.com/async-it/repo-" + UUID.randomUUID();
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        repo.setSecrets("[]");
        repoId = cleaner.trackSoftwareProject(gitRepoRepo.save(repo).getId());
        ownerRepo = RepoNameUtil.deriveOwnerRepoName(url);

        GraphTemplate featureDev = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.FEATURE_DEVELOPMENT)
                .orElseThrow();
        List<TemplateNode> nodes = templateNodeRepo.findByGraphTemplateId(featureDev.getId());
        testNode = nodes.stream()
                .filter(n -> "test".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(featureDev.getId());
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("async-it-" + UUID.randomUUID());
        run.setInputs("{\"software_project_id\":\"" + repoId + "\"}");
        runId = cleaner.trackWorkflowRun(runRepo.save(run).getId());

        completedTestRun(Instant.now().minusSeconds(120).truncatedTo(ChronoUnit.MILLIS), "base-1", 1);
        gateExec = asyncGate(NodeExecutionStatus.awaiting_human, 1);
    }

    @AfterEach
    void removeEverythingThisTestCommitted() {
        epicRepo.findBySoftwareProjectIdOrderByCreatedAtDesc(repoId).forEach(e -> cleaner.trackEpic(e.getId()));
        cleaner.deleteAll();
    }

    @Test
    void approve_repliesFinalizing_thenOneStepCompleteOfAnUnwrittenRoadmap_conflicts_recordingOnlyTheMerges()
            throws Exception {
        RunPullRequest pr = pullRequest(11, "https://github.com/" + ownerRepo + "/pull/11");

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\",\"feedback\":\"ship it\","
                                + "\"editedCandidates\":{\"epics\":[{\"title\":\"Async follow-up\",\"stories\":[{\"title\":\"First slice\","
                                + "\"tasks\":[{\"title\":\"Do the thing\"}]}]}]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"))
                .andExpect(jsonPath("$.staleRepos").doesNotExist());

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.finalizing);
        List<GateStamp> stamps = stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
        assertThat(stamps).singleElement().extracting(GateStamp::getStatus).isEqualTo(GateStampStatus.finalizing);
        UUID approvalId = stamps.get(0).getId();
        assertThat(payload()).contains("approvalId=" + approvalId);

        mockMvc.perform(post(STEPS + "/{approval}/plan", runId, gateExec.getId(), approvalId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("proceed"))
                .andExpect(jsonPath("$.compares.length()").value(1))
                .andExpect(jsonPath("$.compares[0].gitRepoId").value(repoId.toString()))
                .andExpect(jsonPath("$.compares[0].ownerRepo").value(ownerRepo))
                .andExpect(jsonPath("$.compares[0].branch").value("main"))
                .andExpect(jsonPath("$.compares[0].baseSha").value("base-1"))
                .andExpect(jsonPath("$.prs.length()").value(1))
                .andExpect(jsonPath("$.prs[0].rowId").value(pr.getId().toString()))
                .andExpect(jsonPath("$.prs[0].ownerRepo").value(ownerRepo))
                .andExpect(jsonPath("$.prs[0].number").value(11))
                .andExpect(jsonPath("$.prs[0].label").value(ownerRepo + "#11"))
                .andExpect(jsonPath("$.prs[0].prUrl").value(pr.getPrUrl()))
                .andExpect(jsonPath("$.mergeMethod").value("squash"))
                .andExpect(jsonPath("$.writesRoadmap").value(true));

        // An orchestrator that skipped the materialize step: merged on GitHub stays merged, but the
        // approved roadmap must not be dropped by completing without it.
        String merged = "{\"merges\":[{\"rowId\":\"" + pr.getId()
                + "\",\"kind\":\"MERGED\",\"mergedAt\":\"2026-10-11T10:00:00Z\",\"mergeSha\":\"m1\"}]}";
        mockMvc.perform(post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(merged))
                .andExpect(status().isConflict());

        assertThat(prRepo.findById(pr.getId()).orElseThrow().getMergedAt())
                .isEqualTo(Instant.parse("2026-10-11T10:00:00Z"));
        GateStamp stillFinalizing = stampRepo.findById(approvalId).orElseThrow();
        assertThat(stillFinalizing.getStatus()).isEqualTo(GateStampStatus.finalizing);
        assertThat(stillFinalizing.getMaterializedAt()).isNull();
        NodeExecution gate = execRepo.findById(gateExec.getId()).orElseThrow();
        assertThat(gate.getDecision()).isNull();
        assertThat(gate.getStatus()).isEqualTo(NodeExecutionStatus.finalizing);
        assertThat(epicRepo.findBySoftwareProjectIdOrderByCreatedAtDesc(repoId)).isEmpty();
        assertThat(roadmapCounts()).containsExactly(0, 0, 0);
    }

    @Test
    void approve_thenPlanMaterializeComplete_linksIssues_withNoGitHubClient() throws Exception {
        RunPullRequest pr = pullRequest(21, "https://github.com/" + ownerRepo + "/pull/21");

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\",\"feedback\":\"ship it\","
                                + "\"editedCandidates\":{\"epics\":[{\"title\":\"Split follow-up\",\"stories\":[{\"title\":\"First slice\","
                                + "\"tasks\":[{\"title\":\"Do the thing\"}]}]}]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));
        UUID approvalId =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();

        mockMvc.perform(post(STEPS + "/{approval}/plan", runId, gateExec.getId(), approvalId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("proceed"))
                .andExpect(jsonPath("$.writesRoadmap").value(true));

        String merged = "{\"merges\":[{\"rowId\":\"" + pr.getId()
                + "\",\"kind\":\"MERGED\",\"mergedAt\":\"2026-10-11T10:00:00Z\",\"mergeSha\":\"m1\"}]}";
        String materializeBody = mockMvc.perform(
                        post(STEPS + "/{approval}/materialize", runId, gateExec.getId(), approvalId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(merged))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        List<Map<String, Object>> issues = JsonPath.read(materializeBody, "$.issues");
        assertThat(issues).hasSize(1);
        String taskId = (String) issues.get(0).get("taskId");
        assertThat(issues.get(0).get("gitRepoId")).isEqualTo(repoId.toString());
        assertThat(issues.get(0).get("ownerRepo")).isEqualTo(ownerRepo);
        assertThat(stampRepo.findById(approvalId).orElseThrow().getIssueRequests())
                .isNotNull();

        String completeBody = "{\"merges\":[{\"rowId\":\"" + pr.getId()
                + "\",\"kind\":\"MERGED\",\"mergedAt\":\"2026-10-11T10:00:00Z\",\"mergeSha\":\"m1\"}],"
                + "\"issues\":[{\"taskId\":\"" + taskId + "\",\"number\":1,\"url\":\"https://github.com/" + ownerRepo
                + "/issues/1\"}]}";
        String completed = mockMvc.perform(post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(completeBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("completed"))
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(completed)
                .contains("Pull requests merged on approval (squash): " + ownerRepo + "#21.")
                .doesNotContain("Already merged")
                .contains("Roadmap extension approved: created 1 Epics, 1 Stories, 1 Tasks")
                .contains("GitHub issues: filed 1 of 1.");
        assertThat(taskGithubIssueRepo.findAll())
                .filteredOn(i -> i.getTaskId().toString().equals(taskId))
                .singleElement()
                .satisfies(i -> {
                    assertThat(i.getIssueNumber()).isEqualTo(1);
                    assertThat(i.getGitRepoId()).isEqualTo(repoId);
                });
        verify(auditSink, times(1)).record(eq(AuditSink.PULL_REQUESTS_MERGED), eq("workflow_run"), eq(runId), any());

        String repeatComplete = mockMvc.perform(
                        post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(completeBody))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(repeatComplete).isEqualTo(completed);
        assertThat(taskGithubIssueRepo.findAll())
                .filteredOn(i -> i.getTaskId().toString().equals(taskId))
                .hasSize(1);
    }

    /**
     * Same shape as {@link #approve_thenPlanMaterializeComplete_linksIssues_withNoGitHubClient}, but
     * the click reaches the workflow as a Workflow Update (via {@link
     * com.choruskube.core.GateDecisionUpdateStandIn}) instead of a signal: the claim step is the
     * orchestrator's, not this service's, yet plan/materialize/complete behave identically from
     * here — including the assigned stamp id it inserted with.
     */
    @Test
    void approve_viaUpdateIntake_thenPlanMaterializeComplete_linksIssues() throws Exception {
        gateExec.setDecisionIntake("update");
        gateExec = execRepo.save(gateExec);
        UUID decisionId = UUID.randomUUID();
        com.choruskube.core.GateDecisionUpdateStandIn standIn = new com.choruskube.core.GateDecisionUpdateStandIn(
                mockMvc, new com.fasterxml.jackson.databind.ObjectMapper());
        standIn.acceptAndClaim(stub, runId, gateExec.getId(), decisionId);
        RunPullRequest pr = pullRequest(31, "https://github.com/" + ownerRepo + "/pull/31");

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\",\"feedback\":\"ship it\","
                                + "\"editedCandidates\":{\"epics\":[{\"title\":\"Update-intake follow-up\",\"stories\":[{\"title\":\"First slice\","
                                + "\"tasks\":[{\"title\":\"Do the thing\"}]}]}]}}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));

        UUID approvalId = decisionId;
        assertThat(stampRepo.findById(approvalId).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);
        verify(stub, never()).signal(anyString(), any());

        mockMvc.perform(post(STEPS + "/{approval}/plan", runId, gateExec.getId(), approvalId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("proceed"))
                .andExpect(jsonPath("$.writesRoadmap").value(true));

        String merged = "{\"merges\":[{\"rowId\":\"" + pr.getId()
                + "\",\"kind\":\"MERGED\",\"mergedAt\":\"2026-10-11T10:00:00Z\",\"mergeSha\":\"m1\"}]}";
        String materializeBody = mockMvc.perform(
                        post(STEPS + "/{approval}/materialize", runId, gateExec.getId(), approvalId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content(merged))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        List<Map<String, Object>> issues = JsonPath.read(materializeBody, "$.issues");
        assertThat(issues).hasSize(1);
        String taskId = (String) issues.get(0).get("taskId");

        String completeBody = "{\"merges\":[{\"rowId\":\"" + pr.getId()
                + "\",\"kind\":\"MERGED\",\"mergedAt\":\"2026-10-11T10:00:00Z\",\"mergeSha\":\"m1\"}],"
                + "\"issues\":[{\"taskId\":\"" + taskId + "\",\"number\":1,\"url\":\"https://github.com/" + ownerRepo
                + "/issues/1\"}]}";
        mockMvc.perform(post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(completeBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("completed"));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getDecision())
                .isEqualTo("approved");
    }

    @Test
    void approve_withAnInvalidRoadmapEdit_isRejected_andClaimsNothing() throws Exception {
        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\",\"feedback\":\"ship it\","
                                + "\"editedCandidates\":{\"epics\":[{\"title\":\"Async follow-up\","
                                + "\"stories\":[{\"title\":\"No tasks yet\",\"tasks\":[]}]}]}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors[0]").value(containsString("a new story needs at least one task")));

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId)).isEmpty();
        verifyNoInteractions(stub);
    }

    @Test
    void complete_anEdgeTheWritePathRejects_isSkippedAndNoted_andTheRestIsWrittenOnce() throws Exception {
        // GATE strictness leaves dependency checks to the write path, which rejects the repeat.
        String document = "{\"epics\":[{\"title\":\"Edge case\",\"stories\":[{\"title\":\"Slice\",\"tasks\":["
                + "{\"title\":\"Build it\",\"key\":\"t1\"},{\"title\":\"Ship it\",\"key\":\"t2\"}]}]}],"
                + "\"dependencies\":[{\"blocking\":\"t1\",\"blocked\":\"t2\"},{\"blocking\":\"t1\",\"blocked\":\"t2\"}]}";

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\",\"editedCandidates\":" + document + "}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));
        UUID approvalId =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();
        mockMvc.perform(post(STEPS + "/{approval}/plan", runId, gateExec.getId(), approvalId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("proceed"))
                .andExpect(jsonPath("$.writesRoadmap").value(true));

        String materializeBody = mockMvc.perform(
                        post(STEPS + "/{approval}/materialize", runId, gateExec.getId(), approvalId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"merges\":[]}"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        List<Map<String, Object>> issues = JsonPath.read(materializeBody, "$.issues");
        assertThat(issues).hasSize(2);
        assertThat(roadmapCounts()).containsExactly(1, 2, 1);

        String repeatMaterialize = mockMvc.perform(
                        post(STEPS + "/{approval}/materialize", runId, gateExec.getId(), approvalId)
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"merges\":[]}"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        assertThat(repeatMaterialize).isEqualTo(materializeBody);
        assertThat(roadmapCounts()).containsExactly(1, 2, 1);

        StringBuilder filed = new StringBuilder();
        for (int i = 0; i < issues.size(); i++) {
            filed.append(i == 0 ? "" : ",")
                    .append("{\"taskId\":\"")
                    .append(issues.get(i).get("taskId"))
                    .append("\",\"number\":")
                    .append(7 + i)
                    .append(",\"url\":\"https://github.com/")
                    .append(ownerRepo)
                    .append("/issues/")
                    .append(7 + i)
                    .append("\"}");
        }
        String completeBody = "{\"merges\":[],\"issues\":[" + filed + "]}";
        String first = mockMvc.perform(post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(completeBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("completed"))
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(first)
                .contains("created 1 Epics, 1 Stories, 2 Tasks and 1 dependency edges (1 skipped)")
                .contains("Skipped: Failed to materialize dependency edge 't1' -> 't2'")
                .contains("This dependency edge already exists")
                .contains("GitHub issues: filed 2 of 2.");
        assertThat(roadmapCounts()).containsExactly(1, 2, 1);
        GateStamp consumed = stampRepo.findById(approvalId).orElseThrow();
        assertThat(consumed.getStatus()).isEqualTo(GateStampStatus.consumed);
        assertThat(consumed.getMaterializationNote()).contains("This dependency edge already exists");

        String second = mockMvc.perform(post(STEPS + "/{approval}/complete", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(completeBody))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(second).isEqualTo(first);
        assertThat(roadmapCounts()).containsExactly(1, 2, 1);
    }

    @Test
    void refusedPlan_returnsGateToWaiting_withReasonOnTheApproval() throws Exception {
        pullRequest(null, "https://github.com/" + ownerRepo + "/tree/some-branch");

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));
        UUID approvalId =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();

        String reason = JsonPath.read(
                mockMvc.perform(post(STEPS + "/{approval}/plan", runId, gateExec.getId(), approvalId))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.outcome").value("refused"))
                        .andReturn()
                        .getResponse()
                        .getContentAsString(),
                "$.reason");
        assertThat(reason).contains("cannot determine its repository or number");

        mockMvc.perform(post(STEPS + "/{approval}/refuse", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":" + new ObjectMapper().writeValueAsString(reason) + ",\"merges\":null}"))
                .andExpect(status().isNoContent());

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.awaiting_human);
        GateStamp voided = stampRepo.findById(approvalId).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo(reason);
        assertThat(voided.getParkedNodeExecutionId()).isEqualTo(gateExec.getId());

        // A repeated refuse changes nothing, and the gate takes a fresh approval.
        mockMvc.perform(post(STEPS + "/{approval}/refuse", runId, gateExec.getId(), approvalId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reason\":\"again\"}"))
                .andExpect(status().isNoContent());
        assertThat(stampRepo.findById(approvalId).orElseThrow().getVoidReason()).isEqualTo(reason);
        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));
    }

    @Test
    void heldApproval_claimedOnGateOpen() throws Exception {
        GateStamp held = pendingStampAt(heldAtTheFirstGate());
        NodeExecution reopened = asyncGate(NodeExecutionStatus.awaiting_human, 2);

        mockMvc.perform(post(STEPS + "/held", runId, reopened.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.approvalId").value(held.getId().toString()));

        assertThat(execRepo.findById(reopened.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.finalizing);
        assertThat(stampRepo.findById(held.getId()).orElseThrow().getStatus()).isEqualTo(GateStampStatus.finalizing);

        // A retry of the same step finds its own claim rather than losing the approval.
        mockMvc.perform(post(STEPS + "/held", runId, reopened.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.approvalId").value(held.getId().toString()));
    }

    @Test
    void approve_whileAnApprovalIsHeld_replacesIt() throws Exception {
        GateStamp held = pendingStampAt(heldAtTheFirstGate());
        NodeExecution reopened = asyncGate(NodeExecutionStatus.awaiting_human, 2);

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, reopened.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));

        GateStamp replaced = stampRepo.findById(held.getId()).orElseThrow();
        assertThat(replaced.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(replaced.getVoidReason()).isEqualTo(GateRecheckService.REVIEWER_DECIDED);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId))
                .filteredOn(s -> s.getStatus() == GateStampStatus.finalizing)
                .singleElement()
                .extracting(GateStamp::getStampedNodeExecutionId)
                .isEqualTo(reopened.getId());

        // The workflow's own lookup now defers to the reviewer's approval, which arrives by signal.
        mockMvc.perform(post(STEPS + "/held", runId, reopened.getId()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.approvalId").doesNotExist());
    }

    @Test
    void approve_afterTheGateFailedAndWasRetried_voidsTheFailedGatesApproval() throws Exception {
        approve(gateExec);
        GateStamp first =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0);
        assertThat(first.getStatus()).isEqualTo(GateStampStatus.finalizing);

        internalRunService.updateNodeExecutionStatus(
                runId,
                gateExec.getId(),
                new InternalUpdateNodeExecutionRequest("failed", null, null, null, null, "step failed", null));

        GateStamp released = stampRepo.findById(first.getId()).orElseThrow();
        assertThat(released.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(released.getVoidReason()).isEqualTo("The gate failed while finalizing the approval.");

        NodeExecution retried = asyncGate(NodeExecutionStatus.awaiting_human, 2);
        approve(retried);

        assertThat(execRepo.findById(retried.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.finalizing);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId))
                .filteredOn(s -> s.getStatus() == GateStampStatus.finalizing)
                .singleElement()
                .extracting(GateStamp::getStampedNodeExecutionId)
                .isEqualTo(retried.getId());
    }

    @Test
    void approve_whileAnEarlierExecutionsApprovalIsStillFinalizing_voidsItAndProceeds() throws Exception {
        GateStamp stale = stampRepo.save(stampAt(gateExec, GateStampStatus.finalizing));
        gateExec.setStatus(NodeExecutionStatus.failed);
        execRepo.save(gateExec);
        NodeExecution retried = asyncGate(NodeExecutionStatus.awaiting_human, 2);

        approve(retried);

        GateStamp voided = stampRepo.findById(stale.getId()).orElseThrow();
        assertThat(voided.getStatus()).isEqualTo(GateStampStatus.voided);
        assertThat(voided.getVoidReason()).isEqualTo("The gate failed while finalizing the approval.");
        assertThat(voided.getParkedNodeExecutionId()).isEqualTo(gateExec.getId());
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId))
                .filteredOn(s -> s.getStatus() == GateStampStatus.finalizing)
                .singleElement()
                .extracting(GateStamp::getStampedNodeExecutionId)
                .isEqualTo(retried.getId());
    }

    @Test
    void anApprovalOfAnotherRun_isNotFound() throws Exception {
        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\"}"))
                .andExpect(status().isOk());
        UUID approvalId =
                stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId).get(0).getId();

        WorkflowRun other = new WorkflowRun();
        other.setGraphTemplateId(runRepo.findById(runId).orElseThrow().getGraphTemplateId());
        other.setStatus(WorkflowRunStatus.running);
        UUID otherRunId = cleaner.trackWorkflowRun(runRepo.save(other).getId());
        NodeExecution otherGate = new NodeExecution();
        otherGate.setWorkflowRunId(otherRunId);
        otherGate.setTemplateNodeId(finalApproval.getId());
        otherGate.setGraphVersion(1);
        otherGate.setStatus(NodeExecutionStatus.finalizing);
        otherGate.setFinalizeMode("async");
        otherGate = execRepo.save(otherGate);

        mockMvc.perform(post(STEPS + "/{approval}/plan", otherRunId, otherGate.getId(), approvalId))
                .andExpect(status().isNotFound());
        mockMvc.perform(post(STEPS + "/{approval}/plan", otherRunId, gateExec.getId(), approvalId))
                .andExpect(status().isNotFound());
    }

    @Test
    void rereviewDecision_signalsAFinalDecision_andMergesNothing() throws Exception {
        RunPullRequest pr = pullRequest(12, "https://github.com/" + ownerRepo + "/pull/12");

        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gateExec.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"rereview\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("signaled"))
                .andExpect(jsonPath("$.staleRepos").doesNotExist());

        assertThat(execRepo.findById(gateExec.getId()).orElseThrow().getStatus())
                .isEqualTo(NodeExecutionStatus.running);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId)).isEmpty();
        assertThat(payload()).contains("rereview").contains("approvalId=null");
        assertThat(prRepo.findById(pr.getId()).orElseThrow().getMergedAt()).isNull();
    }

    private void completedTestRun(Instant completedAt, String baseSha, int iteration) {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(testNode.getId());
        exec.setGraphVersion(1);
        exec.setIteration(iteration);
        exec.setStatus(NodeExecutionStatus.completed);
        exec.setStartedAt(completedAt.minusSeconds(30));
        exec.setCompletedAt(completedAt);
        exec.setArtifactRefs("{}");
        exec = execRepo.save(exec);
        NodeExecutionRepoBase base = new NodeExecutionRepoBase();
        base.setNodeExecutionId(exec.getId());
        base.setGitRepoId(repoId);
        base.setOutcome("clean");
        base.setBaseSha(baseSha);
        baseRepo.save(base);
    }

    private NodeExecution asyncGate(NodeExecutionStatus status, int iteration) {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(finalApproval.getId());
        exec.setGraphVersion(1);
        exec.setIteration(iteration);
        exec.setStatus(status);
        exec.setFinalizeMode("async");
        exec.setArtifactRefs("{}");
        return execRepo.save(exec);
    }

    /** The first gate, completed down its re-check route as a held approval leaves it. */
    private NodeExecution heldAtTheFirstGate() {
        gateExec.setStatus(NodeExecutionStatus.completed);
        gateExec.setDecision("rereview");
        gateExec.setCompletedAt(Instant.now().minusSeconds(60));
        return execRepo.save(gateExec);
    }

    private void approve(NodeExecution gate) throws Exception {
        mockMvc.perform(post("/api/v1/runs/{id}/nodes/{exec}/signal", runId, gate.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"decision\":\"approved\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));
    }

    private GateStamp pendingStampAt(NodeExecution stampedAt) {
        return stampRepo.save(stampAt(stampedAt, GateStampStatus.pending));
    }

    private GateStamp stampAt(NodeExecution stampedAt, GateStampStatus status) {
        GateStamp stamp = new GateStamp();
        stamp.setWorkflowRunId(runId);
        stamp.setGateTemplateNodeId(finalApproval.getId());
        stamp.setGateLabel("final_approval");
        stamp.setStampedNodeExecutionId(stampedAt.getId());
        stamp.setStampMode(StampMode.always);
        stamp.setRecheckRounds(1);
        stamp.setStatus(status);
        return stamp;
    }

    /** Epics, Tasks and dependency edges written under this test's project. */
    private List<Integer> roadmapCounts() {
        String tasks = "SELECT t.id FROM task t JOIN story s ON t.story_id = s.id JOIN epic e ON s.epic_id = e.id"
                + " WHERE e.software_project_id = ?";
        return List.of(
                jdbc.queryForObject("SELECT count(*) FROM epic WHERE software_project_id = ?", Integer.class, repoId),
                jdbc.queryForObject("SELECT count(*) FROM (" + tasks + ") x", Integer.class, repoId),
                jdbc.queryForObject(
                        "SELECT count(*) FROM work_item_dependency WHERE blocking_item_id IN (" + tasks + ")",
                        Integer.class,
                        repoId));
    }

    private RunPullRequest pullRequest(Integer number, String url) {
        RunPullRequest pr = new RunPullRequest();
        pr.setWorkflowRunId(runId);
        pr.setGitRepoId(repoId);
        pr.setPrUrl(url);
        pr.setPrNumber(number);
        pr.setRepoName(ownerRepo);
        return prRepo.save(pr);
    }

    private String payload() {
        ArgumentCaptor<Object> payload = ArgumentCaptor.forClass(Object.class);
        verify(stub, atLeastOnce()).signal(eq("human-decision-" + gateExec.getId()), payload.capture());
        return payload.getValue().toString();
    }
}
