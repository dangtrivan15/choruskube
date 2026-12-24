package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.service.GateDecisionUpdateSender.Decided;
import com.choruskube.core.service.GateDecisionUpdateSender.Outcome;
import com.choruskube.core.service.GateDecisionUpdateSender.Update;
import io.grpc.Status;
import io.temporal.api.common.v1.WorkflowExecution;
import io.temporal.api.enums.v1.RetryState;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowNotFoundException;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateException;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.client.WorkflowUpdateStage;
import io.temporal.client.WorkflowUpdateTimeoutOrCancelledException;
import io.temporal.failure.ActivityFailure;
import io.temporal.failure.ApplicationFailure;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * Drives {@link GateDecisionUpdateSender} with the exceptions the Temporal SDK actually raises, so a
 * change to how one is read shows here rather than as a reviewer told to decide a dead run again.
 */
class GateDecisionUpdateSenderTest {

    private static final String NAMESPACE = "team-namespace";
    private static final String EXTERNAL_RUN_ID = "choruskube-run-test";
    private static final String UPDATE_ID = UUID.randomUUID() + "/click-1";
    private static final WorkflowExecution EXECUTION =
            WorkflowExecution.newBuilder().setWorkflowId(EXTERNAL_RUN_ID).build();

    private WorkflowClientRegistry registry;
    private WorkflowStub stub;
    private WorkflowUpdateHandle<Decided> handle;
    private GateDecisionUpdateSender sender;
    private WorkflowRun run;
    private Update update;

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setUp() {
        registry = mock(WorkflowClientRegistry.class);
        WorkflowClient client = mock(WorkflowClient.class);
        stub = mock(WorkflowStub.class);
        handle = mock(WorkflowUpdateHandle.class);
        when(registry.clientFor(NAMESPACE)).thenReturn(client);
        when(client.newUntypedWorkflowStub(EXTERNAL_RUN_ID)).thenReturn(stub);
        doReturn(handle).when(stub).startUpdate(any(UpdateOptions.class), any());
        sender = new GateDecisionUpdateSender(registry);

        run = new WorkflowRun();
        run.setTemporalNamespace(NAMESPACE);
        run.setExternalRunId(EXTERNAL_RUN_ID);
        update = new Update(
                UUID.randomUUID().toString(),
                "approved",
                null,
                null,
                null,
                null,
                null,
                Instant.now().plusSeconds(10).toString());
    }

    private Outcome send() {
        return sender.send(
                run,
                UPDATE_ID,
                update,
                Instant.now().plusSeconds(5),
                Instant.now().plusSeconds(30));
    }

    private void resultThrows(RuntimeException e) {
        when(handle.getResult(anyLong(), any(TimeUnit.class))).thenThrow(e);
    }

    private static WorkflowUpdateException updateFailed(Throwable cause) {
        return new WorkflowUpdateException(EXECUTION, UPDATE_ID, GateDecisionUpdateSender.UPDATE_NAME, cause);
    }

    private static ActivityFailure claimActivityFailed(Throwable cause) {
        return new ActivityFailure(
                "activity error",
                5,
                6,
                "ClaimGateDecision",
                "7",
                RetryState.RETRY_STATE_NON_RETRYABLE_FAILURE,
                "orchestrator",
                cause);
    }

    @Test
    void admittedAndClaimed_isCompleted_withTheClaimsAnswer() {
        Decided decided = new Decided(
                UPDATE_ID, "finalizing", "approved", UUID.randomUUID().toString());
        when(handle.getResult(anyLong(), any(TimeUnit.class))).thenReturn(decided);

        assertThat(send()).isEqualTo(new GateDecisionUpdateSender.Completed(decided));
    }

    @Test
    @SuppressWarnings("unchecked")
    void theUpdateGoesToTheRunsOwnNamespace_underItsIdAndName_waitingForAcceptance() {
        when(handle.getResult(anyLong(), any(TimeUnit.class)))
                .thenReturn(new Decided(UPDATE_ID, "decided", "approved", null));

        send();

        verify(registry).clientFor(NAMESPACE);
        ArgumentCaptor<UpdateOptions<Decided>> options = ArgumentCaptor.forClass(UpdateOptions.class);
        verify(stub).startUpdate(options.capture(), eq(update));
        assertThat(options.getValue().getUpdateName()).isEqualTo(GateDecisionUpdateSender.UPDATE_NAME);
        assertThat(options.getValue().getUpdateId()).isEqualTo(UPDATE_ID);
        assertThat(options.getValue().getWaitForStage()).isEqualTo(WorkflowUpdateStage.ACCEPTED);
    }

    @Test
    void runEndedWhileTheClaimWasPolled_bareNotFound_isWorkflowGone() {
        // LazyWorkflowUpdateHandleImpl rethrows a poll's StatusRuntimeException unwrapped.
        resultThrows(Status.NOT_FOUND
                .withDescription("workflow execution already completed")
                .asRuntimeException());

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.WorkflowGone.class);
    }

    @Test
    void runEndedBeforeTheSend_isWorkflowGone() {
        doThrow(new WorkflowNotFoundException(EXECUTION, "DAGExecutorWorkflow", Status.NOT_FOUND.asRuntimeException()))
                .when(stub)
                .startUpdate(any(UpdateOptions.class), any());

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.WorkflowGone.class);
    }

    @Test
    void runEndedWhileAcceptanceWasPolled_bareNotFound_isWorkflowGone() {
        doThrow(Status.NOT_FOUND.withDescription("workflow not found").asRuntimeException())
                .when(stub)
                .startUpdate(any(UpdateOptions.class), any());

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.WorkflowGone.class);
    }

    @Test
    void claimStillRunningWhenTheWaitEnds_isPending() {
        resultThrows(new WorkflowUpdateTimeoutOrCancelledException(
                EXECUTION,
                GateDecisionUpdateSender.UPDATE_NAME,
                UPDATE_ID,
                Status.DEADLINE_EXCEEDED.asRuntimeException()));

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.Pending.class);
    }

    @Test
    void neverAcceptedBeforeGivingUp_isNotAccepted() {
        doThrow(new WorkflowUpdateTimeoutOrCancelledException(
                        EXECUTION,
                        GateDecisionUpdateSender.UPDATE_NAME,
                        UPDATE_ID,
                        Status.DEADLINE_EXCEEDED.asRuntimeException()))
                .when(stub)
                .startUpdate(any(UpdateOptions.class), any());

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.NotAccepted.class);
    }

    @Test
    void handlerRefusedTheDecision_isRefused_withItsReason() {
        resultThrows(updateFailed(ApplicationFailure.newNonRetryableFailure(
                "human gate is already decided", GateDecisionUpdateSender.REFUSED_TYPE)));

        assertThat(send()).isEqualTo(new GateDecisionUpdateSender.Refused("human gate is already decided"));
    }

    @Test
    void apiRefusedTheClaim_isClaimRefused_withItsReason() {
        resultThrows(updateFailed(claimActivityFailed(ApplicationFailure.newNonRetryableFailure(
                "the gate is not awaiting a decision", GateDecisionUpdateSender.CLAIM_REFUSED_TYPE))));

        assertThat(send()).isEqualTo(new GateDecisionUpdateSender.ClaimRefused("the gate is not awaiting a decision"));
    }

    @Test
    void claimGaveUp_isFailed() {
        resultThrows(updateFailed(claimActivityFailed(ApplicationFailure.newFailure("connection refused", "Error"))));

        assertThat(send()).isInstanceOf(GateDecisionUpdateSender.Failed.class);
    }

    @Test
    void anUpdateAdmittedAfterTheReplyDeadline_waitsNoLongerForItsClaim() {
        when(handle.getResult(anyLong(), any(TimeUnit.class)))
                .thenReturn(new Decided(UPDATE_ID, "decided", "approved", null));

        sender.send(
                run,
                UPDATE_ID,
                update,
                Instant.now().plusSeconds(5),
                Instant.now().minusSeconds(1));

        verify(handle).getResult(1L, TimeUnit.MILLISECONDS);
    }

    @Test
    void theClaimWait_endsAtTheReplyDeadline_notAFullBudgetAfterAcceptance() {
        when(handle.getResult(anyLong(), any(TimeUnit.class)))
                .thenReturn(new Decided(UPDATE_ID, "decided", "approved", null));
        Instant replyBy = Instant.now().plusSeconds(20);

        sender.send(run, UPDATE_ID, update, Instant.now().plusSeconds(5), replyBy);

        ArgumentCaptor<Long> waited = ArgumentCaptor.forClass(Long.class);
        verify(handle).getResult(waited.capture(), eq(TimeUnit.MILLISECONDS));
        assertThat(waited.getValue()).isBetween(1L, Duration.ofSeconds(20).toMillis());
    }
}
