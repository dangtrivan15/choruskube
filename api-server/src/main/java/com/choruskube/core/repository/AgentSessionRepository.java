package com.choruskube.core.repository;

import com.choruskube.core.model.AgentSession;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

/**
 * Each state transition is one atomic UPDATE guarded by the expected state: Worker replicas, the
 * pod's own exit and a node's claim race on the same row, and the loser must see 0 rows. The
 * insert, touch, deadline and pod-name writes are unguarded. Call only through
 * {@link com.choruskube.core.service.AgentSessionService}, which supplies the transaction.
 */
public interface AgentSessionRepository extends JpaRepository<AgentSession, UUID> {

    /** Newest first: a failed handover leaves an ended row and its relaunch bound to the same node. */
    Optional<AgentSession> findFirstByWorkflowRunIdAndBoundNodeExecutionIdOrderByCreatedAtDesc(UUID runId, UUID execId);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = """
            insert into agent_session (id, workflow_run_id, launch_spec, state, bound_node_execution_id,
                                       work_acknowledged, token_hash, last_seen_at, deadline_at)
            values (:id, :runId, :launchSpec, 'busy', :execId, true, :tokenHash, :now, :deadline)
            """, nativeQuery = true)
    int insertBusy(
            @Param("id") UUID id,
            @Param("runId") UUID runId,
            @Param("launchSpec") String launchSpec,
            @Param("tokenHash") String tokenHash,
            @Param("execId") UUID execId,
            @Param("now") Instant now,
            @Param("deadline") Instant deadline);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set hello = true, last_seen_at = :now"
                    + " where id = :id and token_hash = :tokenHash and state <> 'ended'",
            nativeQuery = true)
    int hello(@Param("id") UUID id, @Param("tokenHash") String tokenHash, @Param("now") Instant now);

    /** Returns the id of the one row it claimed, or null when none was eligible or another claim won. */
    @Query(value = """
            update agent_session
               set state = 'busy', bound_node_execution_id = :execId, work = cast(:work as jsonb),
                   work_acknowledged = false, work_secret_hash = null, idle_since = null
             where id = (select id from agent_session
                          where workflow_run_id = :runId and launch_spec = :launchSpec and hello = true
                            and state in ('cleaning', 'idle') and last_seen_at >= :freshAfter
                          order by (state = 'idle') desc, last_seen_at desc
                          limit 1 for update skip locked)
               and state in ('cleaning', 'idle')
            returning id
            """, nativeQuery = true)
    UUID claim(
            @Param("runId") UUID runId,
            @Param("launchSpec") String launchSpec,
            @Param("execId") UUID execId,
            @Param("work") String work,
            @Param("freshAfter") Instant freshAfter);

    // A first node arrives acknowledged with no secret hash; its loop records the hash once here.
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set work_acknowledged = true, work_secret_hash = :secretHash,"
                    + " last_seen_at = :now"
                    + " where id = :id and token_hash = :tokenHash and state = 'busy'"
                    + " and bound_node_execution_id = :execId"
                    + " and (work_acknowledged = false or work_secret_hash is null or work_secret_hash = :secretHash)",
            nativeQuery = true)
    int acknowledge(
            @Param("id") UUID id,
            @Param("tokenHash") String tokenHash,
            @Param("execId") UUID execId,
            @Param("secretHash") String secretHash,
            @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set state = :next, last_seen_at = :now,"
                    + " ended_at = case when :next = 'ended' then :now else ended_at end"
                    + " where id = :id and state = 'busy' and bound_node_execution_id = :execId",
            nativeQuery = true)
    int finished(
            @Param("id") UUID id, @Param("execId") UUID execId, @Param("next") String next, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set state = 'idle', idle_since = :now, last_seen_at = :now"
                    + " where id = :id and token_hash = :tokenHash and state = 'cleaning'",
            nativeQuery = true)
    int release(@Param("id") UUID id, @Param("tokenHash") String tokenHash, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set state = 'ended', ended_at = :now"
                    + " where id = :id and token_hash = :tokenHash and state <> 'ended'"
                    + " and not (state = 'busy' and work_acknowledged = false)",
            nativeQuery = true)
    int end(@Param("id") UUID id, @Param("tokenHash") String tokenHash, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set state = 'ended', ended_at = :now"
                    + " where state <> 'ended' and workflow_run_id = :runId and bound_node_execution_id = :execId"
                    + " and id = (select id from agent_session"
                    + " where workflow_run_id = :runId and bound_node_execution_id = :execId"
                    + " order by created_at desc limit 1)",
            nativeQuery = true)
    int endForExecution(@Param("runId") UUID runId, @Param("execId") UUID execId, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = "update agent_session set pod_name = :podName where id = :id", nativeQuery = true)
    int setPodName(@Param("id") UUID id, @Param("podName") String podName);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = "update agent_session set last_seen_at = :now where id = :id", nativeQuery = true)
    int touch(@Param("id") UUID id, @Param("now") Instant now);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(value = "update agent_session set deadline_at = :deadline where id = :id", nativeQuery = true)
    int moveDeadline(@Param("id") UUID id, @Param("deadline") Instant deadline);

    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
            value = "update agent_session set state = 'ended', ended_at = :now"
                    + " where id = :id and state = 'busy' and bound_node_execution_id = :execId"
                    + " and work_acknowledged = false",
            nativeQuery = true)
    int abandon(@Param("id") UUID id, @Param("execId") UUID execId, @Param("now") Instant now);

    /** True when a busy, acknowledged session of the run is bound to a live execution with this secret hash. */
    @Query(value = """
            select exists (
                select 1 from agent_session s
                  join node_execution ne on ne.id = s.bound_node_execution_id
                 where s.workflow_run_id = :runId and ne.workflow_run_id = :runId
                   and ne.id = :execId and ne.status::text in ('pending', 'running')
                   and s.state = 'busy' and s.work_acknowledged = true
                   and s.work_secret_hash = :secretHash)
            """, nativeQuery = true)
    boolean existsLiveNodeSecret(
            @Param("runId") UUID runId, @Param("execId") UUID execId, @Param("secretHash") String secretHash);
}
