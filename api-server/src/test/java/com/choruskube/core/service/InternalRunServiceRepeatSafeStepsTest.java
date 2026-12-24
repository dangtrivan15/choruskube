package com.choruskube.core.service;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.dto.InternalCreateNodeExecutionRequest;
import com.choruskube.core.dto.InternalWriteLogRequest;
import com.choruskube.core.dto.NodeExecutionResponse;
import com.choruskube.core.model.ExecutionLog;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.observability.AuditSink;
import com.choruskube.core.observability.UsageSink;
import com.choruskube.core.repository.ExecutionLogRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Covers the repeat-safe gate steps {@link InternalRunService} owns here: idempotent node creation
 * and a log row that takes a caller-fixed id. Not class-level {@code @Transactional} — the race
 * cases need real commits visible across threads, which a rolled-back test transaction would hide.
 * Declares the same {@code @MockitoBean} combination and field names as {@link
 * GitRepoServiceTest}, so it shares that test's cached Spring context instead of booting its own.
 */
class InternalRunServiceRepeatSafeStepsTest extends SharedContextTest {

    @Autowired
    private InternalRunService internalRunService;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private ExecutionLogRepository logRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private PlatformTransactionManager txManager;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private AuditSink auditSink;

    @MockitoBean
    private UsageSink usageSink;

    private WorkflowRun run;
    private TemplateNode templateNode;

    @BeforeEach
    void setUp() {
        GraphTemplate template = new GraphTemplate();
        template.setName("Repeat Safe Steps Test Template");
        template.setGraphId("repeat-safe-steps-test-" + UUID.randomUUID());
        template.setVersion(1);
        template = graphTemplateRepo.save(template);

        NodeDefinition nodeDef = new NodeDefinition();
        nodeDef.setName("repeat-safe-steps-test-node-" + UUID.randomUUID());
        nodeDef.setExecutorType(ExecutorType.human);
        nodeDef.setSkills("[]");
        nodeDef.setInputSpec("{}");
        nodeDef.setOutputSpec("{}");
        nodeDef.setSecrets("[]");
        nodeDef = nodeDefRepo.save(nodeDef);

        templateNode = new TemplateNode();
        templateNode.setGraphTemplateId(template.getId());
        templateNode.setNodeDefinitionId(nodeDef.getId());
        templateNode.setLabel("final_approval");
        templateNode.setConfigOverrides("{}");
        templateNode.setEntrypoint(true);
        templateNode = templateNodeRepo.save(templateNode);

        run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run = runRepo.save(run);
    }

    private InternalCreateNodeExecutionRequest createReq(int iteration) {
        return new InternalCreateNodeExecutionRequest(templateNode.getId(), 1, iteration, "final_approval");
    }

    @Test
    void repeatCreate_answersTheSameRow_leavesOneRow_recordsUsageOnce() {
        NodeExecutionResponse first = internalRunService.createNodeExecution(run.getId(), createReq(1));
        NodeExecutionResponse second = internalRunService.createNodeExecution(run.getId(), createReq(1));

        assertThat(second.id()).isEqualTo(first.id());
        assertThat(execRepo.findByWorkflowRunId(run.getId())).hasSize(1);
        verify(usageSink).record(eq(UsageSink.EXECUTION_STARTED), eq("node_execution"), any(), isNull());
    }

    @Test
    void iterationZeroAndOne_countAsTheSameKey() {
        NodeExecutionResponse zero = internalRunService.createNodeExecution(run.getId(), createReq(0));
        NodeExecutionResponse one = internalRunService.createNodeExecution(run.getId(), createReq(1));

        assertThat(one.id()).isEqualTo(zero.id());
        assertThat(execRepo.findByWorkflowRunId(run.getId())).hasSize(1);
    }

    @Test
    void repeatAgainstANonPendingRow_failsAsToday_rowUnchanged() {
        NodeExecutionResponse first = internalRunService.createNodeExecution(run.getId(), createReq(1));
        NodeExecution exec = execRepo.findById(first.id()).orElseThrow();
        exec.setStatus(NodeExecutionStatus.running);
        execRepo.save(exec);

        assertThrows(
                DataIntegrityViolationException.class,
                () -> internalRunService.createNodeExecution(run.getId(), createReq(1)));

        assertThat(execRepo.findByWorkflowRunId(run.getId())).hasSize(1);
        assertThat(execRepo.findById(first.id()).orElseThrow().getStatus()).isEqualTo(NodeExecutionStatus.running);
    }

    @Test
    void concurrentCreates_bothAnswerTheSameRow_leaveOneRow() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            List<Future<NodeExecutionResponse>> futures = List.of(
                    pool.submit(() -> {
                        start.await();
                        return internalRunService.createNodeExecution(run.getId(), createReq(1));
                    }),
                    pool.submit(() -> {
                        start.await();
                        return internalRunService.createNodeExecution(run.getId(), createReq(1));
                    }));
            start.countDown();

            NodeExecutionResponse a = futures.get(0).get();
            NodeExecutionResponse b = futures.get(1).get();

            assertThat(a.id()).isEqualTo(b.id());
            assertThat(execRepo.findByWorkflowRunId(run.getId())).hasSize(1);
        } finally {
            pool.shutdown();
        }
    }

    /**
     * Forces the race-loss path the concurrent test only reaches by timing: a competing insert of
     * the same key holds its row uncommitted, so this call's repeat check misses it and its own
     * insert waits on the unique key until the competitor commits.
     */
    @Test
    void createLosingTheInsertRace_answersTheWinnersRow_recordsNoUsage() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch winnerInserted = new CountDownLatch(1);
        CountDownLatch commitWinner = new CountDownLatch(1);
        try {
            Future<UUID> winner = pool.submit(() -> new TransactionTemplate(txManager).execute(status -> {
                NodeExecution exec = new NodeExecution();
                exec.setWorkflowRunId(run.getId());
                exec.setTemplateNodeId(templateNode.getId());
                exec.setGraphVersion(1);
                exec.setIteration(1);
                exec.setLabel("final_approval");
                UUID id = execRepo.saveAndFlush(exec).getId();
                winnerInserted.countDown();
                try {
                    commitWinner.await(30, SECONDS);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return id;
            }));
            assertThat(winnerInserted.await(10, SECONDS)).isTrue();

            Future<NodeExecutionResponse> loser =
                    pool.submit(() -> internalRunService.createNodeExecution(run.getId(), createReq(1)));
            awaitAnInsertBlockedOnALock();
            commitWinner.countDown();

            assertThat(loser.get(10, SECONDS).id()).isEqualTo(winner.get(10, SECONDS));
            assertThat(execRepo.findByWorkflowRunId(run.getId())).hasSize(1);
            verify(usageSink, never()).record(any(), any(), any(), any());
        } finally {
            commitWinner.countDown();
            pool.shutdownNow();
        }
    }

    private void awaitAnInsertBlockedOnALock() throws InterruptedException {
        long deadline = System.nanoTime() + SECONDS.toNanos(10);
        while (System.nanoTime() < deadline) {
            Integer waiting = jdbc.queryForObject(
                    "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'"
                            + " AND query ILIKE 'insert into node_execution%'",
                    Integer.class);
            if (waiting != null && waiting > 0) {
                return;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("the losing insert never waited on the competitor's uncommitted row");
    }

    @Test
    void repeatWriteExecutionLog_withSameCallerId_leavesOneRow() {
        NodeExecutionResponse exec = internalRunService.createNodeExecution(run.getId(), createReq(1));
        UUID logId = UUID.randomUUID();

        internalRunService.writeExecutionLog(
                run.getId(), exec.id(), new InternalWriteLogRequest(logId, "info", "first"));
        internalRunService.writeExecutionLog(
                run.getId(), exec.id(), new InternalWriteLogRequest(logId, "info", "first"));

        List<ExecutionLog> logs = logRepo.findByNodeExecutionIdOrderByTimestampAsc(exec.id());
        assertThat(logs).hasSize(1);
        assertThat(logs.get(0).getId()).isEqualTo(logId);
    }

    @Test
    void writeExecutionLog_withNullId_insertsAFreshRowEveryCall() {
        NodeExecutionResponse exec = internalRunService.createNodeExecution(run.getId(), createReq(1));

        internalRunService.writeExecutionLog(run.getId(), exec.id(), new InternalWriteLogRequest(null, "info", "a"));
        internalRunService.writeExecutionLog(run.getId(), exec.id(), new InternalWriteLogRequest(null, "info", "a"));

        assertThat(logRepo.findByNodeExecutionIdOrderByTimestampAsc(exec.id())).hasSize(2);
    }
}
