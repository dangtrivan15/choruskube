package com.choruskube.core.controller;

import com.choruskube.core.dto.GateDecisionDtos.GateClaimRequest;
import com.choruskube.core.dto.GateDecisionDtos.GateClaimResponse;
import com.choruskube.core.service.GateDecisionClaimService;
import com.choruskube.core.service.RunScopeBinder;
import java.util.UUID;
import java.util.function.Supplier;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The orchestrator's claim-step callback for a gate-decision Workflow Update: called only after
 * Temporal has durably accepted the update, by the orchestrator (never a reviewer). A gate
 * execution carries no job secret, so an agent pod's JOB_SECRET cannot reach this route.
 */
@RestController
@RequestMapping("/internal/runs/{runId}/node-executions/{nodeExecId}/gate-decision")
public class InternalGateDecisionController {

    private final GateDecisionClaimService service;
    private final RunScopeBinder runScopeBinder;

    public InternalGateDecisionController(GateDecisionClaimService service, RunScopeBinder runScopeBinder) {
        this.service = service;
        this.runScopeBinder = runScopeBinder;
    }

    @PostMapping("/claim")
    public GateClaimResponse claim(
            @PathVariable UUID runId, @PathVariable("nodeExecId") UUID execId, @RequestBody GateClaimRequest request) {
        return inScope(runId, execId, () -> service.claim(runId, execId, request));
    }

    /** The execution is checked against the run before its scope is bound, so a foreign one binds nothing. */
    private <T> T inScope(UUID runId, UUID execId, Supplier<T> work) {
        service.requireGate(runId, execId);
        Object[] holder = new Object[1];
        runScopeBinder.runInScopeOf(runId, () -> holder[0] = work.get());
        @SuppressWarnings("unchecked")
        T result = (T) holder[0];
        return result;
    }
}
