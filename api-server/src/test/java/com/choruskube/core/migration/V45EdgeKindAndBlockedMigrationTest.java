package com.choruskube.core.migration;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/** Schema-level test for the edge kind type, the {@code blocked} run status and its place in the live-run index. */
@Transactional
class V45EdgeKindAndBlockedMigrationTest extends SharedContextTest {

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void edgeKindHasTheFiveKinds() {
        assertThat(jdbc.queryForObject("SELECT enum_range(NULL::edge_kind)::text", String.class))
                .isEqualTo("{forward,send_back,escalate,re_route,end}");
    }

    @Test
    void runStatusHasBlocked() {
        assertThat(jdbc.queryForObject("SELECT enum_range(NULL::workflow_run_status)::text", String.class))
                .contains("blocked");
    }

    @Test
    void blockedIsAFinishedStatusOfTheOneLiveRunPerTaskIndex() {
        assertThat(jdbc.queryForObject(
                        "SELECT indexdef FROM pg_indexes WHERE indexname = 'uq_workflow_run_one_live_per_task'",
                        String.class))
                .contains("'blocked'");
    }

    @Test
    void edgeKindAndEdgeStatesColumnsAreNullable() {
        assertThat(jdbc.queryForObject(
                        "SELECT count(*) FROM information_schema.columns WHERE is_nullable = 'YES' AND ("
                                + "(table_name = 'template_edge' AND column_name = 'kind') OR "
                                + "(table_name = 'workflow_run' AND column_name = 'edge_states'))",
                        Integer.class))
                .isEqualTo(2);
    }
}
