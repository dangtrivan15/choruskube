package com.choruskube.core.repository;

import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

public interface WorkflowRunRepository extends JpaRepository<WorkflowRun, UUID>, JpaSpecificationExecutor<WorkflowRun> {

    /**
     * A completed story run {@code r} still to be recorded has the Plan pass its record reads; one
     * without records nothing, so it holds no Story and its tree may expire. The hold, the
     * reconciler's scan and retention all read this, so none can wait on a run the record refuses.
     */
    String RECORDABLE = "exists (select 1 from NodeExecution p where p.workflowRunId = r.id and "
            + NodeExecutionRepository.APPROVED_PLAN_PASS + ")";

    /**
     * Closed runs whose tree retention may delete: not yet expired, and with no reader still due to
     * read the tree — a run whose version has not captured its review, or a completed story run whose
     * plan is still to be recorded. Both expirable queries share it, so the skips cannot diverge.
     */
    String EXPIRABLE = """
            select r.id from WorkflowRun r
            where r.status in :terminal
              and r.completedAt is not null
              and r.artifactsExpiredAt is null
              and not exists (select 1 from StorySpecVersion v where v.runId = r.id and v.reviewCapturedAt is null)
              and not (r.storyId is not null
                       and r.status = :#{T(com.choruskube.core.model.enums.WorkflowRunStatus).completed}
                       and not exists (select 1 from StorySpecVersion v where v.runId = r.id)
                       and\s""" + RECORDABLE + ")\n";

    @Query(EXPIRABLE + " and r.completedAt < :cutoff order by r.completedAt")
    List<UUID> findExpirable(
            @Param("terminal") Collection<WorkflowRunStatus> terminal,
            @Param("cutoff") Instant cutoff,
            Pageable pageable);

    @Query(EXPIRABLE + " and r.id = :id")
    Optional<UUID> findExpirableById(@Param("terminal") Collection<WorkflowRunStatus> terminal, @Param("id") UUID id);

    /** Records the expiry once: a second pass or replica finds it set and writes nothing. */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(
            value =
                    "UPDATE workflow_run SET artifacts_expired_at = :at WHERE id = :id AND artifacts_expired_at IS NULL",
            nativeQuery = true)
    int markArtifactsExpired(@Param("id") UUID id, @Param("at") Instant at);

    List<WorkflowRun> findByStatus(WorkflowRunStatus status);

    /**
     * {@code SELECT ... FOR UPDATE} on one run, held until the surrounding transaction ends —
     * serialises concurrent upload admissions against the same run so two presigns racing for the
     * last bytes of its budget can never both be admitted.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT w FROM WorkflowRun w WHERE w.id = :id")
    Optional<WorkflowRun> findByIdForUpdate(@Param("id") UUID id);

    boolean existsByGraphTemplateIdAndStatusIn(UUID graphTemplateId, Collection<WorkflowRunStatus> statuses);

    Page<WorkflowRun> findByTaskIdOrderByCreatedAtDesc(UUID taskId, Pageable pageable);

    /**
     * The Task's own runs and the Story runs whose set holds it, newest first. One top-level
     * {@code in} over a union keeps both arms on their task_id index; an {@code or} between them
     * scans every run in the installation on each Task read.
     */
    @Query(value = """
                    select r from WorkflowRun r
                    where r.deletedAt is null
                      and r.id in (select w.id from WorkflowRun w where w.taskId = :taskId
                                   union all
                                   select s.runId from StoryRunTask s where s.taskId = :taskId)
                    order by r.createdAt desc
                    """, countQuery = """
                    select count(r) from WorkflowRun r
                    where r.deletedAt is null
                      and r.id in (select w.id from WorkflowRun w where w.taskId = :taskId
                                   union all
                                   select s.runId from StoryRunTask s where s.taskId = :taskId)
                    """)
    Page<WorkflowRun> findRunsOfTask(@Param("taskId") UUID taskId, Pageable pageable);

    /**
     * Every run of several Tasks, newest first, so the Autopilot can find each one's most recent
     * run in a single query rather than one per Task. Ordering is the contract: callers take the
     * first row per {@code taskId} and rely on it being the latest.
     */
    List<WorkflowRun> findByTaskIdInOrderByCreatedAtDesc(Collection<UUID> taskIds);

    List<WorkflowRun> findByStoryIdInAndStatusInAndDeletedAtIsNull(
            Collection<UUID> storyIds, Collection<WorkflowRunStatus> statuses);

    List<WorkflowRun> findByTaskIdInAndStatusInAndDeletedAtIsNull(
            Collection<UUID> taskIds, Collection<WorkflowRunStatus> statuses);

    /**
     * A story run stays open past {@code completed} until its plan is recorded as a version: a start
     * in that gap would plan without the plan the finished run approved. A run with no plan to record
     * is not held.
     */
    @Query("""
            select r from WorkflowRun r
            where r.storyId in :storyIds
              and r.deletedAt is null
              and (r.status in :active
                   or (r.status = :completed
                       and not exists (select 1 from StorySpecVersion v where v.runId = r.id)
                       and\s""" + RECORDABLE + "))")
    List<WorkflowRun> findOpenDesignRuns(
            @Param("storyIds") Collection<UUID> storyIds,
            @Param("active") Collection<WorkflowRunStatus> active,
            @Param("completed") WorkflowRunStatus completed);

    /**
     * One row per Story that has one: its newest run of the template with {@code graphId}, any
     * status. Native, so it filters soft-deleted runs itself.
     */
    @Query(value = """
                    SELECT DISTINCT ON (r.story_id) r.*
                    FROM workflow_run r
                    JOIN graph_template g ON g.id = r.graph_template_id
                    WHERE r.story_id IN (:storyIds)
                      AND g.graph_id = :graphId
                      AND r.task_id IS NULL
                      AND r.deleted_at IS NULL
                    ORDER BY r.story_id, r.created_at DESC, r.id DESC
                    """, nativeQuery = true)
    List<WorkflowRun> findNewestOfGraphPerStory(
            @Param("storyIds") Collection<UUID> storyIds, @Param("graphId") String graphId);

    /** Completed story runs whose approved plan is still to be recorded as their Story's next version. */
    @Query("""
            select r from WorkflowRun r
            where r.storyId is not null
              and r.status = :#{T(com.choruskube.core.model.enums.WorkflowRunStatus).completed}
              and r.deletedAt is null
              and not exists (select 1 from StorySpecVersion v where v.runId = r.id)
              and\s""" + RECORDABLE)
    List<WorkflowRun> findCompletedDesignRunsWithoutVersion();

    /**
     * The Autopilot's live view of its own runs — the "awaiting you" / "needs attention" lists
     * read from this one result. Returns entities rather than a count because those lists need
     * the runs themselves; the entity's {@code @SQLRestriction} keeps soft-deleted rows out.
     */
    List<WorkflowRun> findByAutopilotIdAndStatusIn(UUID autopilotId, Collection<WorkflowRunStatus> statuses);

    /**
     * Slot occupancy alone, re-checked before each start in a pass. The planning phase's count is
     * a snapshot taken before any container was launched, and another replica may have consumed
     * capacity since — so the tick asks again, with a bounded count rather than a second readiness
     * sweep.
     */
    long countByAutopilotIdAndStatusIn(UUID autopilotId, Collection<WorkflowRunStatus> statuses);

    /**
     * The settle batch: runs of one Autopilot whose outcome has not yet been counted toward the
     * failure breaker. Keyed on the marker column rather than on a {@code last_tick_at} window
     * because {@code awaiting_retry} is a durable status, not an event — see
     * {@code V15__autopilot_settled.sql}.
     */
    List<WorkflowRun> findByAutopilotIdAndAutopilotSettledAtIsNullAndStatusIn(
            UUID autopilotId, Collection<WorkflowRunStatus> statuses);

    /**
     * Count non-terminal runs whose {@code inputs} jsonb references the given SoftwareProject id
     * via the {@code software_project_id} key. Used by RepoGroup delete-safety.
     * Native SQL because the jsonb path extraction is Postgres-specific and we want an explicit
     * cast so the comparison binds reliably regardless of the JDBC driver's UUID handling.
     */
    @Query(
            value = "SELECT count(*) FROM workflow_run "
                    + "WHERE deleted_at IS NULL "
                    + "  AND status NOT IN ('completed', 'failed', 'cancelled', 'blocked') "
                    + "  AND inputs ->> 'software_project_id' = CAST(:id AS text)",
            nativeQuery = true)
    long countNonTerminalBySoftwareProjectId(@Param("id") UUID id);

    // --- Analytics queries ---

    @Query(value = """
            WITH run_durations AS (
                SELECT
                    wr.id,
                    wr.status,
                    COALESCE(SUM(EXTRACT(EPOCH FROM (ne.completed_at - ne.started_at)))
                        FILTER (WHERE ne.completed_at IS NOT NULL AND ne.started_at IS NOT NULL), 0) AS duration
                FROM workflow_run wr
                LEFT JOIN node_execution ne ON ne.workflow_run_id = wr.id
                WHERE wr.created_at >= :since
                  AND wr.deleted_at IS NULL
                GROUP BY wr.id, wr.status
            )
            SELECT
                COUNT(*)                                                    AS total_runs,
                COUNT(*) FILTER (WHERE status = 'completed')               AS completed_runs,
                COUNT(*) FILTER (WHERE status = 'failed')                  AS failed_runs,
                COALESCE(AVG(duration) FILTER (WHERE duration > 0), 0)     AS avg_duration,
                COALESCE(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY duration)
                    FILTER (WHERE duration > 0), 0)                        AS p50_duration,
                COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY duration)
                    FILTER (WHERE duration > 0), 0)                        AS p95_duration
            FROM run_durations
            """, nativeQuery = true)
    Object[] getOverviewStats(@Param("since") Instant since);

    @Query(value = """
            SELECT
                TO_CHAR(DATE_TRUNC('day', created_at), 'YYYY-MM-DD')      AS day,
                COUNT(*)                                                    AS total,
                COUNT(*) FILTER (WHERE status = 'completed')               AS completed,
                COUNT(*) FILTER (WHERE status = 'failed')                  AS failed
            FROM workflow_run
            WHERE created_at >= :since
              AND deleted_at IS NULL
            GROUP BY DATE_TRUNC('day', created_at)
            ORDER BY DATE_TRUNC('day', created_at)
            """, nativeQuery = true)
    List<Object[]> getDailyRunTrend(@Param("since") Instant since);

    @Query(value = """
            SELECT
                COALESCE(gt.name, 'Unknown')                               AS template_name,
                COUNT(*)                                                    AS run_count,
                COUNT(*) FILTER (WHERE wr.status = 'completed')            AS completed_count,
                COUNT(*) FILTER (WHERE wr.status = 'failed')               AS failed_count
            FROM workflow_run wr
            LEFT JOIN graph_template gt ON gt.id = wr.graph_template_id
            WHERE wr.created_at >= :since
              AND wr.deleted_at IS NULL
            GROUP BY gt.name
            ORDER BY run_count DESC
            """, nativeQuery = true)
    List<Object[]> getTemplateAnalytics(@Param("since") Instant since);

    // --- Public landing-page metrics queries ---

    /**
     * Total run count (live rows only). Used by the public landing-metrics endpoint.
     * Native SQL keeps the path explicit; soft-delete is filtered via {@code deleted_at IS NULL}.
     */
    @Query(value = "SELECT COUNT(*) FROM workflow_run WHERE deleted_at IS NULL", nativeQuery = true)
    long countAllRuns();

    /**
     * Global, live-rows-only run count over a trailing window — telemetry runCount. Counts
     * {@code workflow_run} rows across all orgs created at-or-after {@code since}, excluding
     * soft-deleted rows. Named "Since" (not "After") because the comparison is {@code >=}.
     */
    @Query(
            value = "SELECT COUNT(*) FROM workflow_run WHERE deleted_at IS NULL AND created_at >= :since",
            nativeQuery = true)
    long countAllRunsSince(@Param("since") Instant since);

    /**
     * Cross-org completed/terminal counts over a window. Returned as a two-element
     * {@code Object[]} of {@code [completed, terminal]} (BIGINT). The aggregator
     * computes {@code completed / terminal * 100} or returns {@code null} when
     * {@code terminal == 0}.
     */
    @Query(value = """
            SELECT
                COUNT(*) FILTER (WHERE status = 'completed')              AS completed,
                COUNT(*) FILTER (WHERE status IN ('completed', 'failed')) AS terminal
            FROM workflow_run
            WHERE created_at >= :since AND deleted_at IS NULL
            """, nativeQuery = true)
    Object[] getGlobalSuccessRateStats(@Param("since") Instant since);

    /**
     * P50 of wall-clock workflow_run duration over the window.
     *
     * <p>Reads {@code workflow_run.completed_at - started_at} directly, NOT aggregated over
     * {@code node_execution}. This measures end-to-end run wall-clock — the right number
     * for "median run time" on the landing page. The existing analytics p50 in
     * {@link #getOverviewStats} sums per-node durations, which is a different metric
     * (CPU-time across nodes).
     *
     * <p>Returns {@code null} when there are no qualifying rows; the service maps null
     * through to {@code LandingMetricsResponse.medianRunSeconds} (boxed Long).
     */
    @Query(value = """
            SELECT PERCENTILE_CONT(0.50) WITHIN GROUP (
                ORDER BY EXTRACT(EPOCH FROM (completed_at - started_at))
            )
            FROM workflow_run
            WHERE created_at >= :since
              AND deleted_at IS NULL
              AND status = 'completed'
              AND started_at IS NOT NULL
              AND completed_at IS NOT NULL
            """, nativeQuery = true)
    Double getGlobalMedianRunSeconds(@Param("since") Instant since);

    // --- Soft-delete cascade primitives ---

    @Modifying
    @Query(
            value = "UPDATE workflow_run SET deleted_at = :deletedAt " + "WHERE id IN (:ids) AND deleted_at IS NULL",
            nativeQuery = true)
    int softDeleteAllByIds(@Param("ids") Collection<UUID> ids, @Param("deletedAt") Instant deletedAt);

    /**
     * Hard-delete a single tombstoned run. Idempotent: scoped to {@code deleted_at IS NOT NULL}
     * so a second call affects zero rows. Used by both the afterCommit hook in
     * WorkflowRunService and
     * {@link com.choruskube.core.reconciler.WorkflowRunReconciler}. The V1 {@code ON DELETE CASCADE}
     * on {@code node_execution.workflow_run_id} and {@code execution_log.node_execution_id}
     * takes care of the child rows transparently.
     */
    @Modifying
    @Query(value = "DELETE FROM workflow_run WHERE id = :id AND deleted_at IS NOT NULL", nativeQuery = true)
    int hardDeleteTombstoneById(@Param("id") UUID id);

    /**
     * Reconciler driver query — returns tombstoned runs with their Temporal workflow ID for
     * batch processing. Native SQL bypasses the entity-level
     * {@code @SQLRestriction("deleted_at IS NULL")}.
     */
    @Query(
            value = "SELECT id AS id, external_run_id AS externalRunId, "
                    + "temporal_namespace AS temporalNamespace FROM workflow_run "
                    + "WHERE deleted_at IS NOT NULL LIMIT :batchSize",
            nativeQuery = true)
    List<TombstonedWorkflowRunRef> findTombstonedBatch(@Param("batchSize") int batchSize);

    /** Column-targeted: the run row's most frequent write, made while the orchestrator updates the same run, so a whole-entity save could write back a status it changed meanwhile. */
    @Transactional
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(
            value =
                    "UPDATE workflow_run SET edge_states = CAST(:states AS jsonb) WHERE id = :id AND deleted_at IS NULL",
            nativeQuery = true)
    int setEdgeStates(@Param("id") UUID id, @Param("states") String states);
}
