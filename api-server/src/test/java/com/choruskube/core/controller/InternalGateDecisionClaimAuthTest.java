package com.choruskube.core.controller;

import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.springframework.transaction.annotation.Transactional;

/**
 * {@code POST /internal/runs/{runId}/node-executions/{nodeExecId}/gate-decision/claim} with
 * internal auth enforced: only the orchestrator's shared secret may call it. Reuses {@link
 * InternalRunControllerRepoBasesAuthTest}'s exact property set so no new Spring context is created.
 */
@Transactional
@TestPropertySource(
        properties = {
            "internal.auth.orchestrator-secret-hash=d6c5f99f36089f6757e4a7946de9dd0ef1d69983ab5920d40ce5ee1d5066159d",
            "worker.registration.token=test-fleet"
        })
class InternalGateDecisionClaimAuthTest extends SharedContextTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    private WorkflowRun run;
    private NodeExecution gate;

    @BeforeEach
    void setUp() {
        GraphTemplate template = new GraphTemplate();
        template.setName("Gate Decision Claim Auth Test Template");
        template.setGraphId("gate-decision-claim-auth-test-" + UUID.randomUUID());
        template.setVersion(1);
        template = graphTemplateRepo.save(template);

        NodeDefinition nodeDef = new NodeDefinition();
        nodeDef.setName("gate-decision-claim-auth-test-node-" + UUID.randomUUID());
        nodeDef.setExecutorType(ExecutorType.human);
        nodeDef.setSkills("[]");
        nodeDef.setInputSpec("{}");
        nodeDef.setOutputSpec("{}");
        nodeDef.setSecrets("[]");
        nodeDef = nodeDefRepo.save(nodeDef);

        TemplateNode templateNode = new TemplateNode();
        templateNode.setGraphTemplateId(template.getId());
        templateNode.setNodeDefinitionId(nodeDef.getId());
        templateNode.setLabel("approval");
        templateNode.setConfigOverrides("{}");
        templateNode.setEntrypoint(true);
        templateNode = templateNodeRepo.save(templateNode);

        run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run = runRepo.save(run);

        gate = new NodeExecution();
        gate.setWorkflowRunId(run.getId());
        gate.setTemplateNodeId(templateNode.getId());
        gate.setGraphVersion(1);
        gate.setStatus(NodeExecutionStatus.awaiting_human);
        gate.setFinalizeMode("async");
        gate.setDecisionIntake("update");
        gate = execRepo.save(gate);
    }

    @Test
    void withoutTheOrchestratorSecret_isUnauthorized() throws Exception {
        mockMvc.perform(MockMvcRequestBuilders.post("/internal/runs/" + run.getId() + "/node-executions/" + gate.getId()
                                + "/gate-decision/claim")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(claimBody()))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void withTheOrchestratorSecret_isNotUnauthorized() throws Exception {
        mockMvc.perform(MockMvcRequestBuilders.post("/internal/runs/" + run.getId() + "/node-executions/" + gate.getId()
                                + "/gate-decision/claim")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(claimBody())
                        .header("Authorization", "Bearer test-orchestrator-secret"))
                .andExpect(result -> {
                    int status = result.getResponse().getStatus();
                    if (status == 401) {
                        throw new AssertionError("Expected the orchestrator's own secret to pass auth, got 401");
                    }
                });
    }

    private static String claimBody() {
        return "{\"decision\":\"approved\",\"feedback\":null,\"attachmentRefs\":\"{}\",\"editedCandidates\":null,"
                + "\"storySpecMove\":null,\"decisionId\":\"" + UUID.randomUUID() + "\"}";
    }
}
