package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;

/** Rows are committed (no test transaction) because the race needs real concurrent connections. */
class AgentSessionServiceTest extends SharedContextTest {

    private static final String SPEC = "spec-a";
    private static final String TOKEN = "hash-1";

    @Autowired
    private AgentSessionService service;

    @Autowired
    private JdbcTemplate jdbc;

    private UUID templateId;
    private UUID runId;

    @BeforeEach
    void seedRun() {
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

        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now()))
                .isEmpty();

        service.hello(id, TOKEN);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now()))
                .contains(id);
    }

    @Test
    void claim_matchesLaunchSpecOnly() {
        idleSession();
        assertThat(service.claim(runId, "spec-b", UUID.randomUUID(), "{}", Instant.now()))
                .isEmpty();
    }

    @Test
    void claim_skipsStaleSession() {
        UUID id = idleSession();
        jdbc.update(
                "update agent_session set last_seen_at = ? where id = ?",
                java.sql.Timestamp.from(Instant.now().minusSeconds(61)),
                id);
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now()))
                .isEmpty();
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

        assertThat(service.claim(runId, SPEC, next, "{\"k\":1}", Instant.now())).contains(id);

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
                CountDownLatch go = new CountDownLatch(1);
                Callable<Boolean> end = () -> {
                    go.await();
                    return service.end(id, TOKEN);
                };
                Callable<Boolean> claim = () -> {
                    go.await();
                    return service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now())
                            .isPresent();
                };
                List<Future<Boolean>> results = new ArrayList<>();
                results.add(pool.submit(end));
                results.add(pool.submit(claim));
                go.countDown();
                int wins = 0;
                for (Future<Boolean> f : results) {
                    if (f.get()) wins++;
                }
                assertThat(wins).as("iteration %d", i).isEqualTo(1);
                // Park the row so the next iteration's claim cannot pick this one up again.
                service.endForExecution(service.find(id).orElseThrow().getBoundNodeExecutionId());
                jdbc.update("update agent_session set state = 'ended' where id = ?", id);
            }
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void finished_failure_endsSession() {
        UUID id = service.create(
                runId, SPEC, TOKEN, UUID.randomUUID(), Instant.now().plusSeconds(600));
        service.hello(id, TOKEN);
        service.finished(id, service.find(id).orElseThrow().getBoundNodeExecutionId(), false);

        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.find(id).orElseThrow().getEndedAt()).isNotNull();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now()))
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
        service.claim(runId, SPEC, next, "{}", Instant.now());

        assertThat(service.acknowledge(id, "other", next)).isFalse();
        assertThat(service.find(id).orElseThrow().isWorkAcknowledged()).isFalse();
        assertThat(service.acknowledge(id, TOKEN, next)).isTrue();
        assertThat(service.find(id).orElseThrow().isWorkAcknowledged()).isTrue();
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
        service.claim(runId, SPEC, next, "{}", Instant.now());

        assertThat(service.abandon(id, next)).isTrue();
        assertThat(state(id)).isEqualTo("ended");
        assertThat(service.find(id).orElseThrow().getEndedAt()).isNotNull();
        assertThat(service.claim(runId, SPEC, UUID.randomUUID(), "{}", Instant.now()))
                .isEmpty();
    }

    @Test
    void abandon_afterAcknowledge_isRefused() {
        UUID id = idleSession();
        UUID next = UUID.randomUUID();
        service.claim(runId, SPEC, next, "{}", Instant.now());
        service.acknowledge(id, TOKEN, next);

        assertThat(service.abandon(id, next)).isFalse();
        assertThat(state(id)).isEqualTo("busy");
    }
}
