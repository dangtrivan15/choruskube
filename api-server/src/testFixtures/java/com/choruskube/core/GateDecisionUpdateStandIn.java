package com.choruskube.core;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.choruskube.core.dto.GateDecisionDtos.GateClaimRequest;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.dto.GateDecisionDtos.GateDecisionUpdateInput;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.failure.ApplicationFailure;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;

/**
 * Stands in for the orchestrator's {@code gate-decision} Workflow Update handler in a test with no
 * real Temporal connection: installed on a mocked {@link WorkflowStub}, it intercepts {@code
 * startUpdate} and, instead of going to Temporal, POSTs the update's input straight to the real
 * claim route via {@link MockMvc} — exactly what the orchestrator's claim step does after Temporal
 * has durably accepted the update — and hands the claim's own answer back as the update's result.
 *
 * <p>Only {@code startUpdate} runs on the API's background executor; the claim itself runs inside
 * the handle's {@code getResult}, on the request's own thread. A test driving this commits its
 * fixtures for real rather than relying on {@code @Transactional} rollback, as {@code
 * HumanGateDecisionFlowTest} and {@code AsyncGateFinalizeIntegrationTest} already do.
 */
public final class GateDecisionUpdateStandIn {

    private final MockMvc mockMvc;
    private final ObjectMapper objectMapper;

    public GateDecisionUpdateStandIn(MockMvc mockMvc, ObjectMapper objectMapper) {
        this.mockMvc = mockMvc;
        this.objectMapper = objectMapper;
    }

    /** The update is accepted, and the claim route's real answer (for {@code decisionId}) becomes its result. */
    @SuppressWarnings("unchecked")
    public void acceptAndClaim(WorkflowStub stub, UUID runId, UUID gateExecId, UUID decisionId) {
        when(stub.startUpdate(any(UpdateOptions.class), any())).thenAnswer(invocation -> {
            GateDecisionUpdateInput input = inputOf(invocation);
            WorkflowUpdateHandle<Object> handle = mock(WorkflowUpdateHandle.class);
            when(handle.getResult(anyLong(), any(TimeUnit.class)))
                    .thenAnswer(ignored -> claim(runId, gateExecId, decisionId, input));
            return handle;
        });
    }

    /** The update is never accepted — Temporal is unreachable, or the acceptance window simply elapses. */
    public void neverAccept(WorkflowStub stub) {
        when(stub.startUpdate(any(UpdateOptions.class), any())).thenAnswer(invocation -> {
            // Outlives any caller's bounded wait; the caller gives up on its side without this
            // thread having to be woken for the test to finish.
            Thread.sleep(600_000);
            throw new AssertionError("Unreachable: the caller's own bound should have given up first");
        });
    }

    /** The validator refuses the update before it is ever accepted, with the orchestrator's typed failure. */
    public void refuse(WorkflowStub stub, String applicationFailureType) {
        when(stub.startUpdate(any(UpdateOptions.class), any()))
                .thenThrow(ApplicationFailure.newFailure(
                        "refused by the gate-decision validator", applicationFailureType));
    }

    /** Accepted, but the claim step never gets to run — e.g. the decision expired first. */
    @SuppressWarnings("unchecked")
    public void acceptThenExpire(WorkflowStub stub) {
        when(stub.startUpdate(any(UpdateOptions.class), any())).thenAnswer(invocation -> {
            WorkflowUpdateHandle<Object> handle = mock(WorkflowUpdateHandle.class);
            when(handle.getResult(anyLong(), any(TimeUnit.class)))
                    .thenThrow(ApplicationFailure.newFailure("expired before completion", "GateDecisionExpired"));
            return handle;
        });
    }

    private Object claim(UUID runId, UUID gateExecId, UUID decisionId, GateDecisionUpdateInput input) throws Exception {
        GateClaimRequest request = new GateClaimRequest(
                input.decision(),
                input.feedback(),
                input.attachmentRefs(),
                input.editedCandidates(),
                input.storySpecMove(),
                decisionId);
        MvcResult result = mockMvc.perform(MockMvcRequestBuilders.post(
                                "/internal/runs/{runId}/node-executions/{execId}/gate-decision/claim",
                                runId,
                                gateExecId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(request)))
                .andReturn();
        int status = result.getResponse().getStatus();
        if (status >= 400) {
            String type = status == 409
                    ? "GateNotWaiting"
                    : status == 503 ? "GateDecisionExpired" : "GateDecisionHandlerFailed";
            throw ApplicationFailure.newFailure(result.getResponse().getContentAsString(), type);
        }
        return objectMapper.readValue(result.getResponse().getContentAsString(), GateClaimResponse.class);
    }

    /**
     * Mockito hands a one-element varargs call's single argument back unwrapped, not as the
     * {@code Object[]} the real {@code startUpdate(UpdateOptions, Object...)} call receives.
     */
    private static GateDecisionUpdateInput inputOf(org.mockito.invocation.InvocationOnMock invocation) {
        Object arg = invocation.getArgument(1);
        if (arg instanceof Object[] args) {
            return (GateDecisionUpdateInput) args[0];
        }
        return (GateDecisionUpdateInput) arg;
    }
}
