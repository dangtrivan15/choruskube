package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.InternalAuthFilter;
import com.choruskube.core.model.GateStamp;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.GateStampStatus;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GateStampRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.WorkflowStub;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * The orchestrator's claim of a gate decision, against a real database with internal auth
 * enforced: only the orchestrator's credential is accepted, the claim makes the click's writes
 * without signalling the workflow, and a repeat of a claim id answers with the first claim.
 */
@Transactional
@TestPropertySource(
        properties = {
            // SHA-256 hash of "test-orchestrator-secret"
            "internal.auth.orchestrator-secret-hash=d6c5f99f36089f6757e4a7946de9dd0ef1d69983ab5920d40ce5ee1d5066159d",
            "worker.registration.token=test-fleet"
        })
class InternalGateDecisionClaimIntegrationTest extends SharedContextTest {

    private static final String ROUTE = "/internal/runs/{runId}/node-executions/{nodeExecId}/claim-decision";
    private static final String ORCHESTRATOR_SECRET = "test-orchestrator-secret";
    private static final String JOB_SECRET = "claim-decision-test-job-secret";
    private static final String WORKER_CREDENTIAL = "test-fleet";
    private static final String CANDIDATES = "{\"epics\":[{\"title\":\"Claimed follow-up\",\"stories\":"
            + "[{\"title\":\"First slice\",\"tasks\":[{\"title\":\"Do the thing\"}]}]}]}";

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
    private GateStampRepository stampRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private JdbcTemplate jdbc;

    private WorkflowStub stub;
    private UUID runId;
    private NodeExecution gate;

    @BeforeEach
    void setUp() {
        stub = mock(WorkflowStub.class);
        when(workflowClient.newUntypedWorkflowStub(anyString())).thenReturn(stub);

        String url = "https://github.com/claim-it/repo-" + UUID.randomUUID();
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        repo.setSecrets("[]");
        UUID repoId = gitRepoRepo.save(repo).getId();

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
        run.setExternalRunId("claim-it-" + UUID.randomUUID());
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
        gate = execRepo.save(exec);
    }

    // ── who may claim ───────────────────────────────────────────────────────

    @Test
    void orchestratorSecret_claimsTheDecision_withoutSignallingTheWorkflow() throws Exception {
        claim(ORCHESTRATOR_SECRET, body("claim-1", "rereview", "Needs another pass"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.claimId").value("claim-1"))
                .andExpect(jsonPath("$.outcome").value("decided"))
                .andExpect(jsonPath("$.decision").value("rereview"))
                .andExpect(
                        jsonPath("$.result").value("The build is green.\n\n## Reviewer Feedback\n\nNeeds another pass"))
                .andExpect(jsonPath("$.approvalId").doesNotExist());

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(claimRows()).isEqualTo(1);
        verifyNoInteractions(stub);
    }

    @Test
    void agentJobSecret_ofTheGatesOwnExecution_isForbidden_gateUnchanged() throws Exception {
        gate.setJobSecretHash(InternalAuthFilter.sha256Hex(JOB_SECRET));
        execRepo.save(gate);

        claim(JOB_SECRET, body("claim-1", "rereview", "Needs another pass"))
                .andExpect(status().isForbidden())
                .andExpect(content().string("Only the orchestrator may call this route"));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(claimRows()).isZero();
    }

    @Test
    void workerCredential_onALiveExecutionOfItsRun_isForbidden_gateUnchanged() throws Exception {
        // The filter admits a Worker only for a pending or running execution of its run.
        gate.setStatus(NodeExecutionStatus.running);
        execRepo.save(gate);

        claim(WORKER_CREDENTIAL, body("claim-1", "rereview", "Needs another pass"))
                .andExpect(status().isForbidden())
                .andExpect(content().string("Only the orchestrator may call this route"));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(claimRows()).isZero();
    }

    @Test
    void forbiddenCaller_isRefusedBeforeItsBodyIsChecked() throws Exception {
        gate.setJobSecretHash(InternalAuthFilter.sha256Hex(JOB_SECRET));
        execRepo.save(gate);

        claim(JOB_SECRET, body(" ", " ", null)).andExpect(status().isForbidden());
    }

    @Test
    void orchestratorSecret_invalidBody_isBadRequest() throws Exception {
        claim(ORCHESTRATOR_SECRET, body(" ", "rereview", "x"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errors[0]").value(org.hamcrest.Matchers.startsWith("claimId")));

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
    }

    // ── the click's own checks ──────────────────────────────────────────────

    @Test
    void decisionTheGateCannotRoute_isBadRequest_gateUnchanged() throws Exception {
        // Final Approval routes only "approved" and "rereview".
        claim(ORCHESTRATOR_SECRET, body("claim-1", "rejected", "Needs another pass"))
                .andExpect(status().isBadRequest());

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(claimRows()).isZero();
    }

    @Test
    void listedDeletions_onAGateThatSeedsNoTaskSet_isBadRequest_gateUnchanged() throws Exception {
        Map<String, Object> body = body("claim-1", "approved", null);
        body.put("approvedCandidates", objectMapper.readTree(CANDIDATES));
        body.put("listedDeletions", List.of(UUID.randomUUID()));

        claim(ORCHESTRATOR_SECRET, body).andExpect(status().isBadRequest());

        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.awaiting_human);
        assertThat(stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId)).isEmpty();
    }

    // ── idempotency ─────────────────────────────────────────────────────────

    @Test
    void sameClaimIdTwice_decidesOnce_andAnswersTheRepeatWithTheFirstClaim() throws Exception {
        String first = claim(ORCHESTRATOR_SECRET, body("claim-1", "rereview", "Needs another pass"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        // A different decision under the same id still answers with the first: the id names the claim.
        String repeat = claim(ORCHESTRATOR_SECRET, body("claim-1", "rereview", "Something else"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        assertThat(objectMapper.readTree(repeat)).isEqualTo(objectMapper.readTree(first));
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.running);
        assertThat(claimRows()).isEqualTo(1);
        verifyNoInteractions(stub);
    }

    @Test
    void anotherClaimId_afterTheGateWasClaimed_conflicts() throws Exception {
        claim(ORCHESTRATOR_SECRET, body("claim-1", "rereview", "Needs another pass"))
                .andExpect(status().isOk());

        claim(ORCHESTRATOR_SECRET, body("claim-2", "rereview", "Needs another pass"))
                .andExpect(status().isConflict())
                .andExpect(content().string(org.hamcrest.Matchers.containsString("not awaiting a human decision")));

        assertThat(claimRows()).isEqualTo(1);
    }

    @Test
    void approvalClaimedTwice_recordsOneApproval_andAnswersTheRepeatWithIt() throws Exception {
        Map<String, Object> body = body("claim-1", "approved", "ship it");
        body.put("approvedCandidates", objectMapper.readTree(CANDIDATES));

        String first = claim(ORCHESTRATOR_SECRET, body)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.outcome").value("finalizing"))
                .andExpect(jsonPath("$.decision").value("approved"))
                .andExpect(jsonPath("$.result").value("ship it"))
                .andReturn()
                .getResponse()
                .getContentAsString();
        String repeat = claim(ORCHESTRATOR_SECRET, body)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        List<GateStamp> stamps = stampRepo.findByWorkflowRunIdOrderByCreatedAtAsc(runId);
        assertThat(stamps).singleElement().extracting(GateStamp::getStatus).isEqualTo(GateStampStatus.finalizing);
        assertThat(objectMapper.readTree(first).get("approvalId").asText())
                .isEqualTo(stamps.get(0).getId().toString());
        assertThat(objectMapper.readTree(repeat)).isEqualTo(objectMapper.readTree(first));
        assertThat(gateStatus()).isEqualTo(NodeExecutionStatus.finalizing);
        verifyNoInteractions(stub);
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    private ResultActions claim(String credential, Map<String, Object> body) throws Exception {
        return mockMvc.perform(post(ROUTE, runId, gate.getId())
                .header("Authorization", "Bearer " + credential)
                .contentType(MediaType.APPLICATION_JSON)
                .content(objectMapper.writeValueAsString(body)));
    }

    private static Map<String, Object> body(String claimId, String decision, String feedback) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("claimId", claimId);
        body.put("decision", decision);
        if (feedback != null) {
            body.put("feedback", feedback);
        }
        return body;
    }

    private NodeExecutionStatus gateStatus() {
        // Read past the persistence context: the claim moves the gate with a bulk update.
        return NodeExecutionStatus.valueOf(jdbc.queryForObject(
                "SELECT status::text FROM node_execution WHERE id = ?", String.class, gate.getId()));
    }

    private int claimRows() {
        Integer rows = jdbc.queryForObject(
                "SELECT count(*) FROM gate_decision_claim WHERE node_execution_id = ?", Integer.class, gate.getId());
        return rows == null ? 0 : rows;
    }
}
