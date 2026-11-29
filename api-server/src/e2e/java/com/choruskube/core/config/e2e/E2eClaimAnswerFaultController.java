package com.choruskube.core.config.e2e;

import com.choruskube.core.service.AuthorizationService;
import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Lets an end-to-end spec arm a fault that discards the next gate-decision claim answer for one
 * run it owns, so the suite can prove a reviewer sees "not recorded" even though the claim step's
 * own transaction committed underneath it.
 */
@RestController
@Profile("e2e")
@RequestMapping("/api/v1/e2e/runs")
public class E2eClaimAnswerFaultController {

    private final E2eClaimAnswerFaultState state;
    private final AuthorizationService authService;

    public E2eClaimAnswerFaultController(E2eClaimAnswerFaultState state, AuthorizationService authService) {
        this.state = state;
        this.authService = authService;
    }

    @PreAuthorize("@orgSecurity.canOperate()")
    @PostMapping("/{runId}/fail-next-claim-answer")
    public ResponseEntity<Void> failNextClaimAnswer(@PathVariable UUID runId) {
        authService.checkOrgAccess("workflow_run", runId);
        state.arm(runId);
        return ResponseEntity.noContent().build();
    }
}
