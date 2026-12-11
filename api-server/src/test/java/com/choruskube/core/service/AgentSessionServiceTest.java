package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.AgentSession;
import com.choruskube.core.repository.AgentSessionRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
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
    private JdbcTemplate jdbc;

    @Autowired
    private PlatformTransactionManager txManager;

    private TransactionTemplate tx;
    private UUID templateId;
    private UUID runId;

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
        idleSession();
        assertThat(service.claim(runId, "spec-b", UUID.randomUUID(), "{}")).isEmpty();
    }

    @Test
    void claim_skipsStaleSession() {
        UUID id = idleSession();
        jdbc.update(
                "update agent_session set last_seen_at = ? where id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(61)),
                id);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();
    }

    /** Freshness is judged by the service's own clock, the one every other move is stamped with. */
    @Test
    void claim_judgesFreshnessByTheServiceClock() {
        idleSession();
        AgentSessionService twoMinutesLater =
                new AgentSessionService(repo, runRepo, Clock.offset(Clock.systemUTC(), Duration.ofMinutes(2)));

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
    void claimAndEnd_race_exactlyOneWins() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            for (int i = 0; i < 50; i++) {
                UUID id = idleSession();
                CyclicBarrier ready = new CyclicBarrier(2);
                Callable<Boolean> end = () -> {
                    ready.await();
                    return service.end(id, TOKEN);
                };
                Callable<Boolean> claim = () -> {
                    ready.await();
                    return service.claim(runId, SPEC, UUID.randomUUID(), "{}").isPresent();
                };
                List<Future<Boolean>> results = List.of(pool.submit(end), pool.submit(claim));
                int wins = 0;
                for (Future<Boolean> f : results) {
                    if (f.get()) wins++;
                }
                assertThat(wins).as("iteration %d", i).isEqualTo(1);
                // Park the row so the next iteration's claim cannot pick this one up again.
                jdbc.update("update agent_session set state = 'ended' where id = ?", id);
            }
        } finally {
            pool.shutdownNow();
        }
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

    @Test
    void end_whileClaimHoldsRowUncommitted_blocks_thenLosesAndRowIsBusy() throws Exception {
        UUID id = idleSession();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> end = tx.execute(status -> {
                assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).contains(id);
                Future<Boolean> f = pool.submit(() -> service.end(id, TOKEN));
                assertThatThrownBy(() -> f.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                return f;
            });
            assertThat(end.get(10, TimeUnit.SECONDS)).isFalse();
        } finally {
            pool.shutdownNow();
        }
        assertThat(state(id)).isEqualTo("busy");
    }

    @Test
    void endForExecution_whileClaimRebindsRowUncommitted_losesAndRowStaysBoundToTheClaim() throws Exception {
        UUID id = idleSession();
        UUID execA = service.find(id).orElseThrow().getBoundNodeExecutionId();
        UUID execB = UUID.randomUUID();
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Boolean> end = tx.execute(status -> {
                assertThat(service.claim(runId, SPEC, execB, "{}")).contains(id);
                Future<Boolean> f = pool.submit(() -> service.endForExecution(runId, execA));
                assertThatThrownBy(() -> f.get(500, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                return f;
            });
            assertThat(end.get(10, TimeUnit.SECONDS)).isFalse();
        } finally {
            pool.shutdownNow();
        }
        var s = service.find(id).orElseThrow();
        assertThat(s.getState()).isEqualTo("busy");
        assertThat(s.getBoundNodeExecutionId()).isEqualTo(execB);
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
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();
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

        assertThat(service.abandon(id, next)).isTrue();
        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.find(id).orElseThrow().getEndedAt()).isNotNull();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}")).isEmpty();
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
}
