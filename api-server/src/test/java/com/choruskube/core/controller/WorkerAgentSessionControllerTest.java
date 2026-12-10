package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.credential.GitHubTokenScopeResolver;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

/**
 * The session-registry routes through the real filter chain and the default single-Fleet
 * authorizer. Context identical to {@code WorkerCredentialControllerTest} so no new one boots.
 */
@TestPropertySource(properties = "worker.registration.token=test-fleet")
class WorkerAgentSessionControllerTest extends SharedContextTest {

    private static final String AUTH = "Bearer test-fleet";
    private static final String HASH = "hash-1";

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private ObjectMapper json;

    @MockitoBean
    private GitHubTokenScopeResolver scopeResolver;

    private UUID templateId;
    private UUID runId;
    private UUID definitionId;

    @BeforeEach
    void seedRun() {
        definitionId = UUID.randomUUID();
        jdbc.update(
                "insert into node_definition (id, name, executor_type) values (?, ?, 'script')",
                definitionId,
                "d-" + definitionId);
        templateId = UUID.randomUUID();
        runId = seedRunFor(templateId);
    }

    /** A real execution in {@code run}: the routes refuse to bind a session to anything else. */
    private UUID seedExec(UUID run, UUID template) {
        UUID nodeId = UUID.randomUUID();
        UUID exec = UUID.randomUUID();
        jdbc.update(
                "insert into template_node (id, graph_template_id, node_definition_id, label) values (?, ?, ?, 'n')",
                nodeId,
                template,
                definitionId);
        jdbc.update(
                "insert into node_execution (id, workflow_run_id, template_node_id, graph_version) values (?, ?, ?, 1)",
                exec,
                run,
                nodeId);
        return exec;
    }

    private UUID exec() {
        return seedExec(runId, templateId);
    }

    private UUID seedRunFor(UUID template) {
        UUID run = UUID.randomUUID();
        jdbc.update(
                "insert into graph_template (id, name, graph_id) values (?, ?, ?)",
                template,
                "t-" + template,
                "g-" + template);
        jdbc.update("insert into workflow_run (id, graph_template_id) values (?, ?)", run, template);
        return run;
    }

    @AfterEach
    void cleanUp() {
        jdbc.update("delete from workflow_run where graph_template_id = ?", templateId);
        jdbc.update("delete from graph_template where id = ?", templateId);
        jdbc.update("delete from node_definition where id = ?", definitionId);
    }

    private ResultActions send(UUID run, String suffix, String body) throws Exception {
        return mockMvc.perform(post("/worker/runs/{r}/agent-sessions" + suffix, run)
                .header("Authorization", AUTH)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private UUID create(UUID firstExec) throws Exception {
        String body = send(
                        runId,
                        "",
                        "{\"launchSpec\":\"spec-a\",\"tokenHash\":\"" + HASH + "\",\"firstNodeExecutionId\":\""
                                + firstExec + "\",\"deadlineAt\":\""
                                + Instant.now().plusSeconds(600) + "\"}")
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        return UUID.fromString(json.readTree(body).get("id").asText());
    }

    @Test
    void create_claim_get_roundTrip() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id + "/release", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());

        UUID second = exec();
        String claimed = send(
                        runId,
                        "/claim",
                        "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + second
                                + "\",\"work\":{\"prompt\":\"hi\"}}")
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id.toString()))
                .andReturn()
                .getResponse()
                .getContentAsString();
        assertThat(claimed).contains(id.toString());

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("busy"))
                .andExpect(jsonPath("$.hello").value(true))
                .andExpect(jsonPath("$.boundNodeExecutionId").value(second.toString()))
                .andExpect(jsonPath("$.work.prompt").value("hi"))
                .andExpect(jsonPath("$.workAcknowledged").value(false))
                .andExpect(jsonPath("$.tokenHash").value(HASH))
                .andExpect(jsonPath("$.runFinished").value(false));

        mockMvc.perform(get("/worker/runs/{r}/node-executions/{e}/agent-session", runId, second)
                        .header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id.toString()));
        mockMvc.perform(get("/worker/runs/{r}/node-executions/{e}/agent-session", runId, exec())
                        .header("Authorization", AUTH))
                .andExpect(status().isNotFound());
    }

    @Test
    void claim_204_whenNothingClaimable() throws Exception {
        send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + exec() + "\",\"work\":{}}")
                .andExpect(status().isNoContent());
    }

    @Test
    void end_409_afterClaim() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id + "/release", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + exec() + "\",\"work\":{}}")
                .andExpect(status().isOk());

        send(runId, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isConflict());
    }

    @Test
    void routes_refuseUnknownWorkerCredential() throws Exception {
        UUID id = create(exec());
        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/touch", runId, id)
                        .header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        verifyNoInteractions(scopeResolver);
    }

    @Test
    void session_ofAnotherRun_is404() throws Exception {
        UUID id = create(exec());
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", otherRun, id)
                            .header("Authorization", AUTH))
                    .andExpect(status().isNotFound());
            send(otherRun, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}")
                    .andExpect(status().isNotFound());
            send(otherRun, "/" + id + "/touch", "").andExpect(status().isNotFound());
            JsonNode still = json.readTree(mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id)
                            .header("Authorization", AUTH))
                    .andReturn()
                    .getResponse()
                    .getContentAsString());
            assertThat(still.get("state").asText()).isEqualTo("busy");
        } finally {
            jdbc.update("delete from workflow_run where id = ?", otherRun);
            jdbc.update("delete from graph_template where id = ?", otherTemplate);
        }
    }

    @Test
    void create_execOfAnotherRun_isRefused() throws Exception {
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            UUID foreign = seedExec(otherRun, otherTemplate);
            send(runId, "", createBody(foreign)).andExpect(status().isNotFound());
            send(runId, "", createBody(UUID.randomUUID())).andExpect(status().isNotFound());
            assertThat(jdbc.queryForObject(
                            "select count(*) from agent_session where bound_node_execution_id = ?",
                            Integer.class,
                            foreign))
                    .isZero();
        } finally {
            dropRun(otherRun, otherTemplate);
        }
    }

    @Test
    void claim_execOfAnotherRun_isRefused() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            UUID foreign = seedExec(otherRun, otherTemplate);
            send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + foreign + "\",\"work\":{}}")
                    .andExpect(status().isNotFound());
            assertThat(jdbc.queryForObject("select state from agent_session where id = ?", String.class, id))
                    .isEqualTo("cleaning");
        } finally {
            dropRun(otherRun, otherTemplate);
        }
    }

    @Test
    void byExecution_ofAnotherRun_is404() throws Exception {
        UUID first = exec();
        create(first);
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            mockMvc.perform(get("/worker/runs/{r}/node-executions/{e}/agent-session", otherRun, first)
                            .header("Authorization", AUTH))
                    .andExpect(status().isNotFound());
        } finally {
            dropRun(otherRun, otherTemplate);
        }
    }

    @Test
    void abandon_204_whenUnacknowledged_409_afterAck() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id + "/release", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        UUID second = exec();
        String claim = "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + second + "\",\"work\":{}}";
        send(runId, "/claim", claim).andExpect(status().isOk());
        send(runId, "/" + id + "/abandon", "{\"nodeExecutionId\":\"" + second + "\"}")
                .andExpect(status().isNoContent());

        UUID id2 = create(exec());
        UUID third = exec();
        send(runId, "/" + id2 + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(
                        runId,
                        "/" + id2 + "/finished",
                        "{\"nodeExecutionId\":\""
                                + jdbc.queryForObject(
                                        "select bound_node_execution_id from agent_session where id = ?",
                                        UUID.class,
                                        id2)
                                + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + third + "\",\"work\":{}}")
                .andExpect(status().isOk());
        send(runId, "/" + id2 + "/ack", "{\"tokenHash\":\"" + HASH + "\",\"nodeExecutionId\":\"" + third + "\"}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id2 + "/abandon", "{\"nodeExecutionId\":\"" + third + "\"}")
                .andExpect(status().isConflict());
    }

    private String createBody(UUID firstExec) {
        return "{\"launchSpec\":\"spec-a\",\"tokenHash\":\"" + HASH + "\",\"firstNodeExecutionId\":\"" + firstExec
                + "\",\"deadlineAt\":\"" + Instant.now().plusSeconds(600) + "\"}";
    }

    private void dropRun(UUID run, UUID template) {
        jdbc.update("delete from workflow_run where id = ?", run);
        jdbc.update("delete from graph_template where id = ?", template);
    }
}
