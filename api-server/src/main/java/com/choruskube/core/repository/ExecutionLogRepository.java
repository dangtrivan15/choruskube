package com.choruskube.core.repository;

import com.choruskube.core.model.ExecutionLog;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface ExecutionLogRepository extends JpaRepository<ExecutionLog, UUID> {
    List<ExecutionLog> findByNodeExecutionIdOrderByTimestampAsc(UUID nodeExecutionId);

    /**
     * Inserts one log row under a caller-fixed id, or does nothing if that id is already there.
     * Commits before returning, so a caller that announces the row afterwards never announces one
     * a refetch cannot yet read.
     *
     * @return the number of rows inserted: {@code 1} on a fresh id, {@code 0} on a repeat
     */
    @Transactional
    @Modifying
    @Query(
            value = "INSERT INTO execution_log (id, node_execution_id, level, message) "
                    + "VALUES (:id, :nodeExecutionId, CAST(:level AS log_level), :message) "
                    + "ON CONFLICT (id) DO NOTHING",
            nativeQuery = true)
    int insertIfAbsent(
            @Param("id") UUID id,
            @Param("nodeExecutionId") UUID nodeExecutionId,
            @Param("level") String level,
            @Param("message") String message);
}
