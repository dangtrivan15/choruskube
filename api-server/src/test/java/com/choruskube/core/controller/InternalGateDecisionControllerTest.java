package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoMoreInteractions;

import com.choruskube.core.dto.GateDecisionDtos.GateClaimRequest;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.service.GateDecisionClaimService;
import com.choruskube.core.service.RunScopeBinder;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.InOrder;

/** The claim runs in the run's scope, and only after the gate execution is checked against the run. */
class InternalGateDecisionControllerTest {

    private final GateDecisionClaimService service = mock(GateDecisionClaimService.class);
    private final List<UUID> boundRuns = new ArrayList<>();
    private final UUID runId = UUID.randomUUID();
    private final UUID execId = UUID.randomUUID();
    private InternalGateDecisionController controller;

    @BeforeEach
    void setUp() {
        RunScopeBinder binder = (run, work) -> {
            boundRuns.add(run);
            work.run();
        };
        controller = new InternalGateDecisionController(service, binder);
    }

    @Test
    void claim_runsInTheRunsScope_afterTheGateIsChecked() {
        GateClaimRequest request = new GateClaimRequest("approved", "fb", "{}", null, null, UUID.randomUUID());
        GateClaimResponse response = new GateClaimResponse(UUID.randomUUID(), null, null);
        org.mockito.Mockito.when(service.claim(runId, execId, request)).thenReturn(response);

        assertThat(controller.claim(runId, execId, request)).isEqualTo(response);

        assertThat(boundRuns).containsExactly(runId);
        InOrder order = inOrder(service);
        order.verify(service).requireGate(runId, execId);
        order.verify(service).claim(runId, execId, request);
    }

    @Test
    void aGateOfAnotherRun_is404BeforeBinding() {
        GateClaimRequest request = new GateClaimRequest("approved", null, "{}", null, null, UUID.randomUUID());
        doThrow(new NotFoundException("Node execution not found: " + execId))
                .when(service)
                .requireGate(runId, execId);

        assertThatThrownBy(() -> controller.claim(runId, execId, request)).isInstanceOf(NotFoundException.class);

        assertThat(boundRuns).isEmpty();
        verify(service).requireGate(runId, execId);
        verify(service, never()).claim(runId, execId, request);
        verifyNoMoreInteractions(service);
    }
}
