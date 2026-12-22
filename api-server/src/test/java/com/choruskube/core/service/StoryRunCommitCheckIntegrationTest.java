package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.controller.InternalRunController;
import com.choruskube.core.dto.SubmitDecisionRequest;
import com.choruskube.core.exception.ConflictException;
import jakarta.persistence.EntityManager;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * Test's {@code passed} stands only on a commit check that ran: a driver or Worker older than the
 * check reports {@code passed} without its marker, and the api-server refuses it.
 */
@Transactional
class StoryRunCommitCheckIntegrationTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private InternalRunController internalRunController;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private EntityManager em;

    private UUID templateId;
    private UUID runId;
    private UUID testExec;
    private UUID plainTestExec;

    @BeforeEach
    void seed() {
        templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'srcc', '[]'::jsonb, false) RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        UUID test = node("test", "{\"command\":\"run-all-tests\",\"story_commit_check\":true}", true);
        UUID plainTest = node("plain_test", "{\"command\":\"run-all-tests\"}", false);
        UUID end = node("end", "{}", false);
        for (UUID from : new UUID[] {test, plainTest}) {
            edge(from, end, "passed");
            edge(from, end, "failed");
        }
        runId = jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status) VALUES (?, 'running') RETURNING id",
                UUID.class,
                templateId);
        testExec = exec(test);
        plainTestExec = exec(plainTest);
    }

    private UUID node(String label, String config, boolean entrypoint) {
        UUID def = jdbc.queryForObject(
                "INSERT INTO node_definition (name, executor_type, image, prompt_template)"
                        + " VALUES (?, 'script', 'img', 'p') RETURNING id",
                UUID.class,
                "nd-" + UUID.randomUUID());
        return jdbc.queryForObject(
                "INSERT INTO template_node (graph_template_id, node_definition_id, label, is_entrypoint, config_overrides)"
                        + " VALUES (?, ?, ?, ?, CAST(? AS jsonb)) RETURNING id",
                UUID.class,
                templateId,
                def,
                label,
                entrypoint,
                config);
    }

    private void edge(UUID from, UUID to, String condition) {
        jdbc.update(
                "INSERT INTO template_edge (graph_template_id, source_node_id, target_node_id, condition)"
                        + " VALUES (?, ?, ?, ?)",
                templateId,
                from,
                to,
                condition);
    }

    private UUID exec(UUID templateNode) {
        return jdbc.queryForObject(
                "INSERT INTO node_execution (workflow_run_id, template_node_id, graph_version)"
                        + " VALUES (?, ?, 1) RETURNING id",
                UUID.class,
                runId,
                templateNode);
    }

    private String storedDecision(UUID exec) {
        return internalRunService.getDecision(runId, exec, false);
    }

    @Test
    void passedWithoutTheChecksPass_isRefusedNamingTheUpgrade() {
        assertThatThrownBy(() -> internalRunController.submitDecision(
                        runId, testExec, new SubmitDecisionRequest("passed", null)))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("reported no pass for this execution")
                .hasMessageContaining("Upgrade the agent image and the Worker");
        assertThat(storedDecision(testExec)).isNull();
        em.flush();
        assertThat(jdbc.queryForObject(
                        "SELECT message FROM execution_log WHERE node_execution_id = ? AND level = 'error'",
                        String.class,
                        testExec))
                .contains("Upgrade the agent image and the Worker");
    }

    @Test
    void passedCarryingTheChecksPass_isAccepted() {
        assertThat(internalRunController
                        .submitDecision(runId, testExec, new SubmitDecisionRequest("PASSED", "passed"))
                        .decision())
                .isEqualTo("passed");
        assertThat(storedDecision(testExec)).isEqualTo("passed");
    }

    @Test
    void failedIsNeverRefused() {
        assertThat(internalRunService.submitDecision(runId, testExec, "failed")).isEqualTo("failed");
    }

    @Test
    void aMarkerOtherThanAPass_isRefused() {
        assertThatThrownBy(() -> internalRunController.submitDecision(
                        runId, testExec, new SubmitDecisionRequest("passed", "failed")))
                .isInstanceOf(ConflictException.class);
    }

    @Test
    void aScriptNodeWithoutTheCheck_passesWithoutTheMarker() {
        assertThat(internalRunService.submitDecision(runId, plainTestExec, "passed"))
                .isEqualTo("passed");
    }
}
