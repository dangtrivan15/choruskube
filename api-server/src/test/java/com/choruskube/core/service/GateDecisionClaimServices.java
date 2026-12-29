package com.choruskube.core.service;

import static org.mockito.Mockito.mock;

import com.choruskube.core.repository.GateDecisionClaimRepository;
import com.choruskube.core.repository.GateStampRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * A real {@link GateDecisionClaimService} over a test's own mocks, so a test of the gate decision
 * paths still sees the status claim and recheck calls the claim makes on its behalf. It records no
 * claim and finds none, as for a fresh claim id every time.
 */
final class GateDecisionClaimServices {

    private GateDecisionClaimServices() {}

    static GateDecisionClaimService over(NodeExecutionClaimService claims) {
        return over(claims, mock(GateRecheckService.class));
    }

    static GateDecisionClaimService over(NodeExecutionClaimService claims, GateRecheckService gateRecheck) {
        return over(claims, gateRecheck, mock(GateStampRepository.class), mock(PlatformTransactionManager.class));
    }

    static GateDecisionClaimService over(
            NodeExecutionClaimService claims,
            GateRecheckService gateRecheck,
            GateStampRepository stampRepo,
            PlatformTransactionManager txManager) {
        return new GateDecisionClaimService(
                claims, gateRecheck, stampRepo, mock(GateDecisionClaimRepository.class), new ObjectMapper(), txManager);
    }
}
