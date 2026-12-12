package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.AgentSession;
import com.choruskube.core.repository.AgentSessionRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.LockSupport;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Rows are committed (no test transaction) because the race needs real concurrent connections. */
class AgentSessionServiceTest extends SharedContextTest {

    private static final String SPEC = "spec-a";
    private static final String TOKEN = "hash-1";

    @Autowired
    private AgentSessionService service;

    @Autowired
    private AgentSessionRepository repo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager txManager;

    private TransactionTemplate tx;
    private UUID templateId;
    private UUID runId;
    private UUID definitionId;

    @BeforeEach
    void seedRun() {
        tx = new TransactionTemplate(txManager);
        templateId = UUID.randomUUID();
        runId = UUID.randomUUID();
        jdbc.update(
                "insert into graph_template (id, name, graph_id) values (?, ?, ?)",
                templateId,
                "t-" + templateId,
                "g-" + templateId);
        jdbc.update("insert into workflow_run (id, graph_template_id) values (?, ?)", runId, templateId);
    }

    @AfterEach
    void cleanUp() {
        jdbc.update("delete from workflow_run where id = ?", runId);
        jdbc.update("delete from graph_template where id = ?", templateId);
        if (definitionId != null) {
            jdbc.update("delete from node_definition where id = ?", definitionId);
        }
    }

    /** A real execution of the seeded run, in {@code status}: the secret check reads its row. */
    private UUID seedExec(UUID run, String status) {
        if (definitionId == null) {
            definitionId = UUID.randomUUID();
            jdbc.update(
                    "insert into node_definition (id, name, executor_type) values (?, ?, 'script')",
                    definitionId,
                    "d-" + definitionId);
        }
        UUID nodeId = UUID.randomUUID();
        UUID exec = UUID.randomUUID();
        jdbc.update(
                "insert into template_node (id, graph_template_id, node_definition_id, label) values (?, ?, ?, 'n')",
                nodeId,
                templateId,
                definitionId);
        jdbc.update(
                "insert into node_execution (id, workflow_run_id, template_node_id, graph_version, status)"
                        + " values (?, ?, ?, 1, cast(? as node_execution_status))",
                exec,
                run,
                nodeId,
                status);
        return exec;
    }

    private void setStatus(UUID exec, String status) {
        jdbc.update("update node_execution set status = cast(? as node_execution_status) where id = ?", status, exec);
    }

    private UUID idleSession() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        assertThat(service.hello(id, TOKEN)).isTrue();
        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), true);
        assertThat(service.release(id, TOKEN)).isTrue();
        return id;
    }

    private String state(UUID id) {
        return service.find(id).orElseThrow().getState();
    }

    /** A session that served its first node and is cleaning up, its hello said. */
    private UUID cleaningSession(String tokenHash) {
        UUID id = service.create(
                runId, SPEC, tokenHash, UUID.randomUUID(), Instant.now().plusSeconds(600));
        assertThat(service.hello(id, tokenHash)).isTrue();
        assertThat(service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), true))
                .isTrue();
        return id;
    }

    /**
     * Claims {@code id} for {@code exec} in a transaction, starts {@code move} on another connection
     * once the claim holds the row, and returns once {@code move} waits on that row's lock. The claim
     * then commits, or rolls back when {@code commit} is false; the result is {@code move}'s.
     */
    private <T> T whileClaimHoldsTheRow(UUID id, UUID exec, boolean commit, Callable<T> move) throws Exception {
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<T> moved = tx.execute(status -> {
                assertThat(service.claim(runId, SPEC, exec, "{}")).contains(id);
                Future<T> f = pool.submit(move);
                awaitAnotherStatementWaitingOnALock();
                if (!commit) {
                    status.setRollbackOnly();
                }
                return f;
            });
            return moved.get(10, TimeUnit.SECONDS);
        } finally {
            pool.shutdownNow();
        }
    }

    /**
     * Runs on the claim's own connection, so it waits for a lock this transaction holds. pg_locks is
     * read live; pg_stat_activity would not do, as a transaction sees one snapshot of it throughout.
     */
    private void awaitAnotherStatementWaitingOnALock() {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
        while (jdbc.queryForObject(
                        "select count(*) from pg_locks where not granted"
                                + " and pg_backend_pid() = any(pg_blocking_pids(pid))",
                        Integer.class)
                == 0) {
            if (System.nanoTime() > deadline) {
                throw new AssertionError("no statement waited on the row the claim holds");
            }
            LockSupport.parkNanos(TimeUnit.MILLISECONDS.toNanos(10));
        }
    }

    @Test
    void create_thenClaim_requiresHello() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        UUID exec = service.find(id).orElseThrow().getBoundNodeExecutionId();
        service.finished(id, exec, true);

        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();

        service.hello(id, TOKEN);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).contains(id);
    }

    @Test
    void claim_matchesLaunchSpecOnly() {
        UUID id = idleSession();
        assertThat(service.claim(runId, "spec-b", UUID.randomUUID(), "{}")).isEmpty();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).contains(id);
    }

    @Test
    void claim_skipsStaleSession_untilThePodIsHeardFromAgain() {
        UUID id = idleSession();
        jdbc.update(
                "update agent_session set last_seen_at = ? where id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(61)),
                id);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();

        assertThat(service.touch(id)).isTrue();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).contains(id);
    }

    /** Freshness is judged by the service's own clock, the one every other move is stamped with. */
    @Test
    void claim_judgesFreshnessByTheServiceClock() {
        idleSession();
        AgentSessionService twoMinutesLater = new AgentSessionService(
                repo, runRepo, execRepo, Clock.offset(Clock.systemUTC(), Duration.ofMinutes(2)));

        assertThat(twoMinutesLater.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isPresent();
    }

    @Test
    void claim_takesCleaningSession() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        service.hello(id, TOKEN);
        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), true);
        jdbc.update(
                "update agent_session set last_seen_at = ? where id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(10)),
                id);
        UUID next = UUID.randomUUID();

        assertThat(service.claim(runId, SPEC, next, "{\"k\":1}")).contains(id);

        var s = service.find(id).orElseThrow();
        assertThat(s.getState()).isEqualTo("busy");
        assertThat(s.isWorkAcknowledged()).isFalse();
        assertThat(s.getBoundNodeExecutionId()).isEqualTo(next);
        assertThat(s.getWork()).contains("\"k\"");
        assertThat(service.findByExecution(runId, next)).isPresent();
    }

    @Test
    void claim_whileEndHoldsRowUncommitted_skipsIt_thenRowIsEnded() throws Exception {
        UUID id = idleSession();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            tx.executeWithoutResult(status -> {
                assertThat(service.end(id, TOKEN)).isTrue();
                try {
                    assertThat(pool.submit(() -> service.claim(runId, SPEC, UUID.randomUUID(), "{}"))
                                    .get(10, TimeUnit.SECONDS))
                            .isEmpty();
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            });
        } finally {
            pool.shutdownNow();
        }
        assertThat(state(id)).isEqualTo("ended");
    }

    /** Two Workers claiming at once: the second skips the row the first holds, and never waits on it. */
    @Test
    void claim_whileAnotherClaimHoldsTheRow_skipsIt_andTakesItIfThatClaimRollsBack() throws Exception {
        UUID id = idleSession();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            tx.executeWithoutResult(status -> {
                assertThat(service.claim(runId, SPEC, first, "{}")).contains(id);
                try {
                    assertThat(pool.submit(() -> service.claim(runId, SPEC, second, "{}"))
                                    .get(10, TimeUnit.SECONDS))
                            .isEmpty();
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
                status.setRollbackOnly();
            });
        } finally {
            pool.shutdownNow();
        }

        assertThat(service.claim(runId, SPEC, second, "{}")).contains(id);
        assertThat(service.find(id).orElseThrow().getBoundNodeExecutionId()).isEqualTo(second);
    }

    @Test
    void end_whileClaimHoldsRowUncommitted_blocks_thenLosesAndRowIsBusy() throws Exception {
        UUID id = idleSession();

        assertThat(whileClaimHoldsTheRow(id, UUID.randomUUID(), true, () -> service.end(id, TOKEN)))
                .isFalse();

        assertThat(state(id)).isEqualTo("busy");
    }

    /** The control for the test above: the end loses only because the claim committed. */
    @Test
    void end_whileClaimHoldsRowUncommitted_blocks_thenWinsIfTheClaimRollsBack() throws Exception {
        UUID id = idleSession();

        assertThat(whileClaimHoldsTheRow(id, UUID.randomUUID(), false, () -> service.end(id, TOKEN)))
                .isTrue();

        assertThat(state(id)).isEqualTo("ended");
    }

    @Test
    void endForExecution_whileClaimRebindsRowUncommitted_losesAndRowStaysBoundToTheClaim() throws Exception {
        UUID id = idleSession();
        UUID execA = service.find(id).orElseThrow().getBoundNodeExecutionId();
        UUID execB = UUID.randomUUID();

        assertThat(whileClaimHoldsTheRow(id, execB, true, () -> service.endForExecution(runId, execA)))
                .isFalse();

        var s = service.find(id).orElseThrow();
        assertThat(s.getState()).isEqualTo("busy");
        assertThat(s.getBoundNodeExecutionId()).isEqualTo(execB);
    }

    /** The control for the test above: the end loses only because the claim rebound the row. */
    @Test
    void endForExecution_whileClaimRebindsRowUncommitted_winsIfTheClaimRollsBack() throws Exception {
        UUID id = idleSession();
        UUID execA = service.find(id).orElseThrow().getBoundNodeExecutionId();

        assertThat(whileClaimHoldsTheRow(id, UUID.randomUUID(), false, () -> service.endForExecution(runId, execA)))
                .isTrue();

        var s = service.find(id).orElseThrow();
        assertThat(s.getState()).isEqualTo("ended");
        assertThat(s.getBoundNodeExecutionId()).isEqualTo(execA);
    }

    @Test
    void claim_clearsTheEarlierNodesSecretHash() {
        UUID id = idleSession();
        UUID first = UUID.randomUUID();
        service.claim(runId, SPEC, first, "{}");
        assertThat(service.acknowledge(id, TOKEN, first, "hash-first")).isTrue();
        service.finished(id, first, true);
        service.release(id, TOKEN);

        service.claim(runId, SPEC, UUID.randomUUID(), "{}");

        assertThat(service.find(id).orElseThrow().getWorkSecretHash()).isNull();
    }

    @Test
    void acknowledge_forAnotherExecution_isRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");

        assertThat(service.acknowledge(id, TOKEN, UUID.randomUUID(), "sh")).isFalse();
        assertThat(service.find(id).orElseThrow().isWorkAcknowledged()).isFalse();
        assertThat(service.acknowledge(id, TOKEN, next, "sh")).isTrue();
        assertThat(service.find(id).orElseThrow().getWorkSecretHash()).isEqualTo("sh");
    }

    @Test
    void acknowledge_repeatWithSameHashSucceeds_differentHashIsRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");

        assertThat(service.acknowledge(id, TOKEN, next, "sh-1")).isTrue();
        assertThat(service.acknowledge(id, TOKEN, next, "sh-1")).isTrue();
        assertThat(service.acknowledge(id, TOKEN, next, "sh-2")).isFalse();
        assertThat(service.find(id).orElseThrow().getWorkSecretHash()).isEqualTo("sh-1");
    }

    @Test
    void acknowledge_firstNode_recordsItsSecretOnce() {
        UUID first = UUID.randomUUID();
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));

        assertThat(service.acknowledge(id, TOKEN, first, "h1")).isTrue();
        assertThat(service.acknowledge(id, TOKEN, first, "h1")).isTrue();
        assertThat(service.acknowledge(id, TOKEN, first, "h2")).isFalse();

        var s = service.find(id).orElseThrow();
        assertThat(s.getWorkSecretHash()).isEqualTo("h1");
        assertThat(s.getState()).isEqualTo("busy");
        assertThat(s.isHello()).isFalse();
    }

    @Test
    void acknowledge_firstNode_doesNotMakeThePodClaimable() {
        UUID first = UUID.randomUUID();
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        assertThat(service.acknowledge(id, TOKEN, first, "h1")).isTrue();
        service.finished(id, first, true);

        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();
    }

    @Test
    void claim_prefersIdleOverCleaning() {
        UUID cleaning = service.create(
                runId, SPEC, "hash-c", UUID.randomUUID(), Instant.now().plusSeconds(600));
        service.hello(cleaning, "hash-c");
        service.finished(cleaning, service.find(cleaning).orElseThrow().getBoundNodeExecutionId(), true);
        UUID idle = idleSession();
        // The cleaning row is the more recently seen one, so only the state ordering can pick idle.
        jdbc.update(
                "update agent_session set last_seen_at = ? where id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(20)),
                idle);

        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).contains(idle);
    }

    @Test
    void end_fromCleaningAfterLostRelease_succeeds() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), true);

        assertThat(service.end(id, "other")).isFalse();
        assertThat(service.end(id, TOKEN)).isTrue();
        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.end(id, TOKEN)).isFalse();
    }

    @Test
    void end_withWorkWaiting_isRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");

        assertThat(service.end(id, TOKEN)).isFalse();
        assertThat(state(id)).isEqualTo("busy");
        service.acknowledge(id, TOKEN, next, "sh");
        assertThat(service.end(id, TOKEN)).isTrue();
    }

    /** A failed handover leaves an older row bound to the node; only the newest, its relaunch, is ended. */
    @Test
    void endForExecution_endsOnlyTheNewestSessionBoundToTheExecution() {
        UUID exec = UUID.randomUUID();
        UUID older = service.create(runId, SPEC, TOKEN, exec, Instant.now().plusSeconds(600));
        jdbc.update("update agent_session set created_at = now() - interval '1 minute' where id = ?", older);
        UUID newer = service.create(runId, SPEC, "hash-2", exec, Instant.now().plusSeconds(600));

        assertThat(service.endForExecution(runId, exec)).isTrue();
        assertThat(state(newer)).isEqualTo("ended");
        assertThat(state(older)).isEqualTo("busy");
        assertThat(service.endForExecution(runId, exec))
                .as("the newest is ended, and an older row is never ended in its place")
                .isFalse();
        assertThat(state(older)).isEqualTo("busy");
    }

    @Test
    void endForExecution_endsNewestSessionOfThatRunOnly() {
        UUID exec = UUID.randomUUID();
        UUID id = service.create(runId, SPEC, TOKEN, exec, Instant.now().plusSeconds(600));

        assertThat(service.endForExecution(UUID.randomUUID(), exec)).isFalse();
        assertThat(state(id)).isEqualTo("busy");
        assertThat(service.endForExecution(runId, exec)).isTrue();
        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.endForExecution(runId, exec)).isFalse();
        assertThat(service.endForExecution(runId, UUID.randomUUID())).isFalse();
    }

    @Test
    void setPodName_isStored() {
        UUID id = idleSession();
        assertThat(service.setPodName(id, "pod-1")).isTrue();
        assertThat(service.find(id).orElseThrow().getPodName()).isEqualTo("pod-1");
    }

    /** Only the guarded updates move a session: a change to a loaded entity never reaches the row. */
    @Test
    void aChangedEntity_isNotWrittenBack() {
        UUID id = idleSession();

        tx.executeWithoutResult(status -> {
            AgentSession loaded = repo.findById(id).orElseThrow();
            ReflectionTestUtils.setField(loaded, "state", "busy");
            assertThat(loaded.getState())
                    .as("the managed entity itself changed")
                    .isEqualTo("busy");
            repo.flush();
        });

        assertThat(state(id)).isEqualTo("idle");
    }

    @Test
    void unguardedWrites_reportWhetherTheyApplied() {
        UUID id = idleSession();
        UUID missing = UUID.randomUUID();
        Instant deadline = Instant.now().plusSeconds(60);

        assertThat(service.touch(id)).isTrue();
        assertThat(service.moveDeadline(id, deadline)).isTrue();
        assertThat(service.touch(missing)).isFalse();
        assertThat(service.moveDeadline(missing, deadline)).isFalse();
        assertThat(service.setPodName(missing, "pod-1")).isFalse();
    }

    @Test
    void finished_reportsWhetherTheSessionServedTheExecution() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        UUID exec = service.find(id).orElseThrow().getBoundNodeExecutionId();

        assertThat(service.finished(id, UUID.randomUUID(), true)).isFalse();
        assertThat(service.finished(id, exec, true)).isTrue();
        assertThat(service.finished(id, exec, true)).isFalse();
    }

    @Test
    void finished_failure_endsSession() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        service.hello(id, TOKEN);
        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), false);

        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.find(id).orElseThrow().getEndedAt()).isNotNull();
        UUID sibling = cleaningSession("hash-sibling");
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}"))
                .as("a claim takes the run's healthy pod")
                .contains(sibling);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}"))
                .as("the ended pod is never claimed")
                .isEmpty();
    }

    @Test
    void release_onlyFromCleaning() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        assertThat(service.release(id, TOKEN)).isFalse();
        assertThat(state(id)).isEqualTo("busy");

        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), true);
        assertThat(service.release(id, TOKEN)).isTrue();
        assertThat(state(id)).isEqualTo("idle");
        assertThat(service.find(id).orElseThrow().getIdleSince()).isNotNull();
        assertThat(service.release(id, TOKEN)).isFalse();
    }

    @Test
    void acknowledge_wrongToken_isRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");

        assertThat(service.acknowledge(id, "other", next, "sh")).isFalse();
        assertThat(service.find(id).orElseThrow().isWorkAcknowledged()).isFalse();
        assertThat(service.acknowledge(id, TOKEN, next, "sh")).isTrue();
        assertThat(service.find(id).orElseThrow().isWorkAcknowledged()).isTrue();
        assertThat(service.find(id).orElseThrow().getWorkSecretHash()).isEqualTo("sh");
    }

    @Test
    void hello_wrongToken_isRefused_andRunFinishedFollowsStatus() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plus(1, ChronoUnit.HOURS));
        assertThat(service.hello(id, "nope")).isFalse();
        assertThat(service.find(id).orElseThrow().isHello()).isFalse();
        assertThat(service.hello(id, TOKEN)).isTrue();
        assertThat(service.find(id).orElseThrow().isHello()).isTrue();
        assertThat(service.runFinished(runId)).isFalse();
        jdbc.update("update workflow_run set status = 'completed' where id = ?", runId);
        assertThat(service.runFinished(runId)).isTrue();
    }

    @Test
    void runFinished_softDeletedRun_isFinished() {
        assertThat(service.runFinished(runId)).isFalse();
        jdbc.update("update workflow_run set deleted_at = now() where id = ?", runId);
        assertThat(service.runFinished(runId)).isTrue();
    }

    /** A pod whose run is gone has nothing left to serve. */
    @Test
    void runFinished_missingRun_isFinished() {
        assertThat(service.runFinished(runId)).isFalse();
        assertThat(service.runFinished(UUID.randomUUID())).isTrue();
    }

    @Test
    void findByExecution_twoRowsBound_returnsNewest() {
        UUID exec = UUID.randomUUID();
        UUID older = service.create(runId, SPEC, TOKEN, exec, Instant.now().plusSeconds(600));
        jdbc.update("update agent_session set created_at = now() - interval '1 minute' where id = ?", older);
        UUID newer = service.create(runId, SPEC, "hash-2", exec, Instant.now().plusSeconds(600));

        assertThat(service.findByExecution(runId, exec)).map(s -> s.getId()).contains(newer);
        assertThat(service.findByExecution(UUID.randomUUID(), exec)).isEmpty();
    }

    @Test
    void abandon_unacknowledgedHandover_endsSession() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");

        assertThat(service.abandon(id, UUID.randomUUID()))
                .as("another node's handover")
                .isFalse();
        assertThat(state(id)).isEqualTo("busy");
        assertThat(service.abandon(id, next)).isTrue();
        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.find(id).orElseThrow().getEndedAt()).isNotNull();
        UUID sibling = cleaningSession("hash-sibling");
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}"))
                .as("a claim takes the run's healthy pod")
                .contains(sibling);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}"))
                .as("the abandoned pod is never claimed")
                .isEmpty();
    }

    @Test
    void abandon_afterAcknowledge_isRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}");
        service.acknowledge(id, TOKEN, next, "sh");

        assertThat(service.abandon(id, next)).isFalse();
        assertThat(state(id)).isEqualTo("busy");
    }

    @Test
    void nodeSecretValid_onlyForTheBusyAcknowledgedSessionBoundToTheNode() {
        UUID first = seedExec(runId, "running");
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        assertThat(service.acknowledge(id, TOKEN, first, "h1")).isTrue();

        assertThat(service.nodeSecretValid(runId, first, "h1")).isTrue();
        assertThat(service.nodeSecretValid(runId, first, "h2")).isFalse();
        assertThat(service.nodeSecretValid(UUID.randomUUID(), first, "h1")).isFalse();
    }

    @Test
    void nodeSecretValid_falseOnceTheNodeFinishes() {
        UUID first = seedExec(runId, "running");
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        service.acknowledge(id, TOKEN, first, "h1");
        assertThat(service.finished(id, first, true)).isTrue();

        assertThat(service.nodeSecretValid(runId, first, "h1")).isFalse();
    }

    @Test
    void nodeSecretValid_falseForTheEarlierNodeAndForAnUnacknowledgedClaim() {
        UUID first = seedExec(runId, "running");
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        service.acknowledge(id, TOKEN, first, "h1");
        service.hello(id, TOKEN);
        service.finished(id, first, true);
        service.release(id, TOKEN);
        UUID next = seedExec(runId, "running");
        assertThat(service.claim(runId, SPEC, next, "{}")).contains(id);

        assertThat(service.nodeSecretValid(runId, first, "h1")).isFalse();
        assertThat(service.nodeSecretValid(runId, next, "h2")).isFalse();
        assertThat(service.acknowledge(id, TOKEN, next, "h2")).isTrue();
        assertThat(service.nodeSecretValid(runId, next, "h2")).isTrue();
        assertThat(service.nodeSecretValid(runId, first, "h2"))
                .as("one node's secret is no other live node's")
                .isFalse();
    }

    @Test
    void nodeSecretValid_falseForAnEndedSessionEvenWithTheHash() {
        UUID first = seedExec(runId, "running");
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        service.hello(id, TOKEN);
        service.finished(id, first, true);
        service.release(id, TOKEN);
        UUID next = seedExec(runId, "running");
        service.claim(runId, SPEC, next, "{}");
        service.acknowledge(id, TOKEN, next, "h2");
        assertThat(service.nodeSecretValid(runId, next, "h2")).isTrue();

        assertThat(service.end(id, TOKEN)).isTrue();

        assertThat(service.nodeSecretValid(runId, next, "h2")).isFalse();
    }

    @Test
    void nodeSecretValid_falseWhenTheExecutionIsNoLongerLive() {
        UUID first = seedExec(runId, "running");
        UUID id = service.create(runId, SPEC, TOKEN, first, Instant.now().plusSeconds(600));
        service.acknowledge(id, TOKEN, first, "h1");
        assertThat(service.nodeSecretValid(runId, first, "h1")).isTrue();

        for (String status : new String[] {"completed", "awaiting_human", "finalizing", "paused"}) {
            setStatus(first, status);
            assertThat(service.nodeSecretValid(runId, first, "h1")).as(status).isFalse();
        }
        setStatus(first, "pending");
        assertThat(service.nodeSecretValid(runId, first, "h1")).isTrue();
    }

    @Test
    void nodeSecretValid_acceptsTheHashRecordedOnALiveExecution() {
        UUID exec = seedExec(runId, "running");
        jdbc.update("update node_execution set job_secret_hash = 'h' where id = ?", exec);

        assertThat(service.nodeSecretValid(runId, exec, "h")).isTrue();
        assertThat(service.nodeSecretValid(runId, exec, "other")).isFalse();
        assertThat(service.nodeSecretValid(UUID.randomUUID(), exec, "h")).isFalse();
        setStatus(exec, "completed");
        assertThat(service.nodeSecretValid(runId, exec, "h")).isFalse();
    }

    @Test
    void nodeSecretValid_nullOrBlankHashIsNeverValid() {
        UUID exec = seedExec(runId, "running");

        assertThat(service.nodeSecretValid(runId, exec, null)).isFalse();
        assertThat(service.nodeSecretValid(runId, exec, " ")).isFalse();
    }
}
