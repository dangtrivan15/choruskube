package com.choruskube.core.config.e2e;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.service.AuthorizationService;
import io.temporal.api.enums.v1.EventType;
import io.temporal.api.history.v1.HistoryEvent;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Lets an end-to-end spec see how a gate of a run it owns was decided, which no public route shows:
 * whether the gate was marked for Workflow Update intake, the claims recorded on it, and the decision
 * Updates and signals its workflow's history holds. It can also arm {@link E2eHaltAfterClaimFilter}.
 */
@RestController
@Profile("e2e")
@RequestMapping("/api/v1/e2e/runs/{runId}/gates/{nodeExecId}")
public class E2eGateDecisionController {

    /** The signal an unmarked gate's decision is delivered by. */
    private static final String DECISION_SIGNAL_PREFIX = "human-decision-";

    /**
     * {@code acceptedUpdateIds} are the ids of the gate's accepted {@code human-decision} Updates,
     * oldest first; {@code decisionSignals} counts the {@code human-decision-<gate>} signals.
     */
    public record GateDecisionTrace(
            String decisionIntake, List<String> claimIds, List<String> acceptedUpdateIds, int decisionSignals) {}

    private final WorkflowRunRepository runRepo;
    private final WorkflowClientRegistry workflowClients;
    private final JdbcTemplate jdbc;
    private final AuthorizationService authService;
    private final E2eHaltAfterClaimFilter haltAfterClaim;

    public E2eGateDecisionController(
            WorkflowRunRepository runRepo,
            WorkflowClientRegistry workflowClients,
            JdbcTemplate jdbc,
            AuthorizationService authService,
            E2eHaltAfterClaimFilter haltAfterClaim) {
        this.runRepo = runRepo;
        this.workflowClients = workflowClients;
        this.jdbc = jdbc;
        this.authService = authService;
        this.haltAfterClaim = haltAfterClaim;
    }

    @PreAuthorize("@orgSecurity.canOperate()")
    @GetMapping("/decision")
    public GateDecisionTrace decision(@PathVariable UUID runId, @PathVariable UUID nodeExecId) {
        authService.checkOrgAccess("workflow_run", runId);
        WorkflowRun run = runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Run not found: " + runId));
        List<String> intake = jdbc.queryForList(
                "SELECT decision_intake::text FROM node_execution WHERE id = ? AND workflow_run_id = ?",
                String.class,
                nodeExecId,
                runId);
        if (intake.isEmpty()) {
            throw new NotFoundException("Node execution not found in run: " + nodeExecId);
        }
        List<String> claimIds = jdbc.queryForList(
                "SELECT claim_id FROM gate_decision_claim WHERE node_execution_id = ? ORDER BY created_at",
                String.class,
                nodeExecId);

        List<String> accepted = new ArrayList<>();
        int signals = 0;
        String updatePrefix = nodeExecId + "/";
        String signalName = DECISION_SIGNAL_PREFIX + nodeExecId;
        for (HistoryEvent event : workflowClients
                .clientFor(run.getTemporalNamespace())
                .fetchHistory(run.getExternalRunId())
                .getEvents()) {
            if (event.getEventType() == EventType.EVENT_TYPE_WORKFLOW_EXECUTION_UPDATE_ACCEPTED) {
                String updateId = event.getWorkflowExecutionUpdateAcceptedEventAttributes()
                        .getAcceptedRequest()
                        .getMeta()
                        .getUpdateId();
                if (updateId.startsWith(updatePrefix)) {
                    accepted.add(updateId);
                }
            } else if (event.getEventType() == EventType.EVENT_TYPE_WORKFLOW_EXECUTION_SIGNALED
                    && signalName.equals(
                            event.getWorkflowExecutionSignaledEventAttributes().getSignalName())) {
                signals++;
            }
        }
        return new GateDecisionTrace(intake.get(0), claimIds, accepted, signals);
    }

    @PreAuthorize("@orgSecurity.canOperate()")
    @PostMapping("/halt-after-claim")
    public ResponseEntity<Void> haltAfterClaim(@PathVariable UUID runId, @PathVariable UUID nodeExecId) {
        authService.checkOrgAccess("workflow_run", runId);
        haltAfterClaim.arm(nodeExecId);
        return ResponseEntity.noContent().build();
    }
}
