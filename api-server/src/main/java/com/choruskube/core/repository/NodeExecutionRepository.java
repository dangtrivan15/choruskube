package com.choruskube.core.repository;

import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface NodeExecutionRepository
        extends JpaRepository<NodeExecution, UUID>, JpaSpecificationExecutor<NodeExecution> {
    List<NodeExecution> findByWorkflowRunId(UUID workflowRunId);

    /** Looks up node_execution's unique key, which a repeated node-creation step lands on. */
    Optional<NodeExecution> findByWorkflowRunIdAndTemplateNodeIdAndIteration(
            UUID workflowRunId, UUID templateNodeId, int iteration);

    /**
     * Atomic compare-and-set on {@code status}, used to guard exactly-once handling of a human
     * decision signal ({@link com.choruskube.core.service.RunService#signalHumanDecision}).
     *
     * <p>Two concurrent/duplicate decision submissions for the same node execution (double-click,
     * two open tabs, a client retry) would otherwise both pass validation and both independently
     * trigger materialization, silently creating duplicate Epic/Story/Task rows. The
     * read-compare-write is a single atomic statement at the database level: only the caller whose
     * {@code expectedStatus} still matches wins, and the loser sees {@code 0} rows affected.
     *
     * <p>Unlike CRUD methods inherited from {@link JpaRepository}, a custom {@code @Modifying
     * @Query} method like this one is <em>not</em> wrapped in a transaction by Spring Data on its
     * own — invoking it with no ambient transaction active throws {@code
     * TransactionRequiredException}. Call it only through {@link
     * com.choruskube.core.service.NodeExecutionClaimService}, which gives it a transactional entry
     * point.
     *
     * @return the number of rows updated — {@code 1} if this call won the race, {@code 0} if the
     *     node execution was already claimed (or was never in {@code expectedStatus})
     */
    @Modifying
    @Query("UPDATE NodeExecution n SET n.status = :newStatus " + "WHERE n.id = :id AND n.status = :expectedStatus")
    int compareAndSetStatus(
            @Param("id") UUID id,
            @Param("expectedStatus") NodeExecutionStatus expectedStatus,
            @Param("newStatus") NodeExecutionStatus newStatus);

    /** The row's status as stored, read past any copy of the entity already loaded in this session. */
    @Query("select n.status from NodeExecution n where n.id = :id")
    Optional<NodeExecutionStatus> findStatusById(@Param("id") UUID id);

    List<NodeExecution> findByWorkflowRunIdAndTemplateNodeId(UUID workflowRunId, UUID templateNodeId);

    List<NodeExecution> findByWorkflowRunIdIn(Collection<UUID> workflowRunIds);

    List<NodeExecution> findByWorkflowRunIdAndStatus(UUID workflowRunId, NodeExecutionStatus status);

    List<NodeExecution> findByStatus(NodeExecutionStatus status);

    List<NodeExecution> findByStatusIn(Collection<NodeExecutionStatus> statuses);

    List<NodeExecution> findByWorkflowRunIdAndLoopGroupIsNotNullOrderByCompletedAtAsc(UUID workflowRunId);

    List<NodeExecution> findByWorkflowRunIdAndLoopGroupOrderByIterationAsc(UUID workflowRunId, String loopGroup);

    /** A loop group's executions across every live run of the Story, run by run, oldest run first. */
    @Query("""
            select e from NodeExecution e, WorkflowRun r
            where e.workflowRunId = r.id
              and r.storyId = :storyId
              and r.deletedAt is null
              and e.loopGroup = :loopGroup
            order by r.createdAt asc, r.id asc, e.iteration asc, e.startedAt asc
            """)
    List<NodeExecution> findStoryLoopHistory(@Param("storyId") UUID storyId, @Param("loopGroup") String loopGroup);

    Optional<NodeExecution> findFirstByWorkflowRunIdAndLabelAndStatusOrderByIterationDesc(
            UUID workflowRunId, String label, NodeExecutionStatus status);

    /**
     * A completed Plan pass {@code p} that an approval completed after. Approve Plan shows the newest
     * completed pass and none completes while it waits, so the newest such {@code p} is what the last
     * approval adopted; {@link WorkflowRunRepository#RECORDABLE} reads the same rule.
     */
    String APPROVED_PLAN_PASS = """
            p.label = :#{T(com.choruskube.core.config.StoryRunGraph).PLAN}
              and p.status = :#{T(com.choruskube.core.model.enums.NodeExecutionStatus).completed}
              and exists (select 1 from NodeExecution g
                          where g.workflowRunId = p.workflowRunId
                            and g.label = :#{T(com.choruskube.core.config.StoryRunGraph).APPROVE_PLAN}
                            and g.status = :#{T(com.choruskube.core.model.enums.NodeExecutionStatus).completed}
                            and g.decision = :#{T(com.choruskube.core.config.StoryRunGraph).APPROVED}
                            and g.completedAt > p.completedAt)
            """;

    /** The run's approved Plan passes, newest first: the first is the plan a story run records. */
    @Query("select p from NodeExecution p where p.workflowRunId = :runId and " + APPROVED_PLAN_PASS
            + " order by p.iteration desc")
    List<NodeExecution> findApprovedPlanPasses(@Param("runId") UUID runId);

    boolean existsByJobSecretHash(String jobSecretHash);

    /** The hash on the execution row itself, for a node whose secret no session recorded. */
    boolean existsByIdAndWorkflowRunIdAndJobSecretHashAndStatusIn(
            UUID id, UUID workflowRunId, String jobSecretHash, Collection<NodeExecutionStatus> statuses);

    /** Backs {@link com.choruskube.core.config.RunScopeInterceptor}'s per-request membership check. */
    boolean existsByIdAndWorkflowRunId(UUID id, UUID workflowRunId);

    // --- Analytics queries ---

    @Query(value = """
            SELECT
                COALESCE(ne.label, 'unknown')                              AS node_label,
                COUNT(*)                                                    AS execution_count,
                COUNT(*) FILTER (WHERE ne.status = 'completed')            AS completed_count,
                COUNT(*) FILTER (WHERE ne.status = 'failed')               AS failed_count
            FROM node_execution ne
            JOIN workflow_run wr ON wr.id = ne.workflow_run_id
            WHERE wr.created_at >= :since
            GROUP BY COALESCE(ne.label, 'unknown')
            ORDER BY execution_count DESC
            """, nativeQuery = true)
    List<Object[]> getNodeAnalytics(@Param("since") Instant since);

    @Query(value = """
            SELECT
                COALESCE(ne.label, 'unknown')                              AS node_label,
                AVG(EXTRACT(EPOCH FROM (ne.completed_at - ne.started_at))) AS avg_duration,
                PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (ne.completed_at - ne.started_at))) AS p50_duration,
                PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (ne.completed_at - ne.started_at))) AS p95_duration,
                COUNT(*)                                                    AS sample_size
            FROM node_execution ne
            JOIN workflow_run wr ON wr.id = ne.workflow_run_id
            WHERE ne.completed_at IS NOT NULL
              AND ne.started_at IS NOT NULL
              AND wr.created_at >= :since
            GROUP BY COALESCE(ne.label, 'unknown')
            ORDER BY avg_duration DESC
            """, nativeQuery = true)
    List<Object[]> getBottleneckNodes(@Param("since") Instant since);
}
