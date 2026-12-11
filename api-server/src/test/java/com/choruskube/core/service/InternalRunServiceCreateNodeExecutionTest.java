package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.dto.InternalCreateNodeExecutionRequest;
import com.choruskube.core.dto.NodeExecutionResponse;
import com.choruskube.core.exception.ConflictException;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * Creating a node execution is idempotent on (run, node, iteration) while that execution is still
 * pending, and refused once it is past pending. Rows are committed (no test transaction) because the
 * race needs real concurrent connections.
 */
class InternalRunServiceCreateNodeExecutionTest extends SharedContextTest {

    @Autowired
    private InternalRunService service;

    @Autowired
    private JdbcTemplate jdbc;

    private UUID templateId;
    private UUID definitionId;
    private UUID nodeId;
    private UUID runId;

    @BeforeEach
    void seedRun() {
        templateId = UUID.randomUUID();
        definitionId = UUID.randomUUID();
        nodeId = UUID.randomUUID();
        runId = UUID.randomUUID();
        jdbc.update(
                "insert into graph_template (id, name, graph_id) values (?, ?, ?)",
                templateId,
                "t-" + templateId,
                "g-" + templateId);
        jdbc.update(
                "insert into node_definition (id, name, executor_type) values (?, ?, 'script')",
                definitionId,
                "d-" + definitionId);
        jdbc.update(
                "insert into template_node (id, graph_template_id, node_definition_id, label) values (?, ?, ?, 'n')",
                nodeId,
                templateId,
                definitionId);
        jdbc.update("insert into workflow_run (id, graph_template_id) values (?, ?)", runId, templateId);
    }

    @AfterEach
    void cleanUp() {
        jdbc.update("delete from node_execution where workflow_run_id = ?", runId);
        jdbc.update("delete from workflow_run where id = ?", runId);
        jdbc.update("delete from template_node where id = ?", nodeId);
        jdbc.update("delete from graph_template where id = ?", templateId);
        jdbc.update("delete from node_definition where id = ?", definitionId);
    }

    private NodeExecutionResponse create(int iteration) {
        return service.createNodeExecution(runId, new InternalCreateNodeExecutionRequest(nodeId, 1, iteration, "n"));
    }

    private int rows(int iteration) {
        return jdbc.queryForObject(
                "select count(*) from node_execution where workflow_run_id = ? and template_node_id = ? and iteration = ?",
                Integer.class,
                runId,
                nodeId,
                iteration);
    }

    /** A create retried after its response was lost finds the row it made, still pending. */
    @Test
    void duplicateCreate_ofAPendingRow_returnsIt() {
        NodeExecutionResponse first = create(1);

        NodeExecutionResponse again = create(1);

        assertThat(again.id()).isEqualTo(first.id());
        assertThat(again.status()).isEqualTo("pending");
        assertThat(rows(1)).isEqualTo(1);
    }

    /**
     * The orchestrator re-creates a target it already started (an early join, or a Supervisor route) and
     * relies on this refusal to fail the node whose edge fired, instead of starting the target twice.
     */
    @ParameterizedTest
    @ValueSource(strings = {"running", "awaiting_human", "paused", "finalizing", "completed", "failed"})
    void duplicateCreate_ofARowPastPending_isRefused(String status) {
        NodeExecutionResponse first = create(1);
        jdbc.update("update node_execution set status = ?::node_execution_status where id = ?", status, first.id());

        assertThatThrownBy(() -> create(1))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining(status);
        assertThat(rows(1)).isEqualTo(1);
    }

    @Test
    void anotherIteration_isItsOwnRow() {
        NodeExecutionResponse first = create(1);

        NodeExecutionResponse second = create(2);

        assertThat(second.id()).isNotEqualTo(first.id());
        assertThat(second.iteration()).isEqualTo(2);
    }

    @Test
    void concurrentDuplicates_bothGetTheOneRow() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int iteration = 1; iteration <= 20; iteration++) {
                int it = iteration;
                CyclicBarrier ready = new CyclicBarrier(2);
                Callable<UUID> call = () -> {
                    ready.await(10, TimeUnit.SECONDS);
                    return create(it).id();
                };
                List<Future<UUID>> results = List.of(pool.submit(call), pool.submit(call));

                UUID a = results.get(0).get(30, TimeUnit.SECONDS);
                UUID b = results.get(1).get(30, TimeUnit.SECONDS);

                assertThat(a).as("iteration %d", it).isEqualTo(b);
                assertThat(rows(it)).as("iteration %d", it).isEqualTo(1);
            }
        } finally {
            pool.shutdownNow();
        }
    }
}
