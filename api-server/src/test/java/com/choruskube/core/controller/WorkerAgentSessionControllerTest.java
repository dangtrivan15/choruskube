package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.credential.GitHubTokenScopeResolver;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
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

    // Unused here, but declared as WorkerCredentialControllerTest declares it: a mock is part of the
    // context cache key, by type and field name.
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

    /** The whole stored row: a route that answers an error must leave every column as it was. */
    private Map<String, Object> row(UUID id) {
        return jdbc.queryForMap("select * from agent_session where id = ?", id);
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
        UUID next = exec();
        send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + next + "\",\"work\":{}}")
                .andExpect(status().isOk());
        Map<String, Object> claimed = row(id);

        send(runId, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isConflict());

        assertThat(row(id)).as("the refused end left the claim as it was").isEqualTo(claimed);
        assertThat(claimed.get("state")).isEqualTo("busy");
        assertThat(claimed.get("bound_node_execution_id")).isEqualTo(next);
        assertThat(claimed.get("work_acknowledged")).isEqualTo(false);
    }

    @Test
    void routes_refuseUnknownWorkerCredential() throws Exception {
        UUID id = create(exec());
        Map<String, Object> before = row(id);

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/touch", runId, id)
                        .header("Authorization", "Bearer nope"))
                .andExpect(status().isForbidden());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/end", runId, id)
                        .header("Authorization", "Bearer nope")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"tokenHash\":\"" + HASH + "\"}"))
                .andExpect(status().isForbidden());

        assertThat(row(id)).as("a refused credential changes nothing").isEqualTo(before);
        // The control: the same touch with the Fleet's credential applies.
        send(runId, "/" + id + "/touch", "").andExpect(status().isNoContent());
        assertThat(row(id).get("last_seen_at")).isNotEqualTo(before.get("last_seen_at"));
    }

    /** Without a bearer token the filter answers 401 before any route runs. */
    @Test
    void routes_withoutAFleetToken_are401_andChangeNothing() throws Exception {
        UUID id = create(exec());
        Map<String, Object> before = row(id);

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.error").value("Missing fleet token"));
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/end", runId, id)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"tokenHash\":\"" + HASH + "\"}"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions/{id}/touch", runId, id)
                        .header("Authorization", "Bearer "))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/worker/runs/{r}/agent-sessions", runId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(createBody(exec())))
                .andExpect(status().isUnauthorized());

        assertThat(row(id)).isEqualTo(before);
        assertThat(jdbc.queryForObject(
                        "select count(*) from agent_session where workflow_run_id = ?", Integer.class, runId))
                .isEqualTo(1);
        // The control: the same end with the Fleet's credential applies.
        send(runId, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        assertThat(row(id).get("state")).isEqualTo("ended");
    }

    @Test
    void session_ofAnotherRun_is404() throws Exception {
        UUID id = create(exec());
        Map<String, Object> before = row(id);
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", otherRun, id)
                            .header("Authorization", AUTH))
                    .andExpect(status().isNotFound());
            send(otherRun, "/" + id + "/end", "{\"tokenHash\":\"" + HASH + "\"}")
                    .andExpect(status().isNotFound());
            send(otherRun, "/" + id + "/touch", "").andExpect(status().isNotFound());
            mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/deadline", otherRun, id)
                            .header("Authorization", AUTH)
                            .contentType(MediaType.APPLICATION_JSON)
                            .content("{\"deadlineAt\":\"" + Instant.now().plusSeconds(60) + "\"}"))
                    .andExpect(status().isNotFound());

            assertThat(row(id))
                    .as("no route of another run changed the session")
                    .isEqualTo(before);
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
        send(
                        runId,
                        "/" + id2 + "/ack",
                        "{\"tokenHash\":\"" + HASH + "\",\"nodeExecutionId\":\"" + third
                                + "\",\"jobSecretHash\":\"sh\"}")
                .andExpect(status().isNoContent());
        send(runId, "/" + id2 + "/abandon", "{\"nodeExecutionId\":\"" + third + "\"}")
                .andExpect(status().isConflict());
    }

    private UUID claimedSession(UUID second) throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(runId, "/claim", "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + second + "\",\"work\":{}}")
                .andExpect(status().isOk());
        return id;
    }

    @Test
    void ack_storesJobSecretHash_andGetReturnsIt() throws Exception {
        UUID second = exec();
        UUID id = claimedSession(second);
        send(
                        runId,
                        "/" + id + "/ack",
                        "{\"tokenHash\":\"" + HASH + "\",\"nodeExecutionId\":\"" + second
                                + "\",\"jobSecretHash\":\"js-hash\"}")
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", AUTH))
                .andExpect(jsonPath("$.workAcknowledged").value(true))
                .andExpect(jsonPath("$.workSecretHash").value("js-hash"));
    }

    /** Each refusal is the guarded move losing: 409, and the stored acknowledgement stays the first one. */
    @Test
    void ack_409_forAnotherTokenOrExecutionOrSecret_204_whenRepeated() throws Exception {
        UUID second = exec();
        UUID id = claimedSession(second);
        String ack = "/" + id + "/ack";

        send(runId, ack, ackBody("other-token", second, "js-1")).andExpect(status().isConflict());
        send(runId, ack, ackBody(HASH, exec(), "js-1")).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("select work_acknowledged from agent_session where id = ?", Boolean.class, id))
                .isFalse();

        send(runId, ack, ackBody(HASH, second, "js-1")).andExpect(status().isNoContent());
        send(runId, ack, ackBody(HASH, second, "js-1")).andExpect(status().isNoContent());
        send(runId, ack, ackBody(HASH, second, "js-2")).andExpect(status().isConflict());

        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", AUTH))
                .andExpect(jsonPath("$.workAcknowledged").value(true))
                .andExpect(jsonPath("$.workSecretHash").value("js-1"));
    }

    @Test
    void deadline_isMoved_andReturned_404ForAnUnknownSession() throws Exception {
        UUID id = create(exec());
        Instant deadline = Instant.now().plus(2, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS);

        mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/deadline", runId, id)
                        .header("Authorization", AUTH)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"deadlineAt\":\"" + deadline + "\"}"))
                .andExpect(status().isNoContent());
        String body = mockMvc.perform(
                        get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();
        assertThat(Instant.parse(json.readTree(body).get("deadlineAt").asText()))
                .isEqualTo(deadline);

        mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/deadline", runId, UUID.randomUUID())
                        .header("Authorization", AUTH)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"deadlineAt\":\"" + deadline + "\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void ack_firstNode_204Once_409ForAnotherSecret() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        String ack = "/" + id + "/ack";

        send(runId, ack, ackBody(HASH, first, "js-1")).andExpect(status().isNoContent());
        send(runId, ack, ackBody(HASH, first, "js-1")).andExpect(status().isNoContent());
        send(runId, ack, ackBody(HASH, first, "js-2")).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("select work_secret_hash from agent_session where id = ?", String.class, id))
                .isEqualTo("js-1");
    }

    private static String ackBody(String tokenHash, UUID exec, String jobSecretHash) {
        return "{\"tokenHash\":\"" + tokenHash + "\",\"nodeExecutionId\":\"" + exec + "\",\"jobSecretHash\":\""
                + jobSecretHash + "\"}";
    }

    @Test
    void ack_withoutJobSecretHash_is400() throws Exception {
        UUID second = exec();
        UUID id = claimedSession(second);
        String base = "{\"tokenHash\":\"" + HASH + "\",\"nodeExecutionId\":\"" + second + "\"";
        send(runId, "/" + id + "/ack", base + "}").andExpect(status().isBadRequest());
        send(runId, "/" + id + "/ack", base + ",\"jobSecretHash\":\" \"}").andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("select work_acknowledged from agent_session where id = ?", Boolean.class, id))
                .isFalse();
    }

    @Test
    void claim_workCarryingJobSecret_isRefused() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/hello", "{\"tokenHash\":\"" + HASH + "\"}").andExpect(status().isNoContent());
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}")
                .andExpect(status().isNoContent());
        send(
                        runId,
                        "/claim",
                        "{\"launchSpec\":\"spec-a\",\"nodeExecutionId\":\"" + exec()
                                + "\",\"work\":{\"env\":{\"JOB_SECRET\":\"x\"}}}")
                .andExpect(status().isBadRequest());
        assertThat(jdbc.queryForObject("select state from agent_session where id = ?", String.class, id))
                .isEqualTo("cleaning");
    }

    @Test
    void pod_isStored_andReturned() throws Exception {
        UUID id = create(exec());
        mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/pod", runId, id)
                        .header("Authorization", AUTH)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"podName\":\"pod-1\"}"))
                .andExpect(status().isNoContent());
        mockMvc.perform(get("/worker/runs/{r}/agent-sessions/{id}", runId, id).header("Authorization", AUTH))
                .andExpect(jsonPath("$.podName").value("pod-1"));
        mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/pod", runId, id)
                        .header("Authorization", AUTH)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"podName\":\"\"}"))
                .andExpect(status().isBadRequest());
    }

    @Test
    void endForExecution_endsOnce_andRefusesAnotherRunsExec() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        String path = "/worker/runs/{r}/node-executions/{e}/agent-session/end";
        mockMvc.perform(post(path, runId, first).header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ended").value(true));
        mockMvc.perform(post(path, runId, first).header("Authorization", AUTH))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.ended").value(false));
        assertThat(jdbc.queryForObject("select state from agent_session where id = ?", String.class, id))
                .isEqualTo("ended");

        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            mockMvc.perform(post(path, otherRun, first).header("Authorization", AUTH))
                    .andExpect(status().isNotFound());
        } finally {
            dropRun(otherRun, otherTemplate);
        }
    }

    /** The Worker reads 409 as "the guarded move lost": a finish of a node the session no longer serves. */
    @Test
    void finished_409_whenTheSessionNoLongerServesTheNode() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        String finished = "{\"nodeExecutionId\":\"" + first + "\",\"ok\":true}";
        send(runId, "/" + id + "/finished", "{\"nodeExecutionId\":\"" + exec() + "\",\"ok\":true}")
                .andExpect(status().isConflict());
        send(runId, "/" + id + "/finished", finished).andExpect(status().isNoContent());

        send(runId, "/" + id + "/finished", finished).andExpect(status().isConflict());
        assertThat(jdbc.queryForObject("select state from agent_session where id = ?", String.class, id))
                .isEqualTo("cleaning");
    }

    /** A body missing a field the route needs is the caller's mistake: 400, and nothing changes. */
    @Test
    void requiredFieldMissing_is400_andChangesNothing() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        String deadline = "\"deadlineAt\":\"" + Instant.now().plusSeconds(600) + "\"";
        String token = "\"tokenHash\":\"" + HASH + "\"";
        String execField = "\"nodeExecutionId\":\"" + first + "\"";
        String session = "/" + id;
        List<String[]> cases = List.of(
                new String[] {"", "{" + token + ",\"firstNodeExecutionId\":\"" + first + "\"," + deadline + "}"},
                new String[] {
                    "", "{\"launchSpec\":\"spec-a\",\"firstNodeExecutionId\":\"" + first + "\"," + deadline + "}"
                },
                new String[] {"", "{\"launchSpec\":\"spec-a\"," + token + "," + deadline + "}"},
                new String[] {"", "{\"launchSpec\":\"spec-a\"," + token + ",\"firstNodeExecutionId\":\"" + first + "\"}"
                },
                new String[] {"/claim", "{\"launchSpec\":\"spec-a\",\"work\":{}}"},
                new String[] {"/claim", "{" + execField + ",\"work\":{}}"},
                new String[] {session + "/hello", "{}"},
                new String[] {session + "/release", "{}"},
                new String[] {session + "/end", "{}"},
                new String[] {session + "/ack", "{" + token + ",\"jobSecretHash\":\"js\"}"},
                new String[] {session + "/ack", "{" + execField + ",\"jobSecretHash\":\"js\"}"},
                new String[] {session + "/abandon", "{}"},
                new String[] {session + "/finished", "{\"ok\":true}"});
        for (String[] c : cases) {
            send(runId, c[0], c[1]).andExpect(status().isBadRequest());
        }
        mockMvc.perform(put("/worker/runs/{r}/agent-sessions/{id}/deadline", runId, id)
                        .header("Authorization", AUTH)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isBadRequest());

        assertThat(jdbc.queryForObject(
                        "select count(*) from agent_session where workflow_run_id = ?", Integer.class, runId))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject("select state from agent_session where id = ?", String.class, id))
                .isEqualTo("busy");
        assertThat(jdbc.queryForObject("select hello from agent_session where id = ?", Boolean.class, id))
                .isFalse();
    }

    private String createBody(UUID firstExec) {
        return "{\"launchSpec\":\"spec-a\",\"tokenHash\":\"" + HASH + "\",\"firstNodeExecutionId\":\"" + firstExec
                + "\",\"deadlineAt\":\"" + Instant.now().plusSeconds(600) + "\"}";
    }

    private void dropRun(UUID run, UUID template) {
        jdbc.update("delete from workflow_run where id = ?", run);
        jdbc.update("delete from graph_template where id = ?", template);
    }

    private ResultActions verify(UUID run, UUID exec, String body) throws Exception {
        return mockMvc.perform(post("/worker/runs/{r}/node-executions/{e}/agent-session/verify", run, exec)
                .header("Authorization", AUTH)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    }

    private static String verifyBody(String hash) {
        return "{\"jobSecretHash\":\"" + hash + "\"}";
    }

    @Test
    void verify_204ForTheNodesOwnSecret_404AlikeForEveryRefusal() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/ack", ackBody(HASH, first, "js-1")).andExpect(status().isNoContent());

        verify(runId, first, verifyBody("js-1")).andExpect(status().isNoContent());

        String wrongHash = verify(runId, first, verifyBody("js-2"))
                .andExpect(status().isNotFound())
                .andReturn()
                .getResponse()
                .getContentAsString();
        jdbc.update("update node_execution set status = 'completed' where id = ?", first);
        String finished = verify(runId, first, verifyBody("js-1"))
                .andExpect(status().isNotFound())
                .andReturn()
                .getResponse()
                .getContentAsString();
        assertThat(wrongHash).isNotBlank().isEqualTo(finished);
        assertThat(wrongHash).doesNotContain("js-");
        // An unknown execution is refused by the run-scope interceptor before the route runs.
        verify(runId, UUID.randomUUID(), verifyBody("js-1")).andExpect(status().isNotFound());
    }

    @Test
    void verify_blankHash_is400() throws Exception {
        UUID first = exec();
        verify(runId, first, "{}").andExpect(status().isBadRequest());
        verify(runId, first, verifyBody(" ")).andExpect(status().isBadRequest());
    }

    @Test
    void verify_withoutAFleetToken_is401() throws Exception {
        UUID first = exec();
        mockMvc.perform(post("/worker/runs/{r}/node-executions/{e}/agent-session/verify", runId, first)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(verifyBody("js-1")))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void verify_execOfAnotherRun_is404() throws Exception {
        UUID first = exec();
        UUID id = create(first);
        send(runId, "/" + id + "/ack", ackBody(HASH, first, "js-1")).andExpect(status().isNoContent());
        UUID otherTemplate = UUID.randomUUID();
        UUID otherRun = seedRunFor(otherTemplate);
        try {
            verify(otherRun, first, verifyBody("js-1")).andExpect(status().isNotFound());
        } finally {
            jdbc.update("delete from workflow_run where graph_template_id = ?", otherTemplate);
            jdbc.update("delete from graph_template where id = ?", otherTemplate);
        }
    }
}
