package com.choruskube.core.migration;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

/**
 * Schema-level test for {@code V41__human_node_timeout_one_week.sql}: {@code chk_timeout_seconds}
 * lets a human node wait up to a week while every node type that runs a workload keeps the one-day
 * cap. Checked against the shared, fully migrated test database inside a rolled-back transaction.
 */
@Transactional
class V41HumanNodeTimeoutMigrationTest extends SharedContextTest {

    @Autowired
    private JdbcTemplate jdbc;

    private void insertNodeDefinition(String executorType, int timeoutSeconds) {
        jdbc.update(
                "INSERT INTO node_definition (name, executor_type, timeout_seconds)"
                        + " VALUES ('v41-check', CAST(? AS executor_type), ?)",
                executorType,
                timeoutSeconds);
    }

    @Test
    void humanNode_acceptsAWeek() {
        assertThatCode(() -> insertNodeDefinition("human", 604800)).doesNotThrowAnyException();
    }

    @Test
    void humanNode_rejectsOverAWeek() {
        assertThatThrownBy(() -> insertNodeDefinition("human", 604801))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"ai", "script", "both"})
    void workloadNode_keepsTheOneDayCap(String executorType) {
        assertThatCode(() -> insertNodeDefinition(executorType, 86400)).doesNotThrowAnyException();
        assertThatThrownBy(() -> insertNodeDefinition(executorType, 86401))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"ai", "human", "script", "both"})
    void everyType_keepsZeroAndTheOneMinuteFloor(String executorType) {
        assertThatCode(() -> insertNodeDefinition(executorType, 0)).doesNotThrowAnyException();
        assertThatThrownBy(() -> insertNodeDefinition(executorType, 59))
                .isInstanceOf(DataIntegrityViolationException.class);
    }
}
