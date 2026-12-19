package com.choruskube.core;

import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/** Puts a Task in the state a run of its own would leave it in, without starting one. */
public final class TaskRunFixtures {

    private TaskRunFixtures() {}

    /**
     * Inserts a run for the Task with the given status and moves the Task to {@code in_progress}.
     * Returns the run id.
     */
    public static UUID linkRun(JdbcTemplate jdbc, UUID taskId, UUID graphTemplateId, String status) {
        UUID runId = jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, inputs, task_id)"
                        + " VALUES (?, CAST(? AS workflow_run_status), '{}'::jsonb, ?) RETURNING id",
                UUID.class,
                graphTemplateId,
                status,
                taskId);
        jdbc.update("UPDATE task SET status = CAST('in_progress' AS work_item_status) WHERE id = ?", taskId);
        return runId;
    }

    /** The newest template row for the graph id, inserting a minimal one when none exists. */
    public static UUID templateId(JdbcTemplate jdbc, String graphId) {
        return jdbc
                .query(
                        "SELECT id FROM graph_template WHERE graph_id = ? ORDER BY version DESC LIMIT 1",
                        (rs, i) -> rs.getObject(1, UUID.class),
                        graphId)
                .stream()
                .findFirst()
                .orElseGet(() -> jdbc.queryForObject(
                        "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                                + " VALUES (?, 1, ?, '[]'::jsonb, false) RETURNING id",
                        UUID.class,
                        graphId,
                        graphId));
    }
}
