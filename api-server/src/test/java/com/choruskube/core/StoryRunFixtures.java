package com.choruskube.core;

import com.choruskube.core.config.StoryRunGraph;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;

/** Puts a story run in the state its nodes would leave it in, without running them. */
public final class StoryRunFixtures {

    private StoryRunFixtures() {}

    /**
     * Gives the run a completed Plan pass and, after it, an Approve Plan approval: what a completed
     * run's record reads, so the run holds its Story until a version is recorded from it.
     */
    public static void approvePlan(JdbcTemplate jdbc, UUID runId) {
        completedExecution(jdbc, runId, StoryRunGraph.PLAN, StoryRunGraph.READY, "2 minutes");
        completedExecution(jdbc, runId, StoryRunGraph.APPROVE_PLAN, StoryRunGraph.APPROVED, "1 minute");
    }

    private static void completedExecution(JdbcTemplate jdbc, UUID runId, String label, String decision, String ago) {
        int inserted = jdbc.update("""
                INSERT INTO node_execution (workflow_run_id, template_node_id, status, decision, label, iteration,
                                            graph_version, completed_at)
                SELECT r.id, n.id, 'completed', ?, n.label, 1, 1, now() - CAST(? AS interval)
                FROM workflow_run r JOIN template_node n ON n.graph_template_id = r.graph_template_id
                WHERE r.id = ? AND n.label = ?
                """, decision, ago, runId, label);
        if (inserted != 1) {
            throw new IllegalStateException("Run " + runId + " has no template node labelled " + label);
        }
    }
}
