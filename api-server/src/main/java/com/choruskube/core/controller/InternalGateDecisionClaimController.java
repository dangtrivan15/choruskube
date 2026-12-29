package com.choruskube.core.controller;

import com.choruskube.core.config.OrchestratorOnlyGuard;
import com.choruskube.core.dto.ClaimGateDecisionRequest;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.service.GateDecisionClaimService.Claim;
import com.choruskube.core.service.RunScopeBinder;
import com.choruskube.core.service.RunService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import java.util.Comparator;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * The orchestrator claims a human-gate decision: every write the decision makes before its
 * workflow is told of it, idempotent on the request's claim id. Nothing here signals the workflow.
 * Only the orchestrator's credential is accepted; the run's tenant scope is bound from the run,
 * since no request carries one.
 */
@RestController
public class InternalGateDecisionClaimController {

    private final RunService runService;
    private final RunScopeBinder runScopeBinder;
    private final OrchestratorOnlyGuard orchestratorOnly;
    private final Validator validator;

    public InternalGateDecisionClaimController(
            RunService runService,
            RunScopeBinder runScopeBinder,
            OrchestratorOnlyGuard orchestratorOnly,
            Validator validator) {
        this.runService = runService;
        this.runScopeBinder = runScopeBinder;
        this.orchestratorOnly = orchestratorOnly;
        this.validator = validator;
    }

    // The body is validated only after the credential check, so a refused caller learns nothing of it.
    @PostMapping("/internal/runs/{runId}/node-executions/{nodeExecId}/claim-decision")
    public Claim claimDecision(
            @PathVariable UUID runId,
            @PathVariable UUID nodeExecId,
            @RequestBody ClaimGateDecisionRequest request,
            HttpServletRequest httpRequest) {
        orchestratorOnly.require(httpRequest);
        requireValid(request);
        Claim[] claim = new Claim[1];
        runScopeBinder.runInScopeOf(runId, () -> claim[0] = runService.claimGateDecision(runId, nodeExecId, request));
        return claim[0];
    }

    private void requireValid(ClaimGateDecisionRequest request) {
        Set<ConstraintViolation<ClaimGateDecisionRequest>> violations = validator.validate(request);
        if (!violations.isEmpty()) {
            List<String> errors = violations.stream()
                    .map(v -> v.getPropertyPath() + ": " + v.getMessage())
                    .sorted(Comparator.naturalOrder())
                    .toList();
            throw new ValidationException(errors);
        }
    }
}
