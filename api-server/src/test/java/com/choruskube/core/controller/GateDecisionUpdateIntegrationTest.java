package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.InProcessGateDecisionUpdates;
import com.choruskube.core.InProcessGateDecisionUpdates.Admission;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.InternalAuthFilter;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.service.RunService;
import com.choruskube.core.service.RunStorageScope;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowStub;
import java.time.Duration;
import java.util.LinkedHashMap;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Gate decisions on a gate whose workflow takes them as Workflow Updates, against a real database
 * and {@link InProcessGateDecisionUpdates} in place of the workflow: the gate-open write marks the
 * gate, a click on a marked gate is decided by update and answered 200, 409, 503 or 400, and a gate
 * without the mark keeps the claim-then-signal path.
 */
@Transactional
@TestPropertySource(
        properties = {
            // SHA-256 hash of "test-orchestrator-secret"
            "internal.auth.orchestrator-secret-hash=d6c5f99f36089f6757e4a7946de9dd0ef1d69983ab5920d40ce5ee1d5066159d",
            "worker.registration.token=test-fleet"
        })
class GateDecisionUpdateIntegrationTest extends SharedContextTest {

    private static final String SIGNAL = "/api/v1/runs/{runId}/nodes/{nodeExecId}/signal";
    private static final String STATUS = "/internal/runs/{runId}/node-executions/{nodeExecId}/status";
    private static final String ORCHESTRATOR_SECRET = "test-orchestrator-secret";
    private static final String JOB_SECRET = "update-intake-test-job-secret";
    private static final String MARKER = "{\"kind\":\"workflow_update\"}";
    private static final String NOT_ACCEPTED =
            "The run's workflow did not take the decision in time, so nothing was recorded. Decide again.";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private RunService runService;

    @Autowired
    private RunStorageScope runStorageScope;

    @Autowired
    private JdbcTemplate jdbc;

    private WorkflowStub stub;
    private InProcessGateDecisionUpdates workflow;
    private Object defaultAcceptWait;
    private Object defaultAcceptGrace;
    private UUID repoId;
    private UUID runId;
    private NodeExecution gate;

    @BeforeEach
    void setUp() {
        defaultAcceptWait = ReflectionTestUtils.getField(runService, "updateAcceptWait");
        defaultAcceptGrace = ReflectionTestUtils.getField(runService, "updateAcceptGrace");
        stub = mock(WorkflowStub.class);
        when(workflowClient.newUntypedWorkflowStub(anyString())).thenReturn(stub);

        String url = "https://github.com/update-it/repo-" + UUID.randomUUID();
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        repo.setSecrets("[]");
        repoId = gitRepoRepo.save(repo).getId();

        GraphTemplate featureDev = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.FEATURE_DEVELOPMENT)
                .orElseThrow();
        TemplateNode finalApproval = templateNodeRepo.findByGraphTemplateId(featureDev.getId()).stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(featureDev.getId());
        run.setStatus(WorkflowRunStatus.running);
        run.setExternalRunId("update-it-" + UUID.randomUUID());
        run.setInputs("{\"software_project_id\":\"" + repoId + "\"}");
        runId = runRepo.save(run).getId();

        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(finalApproval.getId());
        exec.setGraphVersion(1);
        exec.setStatus(NodeExecutionStatus.awaiting_human);
        exec.setFinalizeMode("async");
        exec.setArtifactRefs("{}");
        exec.setResult("The build is green.");
        exec.setDecisionIntake(MARKER);
        gate = execRepo.saveAndFlush(exec);

        workflow = InProcessGateDecisionUpdates.install(stub, runId, runService::claimGateDecision, objectMapper);
    }

    @AfterEach
    void restoreUpdateTiming() {
        ReflectionTestUtils.setField(runService, "updateAcceptWait", defaultAcceptWait);
        ReflectionTestUtils.setField(runService, "updateAcceptGrace", defaultAcceptGrace);
    }

    // ── gate open ───────────────────────────────────────────────────────────

    @Test
    void gateOpenedByTheOrchestrator_withAnIntakeRequest_isMarkedAndConfirmed() throws Exception {
        NodeExecution opening = openingGate();

        openGate(opening, ORCHESTRATOR_SECRET, true)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("awaiting_human"))
                .andExpect(jsonPath("$.decisionIntakeConfirmed").value(true));

        assertThat(intakeOf(opening.getId())).contains("workflow_update");
    }

    @Test
    void gateOpenedByTheOrchestrator_withoutAnIntakeRequest_staysUnmarked() throws Exception {
        NodeExecution opening = openingGate();

        openGate(opening, ORCHESTRATOR_SECRET, false)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.decisionIntakeConfirmed").doesNotExist());

        assertThat(intakeOf(opening.getId())).isNull();
    }

    @Test
    void intakeRequestedWithTheGatesJobSecret_isNotConfirmed_andTheGateStaysUnmarked() throws Exception {
        NodeExecution opening = openingGate();

        openGate(opening, JOB_SECRET, true)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("awaiting_human"))
                .andExpect(jsonPath("$.decisionIntakeConfirmed").value(false));

        assertThat(intakeOf(opening.getId())).isNull();
    }

    // ── a marked gate: 200 ──────────────────────────────────────────────────

    @Test
    void decision_onAMarkedGate_isDecidedByUpdate_andNeverSignalled() throws Exception {
        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("signaled"));

        assertThat(workflow.sentUpdateIds()).containsExactly(gate.getId() + "/click-1");
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
        verify(stub, never()).signal(anyString(), any());
    }

    @Test
    void approval_onAMarkedGate_isAnsweredFinalizing() throws Exception {
        decide("approved", null, "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.finalizing);
        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
        verify(stub, never()).signal(anyString(), any());
    }

    @Test
    void resentClick_isAnsweredWithTheFirstOutcome_andDecidesOnce() throws Exception {
        decide("approved", null, "click-1").andExpect(status().isOk());

        decide("approved", null, "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"));

        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
    }

    @Test
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    void resentClick_racingItsFirstClaim_isAnsweredWithItsOutcome_notAConflict() throws Exception {
        // Two requests on two threads must see each other's commits, so nothing here runs in the
        // test's transaction and the rows are deleted at the end.
        CountDownLatch release = new CountDownLatch(1);
        workflow = InProcessGateDecisionUpdates.install(
                stub,
                runId,
                (run, gateId, request) -> {
                    awaitQuietly(release);
                    return runService.claimGateDecision(run, gateId, request);
                },
                objectMapper);
        ExecutorService clicks = Executors.newFixedThreadPool(2);
        try {
            Future<MvcResult> first = clicks.submit(
                    () -> decide("rereview", "Needs another pass", "click-1").andReturn());
            awaitSent(1);
            // The resend passes its check for a recorded claim while the first one's is still held,
            // then sees the gate that claim moves.
            Future<MvcResult> resend = clicks.submit(
                    () -> decide("rereview", "Needs another pass", "click-1").andReturn());
            awaitSent(2);
            release.countDown();

            for (MvcResult result : List.of(first.get(30, TimeUnit.SECONDS), resend.get(30, TimeUnit.SECONDS))) {
                assertThat(result.getResponse().getStatus()).isEqualTo(200);
                assertThat(result.getResponse().getContentAsString()).isEqualTo("{\"outcome\":\"signaled\"}");
            }
            assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
        } finally {
            release.countDown();
            clicks.shutdownNow();
            jdbc.update("DELETE FROM gate_decision_claim WHERE node_execution_id = ?", gate.getId());
            jdbc.update("DELETE FROM node_execution WHERE workflow_run_id = ?", runId);
            jdbc.update("DELETE FROM workflow_run WHERE id = ?", runId);
            // git_repo is a JOINED subtype: an orphaned software_project row breaks every project listing.
            jdbc.update("DELETE FROM software_project WHERE id = ?", repoId);
        }
    }

    @Test
    void decisionWhoseClaimIsStillRunning_isAnsweredOnceAdmitted() throws Exception {
        workflow.admission(Admission.PENDING);

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("signaled"));
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);

        // The admitted update is durable: the workflow makes its claim afterwards.
        workflow.finishPendingClaims();
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
    }

    // ── a marked gate: 409 ──────────────────────────────────────────────────

    @Test
    void anotherClick_afterTheGateWasDecided_conflictsWithTodaysText() throws Exception {
        decide("rereview", "Needs another pass", "click-1").andExpect(status().isOk());

        decide("rereview", "Needs another pass", "click-2")
                .andExpect(status().isConflict())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("not awaiting a human decision")));

        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
    }

    @Test
    void anotherApproval_afterTheGateWasDecided_conflicts() throws Exception {
        decide("approved", null, "click-1").andExpect(status().isOk());

        decide("approved", null, "click-2").andExpect(status().isConflict());

        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
    }

    @Test
    void claimRefusedAfterAdmission_isAConflict_andTheGateStaysOpen() throws Exception {
        InProcessGateDecisionUpdates.install(
                stub,
                runId,
                (run, gateId, request) -> {
                    throw new BadRequestException("refused");
                },
                objectMapper);

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isConflict())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("the gate is still open")));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(claimIds()).isEmpty();
    }

    @Test
    void claimThatFailsForGoodAfterAdmission_isAConflictNamingTheFailedStep() throws Exception {
        InProcessGateDecisionUpdates.install(
                stub,
                runId,
                (run, gateId, request) -> {
                    throw new IllegalStateException("database unreachable");
                },
                objectMapper);

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isConflict())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("Retry the step")));

        assertThat(claimIds()).isEmpty();
    }

    // ── a marked gate: 503 ──────────────────────────────────────────────────

    @Test
    void decisionTheWorkflowNeverTakes_isUnavailable_andRecordsNothing() throws Exception {
        shortenAcceptWait();
        workflow.admission(Admission.NOT_ACCEPTED);

        decide("approved", null, "click-1")
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().string(NOT_ACCEPTED));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(claimIds()).isEmpty();
    }

    @Test
    void decisionTheWorkflowKeepsRefusing_isResentUnderOneId_thenUnavailable() throws Exception {
        // As while the gate is still opening: the workflow refuses until it has read the mark back.
        shortenAcceptWait();
        workflow.admission(Admission.REFUSE);

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isServiceUnavailable())
                .andExpect(content().string(NOT_ACCEPTED));

        assertThat(workflow.sentUpdateIds()).hasSizeGreaterThan(1).containsOnly(gate.getId() + "/click-1");
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(claimIds()).isEmpty();
    }

    @Test
    void decisionRefusedUntilTheGateOpens_isTakenOnAResend() throws Exception {
        workflow.admission(Admission.REFUSE);
        Thread opener = new Thread(() -> {
            try {
                Thread.sleep(600);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            workflow.admission(Admission.ADMIT);
        });
        opener.start();

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("signaled"));
        opener.join();

        assertThat(workflow.sentUpdateIds()).hasSizeGreaterThan(1).containsOnly(gate.getId() + "/click-1");
        assertThat(claimIds()).containsExactly(gate.getId() + "/click-1");
    }

    // ── a marked gate: 400 ──────────────────────────────────────────────────

    @Test
    void decisionOverTheUpdateSizeLimit_isBadRequest_andNeverSent() throws Exception {
        String bigKey = runStorageScope.treeOf(runId) + "x".repeat(300 * 1024);
        String refs = objectMapper.writeValueAsString(Map.of("big.txt", bigKey));

        Map<String, Object> body = body("rereview", "Needs another pass", "click-1");
        body.put("attachmentRefs", refs);
        mockMvc.perform(post(SIGNAL, runId, gate.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(body)))
                .andExpect(status().isBadRequest())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("too large")));

        assertThat(workflow.sentUpdateIds()).isEmpty();
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
    }

    // ── an unmarked gate ────────────────────────────────────────────────────

    @Test
    void decision_onAnUnmarkedGate_isClaimedThenSignalled() throws Exception {
        gate.setDecisionIntake(null);
        execRepo.saveAndFlush(gate);

        decide("rereview", "Needs another pass", "click-1")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("signaled"));

        verify(stub).signal(eq("human-decision-" + gate.getId()), any());
        verify(stub, never()).startUpdate(any(UpdateOptions.class), any());
        assertThat(workflow.sentUpdateIds()).isEmpty();
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    private void awaitSent(int count) throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (workflow.sentUpdateIds().size() < count) {
            if (System.nanoTime() > deadline) {
                throw new AssertionError("only " + workflow.sentUpdateIds().size() + " updates were sent");
            }
            Thread.sleep(20);
        }
    }

    private static void awaitQuietly(CountDownLatch latch) {
        try {
            latch.await(30, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void shortenAcceptWait() {
        ReflectionTestUtils.setField(runService, "updateAcceptWait", Duration.ofMillis(600));
        ReflectionTestUtils.setField(runService, "updateAcceptGrace", Duration.ofMillis(200));
    }

    private NodeExecution openingGate() {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(runId);
        exec.setTemplateNodeId(gate.getTemplateNodeId());
        exec.setGraphVersion(1);
        exec.setIteration(2);
        exec.setStatus(NodeExecutionStatus.pending);
        exec.setJobSecretHash(InternalAuthFilter.sha256Hex(JOB_SECRET));
        return execRepo.saveAndFlush(exec);
    }

    private ResultActions openGate(NodeExecution exec, String bearer, boolean requestsIntake) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("status", "awaiting_human");
        body.put("finalizeMode", "async");
        if (requestsIntake) {
            body.put("requestsUpdateIntake", true);
        }
        return mockMvc.perform(put(STATUS, runId, exec.getId())
                .header("Authorization", "Bearer " + bearer)
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    }

    private ResultActions decide(String decision, String feedback, String clickKey) throws Exception {
        return mockMvc.perform(post(SIGNAL, runId, gate.getId())
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body(decision, feedback, clickKey))));
    }

    private static Map<String, Object> body(String decision, String feedback, String clickKey) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("decision", decision);
        if (feedback != null) {
            body.put("feedback", feedback);
        }
        body.put("clickKey", clickKey);
        return body;
    }

    private NodeExecutionStatus gateStatus() {
        execRepo.flush();
        return NodeExecutionStatus.valueOf(jdbc.queryForObject(
                "SELECT status::text FROM node_execution WHERE id = ?", String.class, gate.getId()));
    }

    private String intakeOf(UUID execId) {
        execRepo.flush();
        return jdbc.queryForObject(
                "SELECT decision_intake::text FROM node_execution WHERE id = ?", String.class, execId);
    }

    private List<String> claimIds() {
        return jdbc.queryForList(
                "SELECT claim_id FROM gate_decision_claim WHERE node_execution_id = ? ORDER BY created_at",
                String.class,
                gate.getId());
    }
}
