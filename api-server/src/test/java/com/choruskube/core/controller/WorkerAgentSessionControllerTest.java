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

    @BeforeEach
    void seedRun() {
        templateId = UUID.randomUUID();
        runId = seedRunFor(templateId);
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
        UUID first = UUID.randomUUID();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id + "/release", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());

        UUID second = UUID.randomUUID();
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

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/by-execution/{e}", runId, second)
                        .header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(id.toString()));
        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/by-execution/{e}", runId, UUID.randomUUID())
                        .header("Authorization", AUTH))
                .andExpect(status().isNotFound());
    }

    @Test
    void claim_204_whenNothingClaimable() throws Exception {
        send(
                        runId,
                        "/claim",
                        "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + UUID.randomUUID() + "\",\"work\":{}}")
                .andExpect(status().isNoContent());
    }

    @Test
    void end_409_afterClaim() throws Exception {
        UUID first = UUID.randomUUID();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id + "/release", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(
                        runId,
                        "/claim",
                        "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + UUID.randomUUID() + "\",\"work\":{}}")
                .andExpect(status().isOk());

        send(runId, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isConflict());
    }

    @Test
    void routes_refuseUnknownWorkerCredential() throws Exception {
        UUID id = create(UUID.randomUUID());
        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/touch", runId, id)
                        .header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        verifyNoInteractions(scopeResolver);
    }

    @Test
    void session_ofAnotherRun_is404() throws Exception {
        UUID id = create(UUID.randomUUID());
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
}
