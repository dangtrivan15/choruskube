package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.choruskube.core.config.GateDecisionProperties;
import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.dto.GateDecisionDtos.GateDecisionUpdateInput;
import com.choruskube.core.dto.SignalResponse;
import com.choruskube.core.exception.GateClaimConflictException;
import com.choruskube.core.exception.GateDecisionFailedException;
import com.choruskube.core.exception.GateDecisionNotRecordedException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.WorkflowRun;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import io.temporal.api.common.v1.WorkflowExecution;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowNotFoundException;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.client.WorkflowUpdateTimeoutOrCancelledException;
import io.temporal.failure.ApplicationFailure;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class GateDecisionUpdateServiceTest {

    private static final Instant NOW = Instant.parse("2026-11-29T10:00:00Z");
    private static final String NAMESPACE = "tenant-ns";

    private WorkflowClientRegistry registry;
    private WorkflowClient client;
    private WorkflowStub stub;

    @SuppressWarnings("unchecked")
    private WorkflowUpdateHandle<GateClaimResponse> handle = mock(WorkflowUpdateHandle.class);

    private GateDecisionProperties properties;
    private GateDecisionUpdateService service;
    private WorkflowRun run;
    private NodeExecution gate;

    @BeforeEach
    void setUp() {
        registry = mock(WorkflowClientRegistry.class);
        client = mock(WorkflowClient.class);
        stub = mock(WorkflowStub.class);
        when(registry.clientFor(NAMESPACE)).thenReturn(client);
        when(client.newUntypedWorkflowStub("choruskube-run-1")).thenReturn(stub);

        properties = new GateDecisionProperties();
        properties.setAcceptWindow(Duration.ofMillis(50));
        properties.setWorkflowTaskTimeout(Duration.ofMillis(50));
        properties.setClockMargin(Duration.ofMillis(20));
        properties.setCompletionBudget(Duration.ofMillis(100));
        properties.setMaxUpdateBytes(1024);

        // Mirrors the production ObjectMapper bean, which Spring Boot's Jackson auto-config
        // registers this module on by default (jackson-datatype-jsr310 is on the classpath).
        ObjectMapper objectMapper = new ObjectMapper().registerModule(new JavaTimeModule());
        service = new GateDecisionUpdateService(registry, properties, objectMapper, Clock.fixed(NOW, ZoneOffset.UTC));

        run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setTemporalNamespace(NAMESPACE);
        run.setExternalRunId("choruskube-run-1");

        gate = new NodeExecution();
        gate.setId(UUID.randomUUID());
    }

    private GateDecisionUpdateInput input() {
        return new GateDecisionUpdateInput(gate.getId().toString(), "approved", "fb", "{}", null, null, null);
    }

    @SuppressWarnings("unchecked")
    private void stubAccepted() {
        when(stub.startUpdate(any(UpdateOptions.class), any())).thenReturn(handle);
    }

    @Test
    void updateId_withClickKey_isDeterministic() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        service.deliver(run, gate, input(), "click-1", SignalResponse.SIGNALED, true);

        verify(stub).startUpdate(argThatOptionsHasUpdateId("gate-decision-" + gate.getId() + "-click-1"), any());
    }

    @Test
    void updateId_withoutClickKey_isRandomEachTime() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        service.deliver(run, gate, input(), null, SignalResponse.SIGNALED, true);
        service.deliver(run, gate, input(), null, SignalResponse.SIGNALED, true);

        org.mockito.ArgumentCaptor<UpdateOptions> captor = org.mockito.ArgumentCaptor.forClass(UpdateOptions.class);
        verify(stub, org.mockito.Mockito.times(2)).startUpdate(captor.capture(), any());
        assertThat(captor.getAllValues().get(0).getUpdateId())
                .isNotEqualTo(captor.getAllValues().get(1).getUpdateId());
        assertThat(captor.getAllValues().get(0).getUpdateId()).startsWith("gate-decision-" + gate.getId() + "-");
    }

    @Test
    void acceptBy_isNowPlusAcceptWindow() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        org.mockito.ArgumentCaptor<GateDecisionUpdateInput> captor =
                org.mockito.ArgumentCaptor.forClass(GateDecisionUpdateInput.class);
        service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true);
        verify(stub).startUpdate(any(UpdateOptions.class), captor.capture());

        assertThat(captor.getValue().acceptBy()).isEqualTo(NOW.plus(properties.getAcceptWindow()));
    }

    @Test
    void namespaceTargetedClient_usesTheRunsNamespace() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true);

        verify(registry).clientFor(NAMESPACE);
        verify(client).newUntypedWorkflowStub("choruskube-run-1");
    }

    @Test
    void overSizeBound_refusedBeforeAnyTemporalCall() {
        properties.setMaxUpdateBytes(10);

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(ValidationException.class);

        verify(registry, never()).clientFor(any());
        verify(stub, never()).startUpdate(any(UpdateOptions.class), any());
    }

    @Test
    void updateCompleted_returnsTheReplyBuiltLikeTheSignalPathWould() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        SignalResponse response = service.deliver(run, gate, input(), "k", SignalResponse.FINALIZING, true);

        assertThat(response).isEqualTo(new SignalResponse(SignalResponse.FINALIZING, null));
    }

    @Test
    void rerouted_carriesItsReason() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenReturn(new GateClaimResponse(null, "r", "{}"));

        SignalResponse response = service.deliver(run, gate, input(), "k", SignalResponse.REROUTED, "spec moved", true);

        assertThat(response).isEqualTo(new SignalResponse(SignalResponse.REROUTED, "spec moved"));
    }

    @Test
    void acceptedNotCompletedWithinBudget_stillAnswers200() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenThrow(new WorkflowUpdateTimeoutOrCancelledException(execution(), "upd-1", "gate-decision", null));

        SignalResponse response = service.deliver(run, gate, input(), "k", SignalResponse.FINALIZING, true);

        assertThat(response).isEqualTo(new SignalResponse(SignalResponse.FINALIZING, null));
    }

    @Test
    void waitForCompletionFalse_returnsAsSoonAsAccepted() {
        stubAccepted();

        SignalResponse response = service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, false);

        assertThat(response).isEqualTo(new SignalResponse(SignalResponse.SIGNALED, null));
        verify(handle, never()).getResult(anyLongTimeout(), any(TimeUnit.class));
    }

    @Test
    void gateNotWaiting_refusedWithFinalDecisionText() {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(ApplicationFailure.newFailure("not waiting", "GateNotWaiting"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateClaimConflictException.class)
                .hasMessageContaining("Cannot signal decision");
    }

    @Test
    void gateNotWaiting_onAnApprovalPath_refusedWithApprovalText() {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(ApplicationFailure.newFailure("not waiting", "GateNotWaiting"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.FINALIZING, true))
                .isInstanceOf(GateClaimConflictException.class)
                .hasMessageContaining("Cannot approve");
    }

    @Test
    void gateUnknown_refused409() {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(ApplicationFailure.newFailure("unknown", "GateUnknown"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateClaimConflictException.class);
    }

    @Test
    void gateDecisionExpired_atAcceptance_isNotRecorded503() {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(ApplicationFailure.newFailure("expired", "GateDecisionExpired"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateDecisionNotRecordedException.class);
    }

    @Test
    void gateDecisionExpired_atCompletion_isNotRecorded503() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenThrow(ApplicationFailure.newFailure("expired", "GateDecisionExpired"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateDecisionNotRecordedException.class);
    }

    @Test
    void workflowNotFound_mapsToConflict409() {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(new WorkflowNotFoundException(execution(), "DAGExecutorWorkflow", null));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateClaimConflictException.class);
    }

    @Test
    void workflowNotFound_atCompletion_mapsToConflict409() {
        // A run can end between acceptance and completion (e.g. cancelled mid-claim); this must
        // map identically to a decision sent to an already-ended run, not to a generic handler
        // failure.
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class)))
                .thenThrow(new WorkflowNotFoundException(execution(), "DAGExecutorWorkflow", null));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateClaimConflictException.class);
    }

    @Test
    void notAcceptedWithinBoundedWait_isNotRecorded503() {
        when(stub.startUpdate(any(UpdateOptions.class), any())).thenAnswer(inv -> {
            Thread.sleep(2000);
            return handle;
        });

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateDecisionNotRecordedException.class);
    }

    @Test
    void handlerFailure_isGateDecisionFailed500() {
        stubAccepted();
        when(handle.getResult(anyLongTimeout(), any(TimeUnit.class))).thenThrow(new RuntimeException("boom"));

        assertThatThrownBy(() -> service.deliver(run, gate, input(), "k", SignalResponse.SIGNALED, true))
                .isInstanceOf(GateDecisionFailedException.class);
    }

    private static WorkflowExecution execution() {
        return WorkflowExecution.newBuilder().setWorkflowId("choruskube-run-1").build();
    }

    private static long anyLongTimeout() {
        return org.mockito.ArgumentMatchers.anyLong();
    }

    private static UpdateOptions argThatOptionsHasUpdateId(String updateId) {
        return org.mockito.ArgumentMatchers.argThat(opts -> updateId.equals(((UpdateOptions<?>) opts).getUpdateId()));
    }
}
