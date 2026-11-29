package com.choruskube.core.service;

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
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowClient;
import io.temporal.client.WorkflowNotFoundException;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.client.WorkflowUpdateStage;
import io.temporal.client.WorkflowUpdateTimeoutOrCancelledException;
import io.temporal.failure.ApplicationFailure;
import jakarta.annotation.PreDestroy;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Sends a human-gate decision to its run's workflow as a durable Temporal Workflow Update rather
 * than a fire-and-forget signal, for a gate opened under the {@code decisionIntake = "update"}
 * marker. The update's handler claims the decision by calling back into {@link
 * com.choruskube.core.controller.InternalGateDecisionController}, which is what actually writes the
 * database — this service itself writes nothing.
 *
 * <p>The Java SDK's {@code WorkflowStub#startUpdate} has no RPC-level deadline of its own (unlike
 * {@link WorkflowUpdateHandle#getResult(long, TimeUnit)}, which does), so the wait for acceptance
 * is bounded here with a plain bounded {@link Future}. Giving up on that {@link Future} does not
 * cancel the underlying gRPC call — a slow accept may still land in Temporal after this method has
 * already answered the caller "not recorded".
 */
@Service
public class GateDecisionUpdateService {

    static final String UPDATE_NAME = "gate-decision";

    private static final String GATE_NOT_WAITING = "GateNotWaiting";
    private static final String GATE_UNKNOWN = "GateUnknown";
    private static final String GATE_DECISION_EXPIRED = "GateDecisionExpired";
    // The server's own failure type, not the orchestrator's: it is the server that fails the update.
    static final String ACCEPTED_UPDATE_COMPLETED_WORKFLOW = "AcceptedUpdateCompletedWorkflow";
    static final Duration OPENING_RESEND_INTERVAL = Duration.ofMillis(250);

    private static final Logger log = LoggerFactory.getLogger(GateDecisionUpdateService.class);

    private final WorkflowClientRegistry workflowClients;
    private final NodeExecutionRepository execRepo;
    private final GateDecisionProperties properties;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final ExecutorService updateCallExecutor = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "gate-decision-update");
        t.setDaemon(true);
        return t;
    });

    public GateDecisionUpdateService(
            WorkflowClientRegistry workflowClients,
            NodeExecutionRepository execRepo,
            GateDecisionProperties properties,
            ObjectMapper objectMapper,
            Clock clock) {
        this.workflowClients = workflowClients;
        this.execRepo = execRepo;
        this.properties = properties;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    @PreDestroy
    void shutdown() {
        updateCallExecutor.shutdownNow();
    }

    /** {@code reply}: the {@link SignalResponse} outcome to answer with on success — never {@code rerouted}. */
    public SignalResponse deliver(
            WorkflowRun run,
            NodeExecution gate,
            GateDecisionUpdateInput input,
            String clickKey,
            String reply,
            boolean waitForCompletion) {
        return deliver(run, gate, input, clickKey, reply, null, waitForCompletion);
    }

    /** Like the form above, for a {@code rerouted} reply, which alone carries a reason. */
    public SignalResponse deliver(
            WorkflowRun run,
            NodeExecution gate,
            GateDecisionUpdateInput input,
            String clickKey,
            String reply,
            String rerouteReasonOrNull,
            boolean waitForCompletion) {
        Instant now = clock.instant();
        Instant acceptBy = now.plus(properties.getAcceptWindow());
        GateDecisionUpdateInput withDeadline = new GateDecisionUpdateInput(
                input.nodeExecutionId(),
                input.decision(),
                input.feedback(),
                input.attachmentRefs() != null ? input.attachmentRefs() : "{}",
                input.editedCandidates(),
                input.storySpecMove(),
                acceptBy);
        requireWithinBudget(withDeadline);

        String updateId = "gate-decision-" + gate.getId() + "-" + (clickKey != null ? clickKey : UUID.randomUUID());
        WorkflowClient client = workflowClients.clientFor(run.getTemporalNamespace());
        WorkflowStub stub = client.newUntypedWorkflowStub(run.getExternalRunId());
        UpdateOptions<GateClaimResponse> options = UpdateOptions.<GateClaimResponse>newBuilder()
                .setUpdateName(UPDATE_NAME)
                .setUpdateId(updateId)
                .setWaitForStage(WorkflowUpdateStage.ACCEPTED)
                .setResultClass(GateClaimResponse.class)
                .build();

        Duration acceptTimeout = Duration.between(now, acceptBy)
                .plus(properties.getWorkflowTaskTimeout())
                .plus(properties.getClockMargin());

        WorkflowUpdateHandle<GateClaimResponse> handle =
                startUpdate(stub, options, withDeadline, gate, now.plus(acceptTimeout), reply);

        if (!waitForCompletion) {
            return new SignalResponse(reply, rerouteReasonOrNull);
        }

        try {
            handle.getResult(properties.getCompletionBudget().toMillis(), TimeUnit.MILLISECONDS);
            return new SignalResponse(reply, rerouteReasonOrNull);
        } catch (WorkflowUpdateTimeoutOrCancelledException e) {
            // Accepted but not finished within budget: the gate's status follows over STOMP once
            // the claim step commits, so the caller need not block any longer.
            return new SignalResponse(reply, rerouteReasonOrNull);
        } catch (RuntimeException e) {
            throw mapCompletionFailure(e, reply);
        }
    }

    /**
     * The workflow refuses a gate it is still opening, before its held-approval check, though the
     * row already awaits a decision; a 409 there would tell the reviewer it was already decided. That
     * refusal is resent under the same update id, which a rejection does not record, while the row
     * still awaits one and the window allows.
     */
    private WorkflowUpdateHandle<GateClaimResponse> startUpdate(
            WorkflowStub stub,
            UpdateOptions<GateClaimResponse> options,
            GateDecisionUpdateInput input,
            NodeExecution gate,
            Instant giveUpAt,
            String reply) {
        long resends = properties.getAcceptWindow().toMillis() / OPENING_RESEND_INTERVAL.toMillis() - 1;
        for (long attempt = 0; ; attempt++) {
            try {
                return runBounded(() -> stub.startUpdate(options, input), Duration.between(clock.instant(), giveUpAt));
            } catch (java.util.concurrent.TimeoutException e) {
                throw new GateDecisionNotRecordedException(
                        "The decision was not confirmed accepted in time; nothing was recorded. Decide again.");
            } catch (RuntimeException e) {
                if (attempt >= resends
                        || !GATE_NOT_WAITING.equals(applicationFailureType(e))
                        || !stillAwaitingDecision(gate)) {
                    throw mapDeliveryFailure(e, reply);
                }
            }
            pause(OPENING_RESEND_INTERVAL);
        }
    }

    private boolean stillAwaitingDecision(NodeExecution gate) {
        return execRepo.findById(gate.getId())
                .map(fresh -> fresh.getStatus() == NodeExecutionStatus.awaiting_human)
                .orElse(false);
    }

    private static void pause(Duration interval) {
        try {
            Thread.sleep(interval.toMillis());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new GateDecisionNotRecordedException(
                    "The decision was not confirmed accepted in time; nothing was recorded. Decide again.");
        }
    }

    private RuntimeException mapDeliveryFailure(RuntimeException e, String reply) {
        String type = applicationFailureType(e);
        if (runEnded(e, type)) {
            return runEndedConflict();
        }
        if (GATE_NOT_WAITING.equals(type) || GATE_UNKNOWN.equals(type)) {
            return conflictFor(reply);
        }
        if (GATE_DECISION_EXPIRED.equals(type)) {
            return new GateDecisionNotRecordedException(
                    "This decision expired before it was accepted; nothing was recorded. Decide again.");
        }
        log.warn("Gate-decision update {} could not be confirmed accepted: {}", reply, e.getMessage(), e);
        return new GateDecisionNotRecordedException(
                "Could not confirm this decision was accepted; nothing was recorded. Decide again.");
    }

    /**
     * A second, concurrent decision for the same gate can also win acceptance before the handler's
     * own re-check catches it (the registry's {@code decided} flag is only set inside the handler,
     * one workflow task after validation) — surfacing here as a completion failure, not a delivery
     * one. Mapped the same way as {@link #mapDeliveryFailure} or the loser gets an opaque 500
     * instead of today's "already decided" conflict text.
     */
    private RuntimeException mapCompletionFailure(RuntimeException e, String reply) {
        String type = applicationFailureType(e);
        if (runEnded(e, type)) {
            return runEndedConflict();
        }
        if (GATE_NOT_WAITING.equals(type) || GATE_UNKNOWN.equals(type)) {
            return conflictFor(reply);
        }
        if (GATE_DECISION_EXPIRED.equals(type)) {
            return new GateDecisionNotRecordedException(
                    "This decision expired before it completed; nothing was recorded. Decide again.");
        }
        log.error("Gate-decision update's claim step failed: {}", e.getMessage(), e);
        return new GateDecisionFailedException("The workflow could not record this decision: " + e.getMessage());
    }

    /** Today's exact refusal text for the decision path {@code reply} answers, so either path reads identically. */
    static GateClaimConflictException conflictFor(String reply) {
        return SignalResponse.FINALIZING.equals(reply)
                ? new GateClaimConflictException(
                        "Cannot approve: the gate is not awaiting a decision (already deciding or decided)")
                : new GateClaimConflictException("Cannot signal decision: node execution is not awaiting a human "
                        + "decision (already decided, or a concurrent request already claimed it)");
    }

    /**
     * A run that ended before its update completed: Temporal 1.25 answers not-found, a newer server
     * fails the accepted update with {@link #ACCEPTED_UPDATE_COMPLETED_WORKFLOW}. Read as a handler
     * failure instead, the reviewer is told the claim failed on a run that no longer exists.
     */
    private static boolean runEnded(Throwable e, String applicationFailureType) {
        return containsWorkflowNotFound(e) || ACCEPTED_UPDATE_COMPLETED_WORKFLOW.equals(applicationFailureType);
    }

    private static GateClaimConflictException runEndedConflict() {
        return new GateClaimConflictException("Cannot record this decision: the run's workflow has already ended.");
    }

    private static boolean containsWorkflowNotFound(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof WorkflowNotFoundException) {
                return true;
            }
        }
        return false;
    }

    /** Walks the cause chain for the orchestrator validator's typed refusal, if any. */
    private static String applicationFailureType(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof ApplicationFailure failure) {
                return failure.getType();
            }
        }
        return null;
    }

    private void requireWithinBudget(GateDecisionUpdateInput input) {
        int size = serialize(input).length;
        if (size > properties.getMaxUpdateBytes()) {
            throw new ValidationException(List.of("This decision is too large to deliver to the workflow (" + size
                    + " bytes, max " + properties.getMaxUpdateBytes() + ")"));
        }
    }

    private byte[] serialize(GateDecisionUpdateInput input) {
        try {
            return objectMapper.writeValueAsBytes(input);
        } catch (Exception e) {
            throw new IllegalStateException("Could not serialize a gate-decision update input", e);
        }
    }

    /**
     * Bounds a blocking Temporal call with an ordinary {@link Future}, since {@code startUpdate}
     * exposes no RPC deadline of its own. Cancelling the future on timeout does not cancel the
     * gRPC call already in flight.
     */
    private <T> T runBounded(Callable<T> call, Duration timeout) throws java.util.concurrent.TimeoutException {
        Future<T> future = updateCallExecutor.submit(call);
        try {
            return future.get(Math.max(1, timeout.toMillis()), TimeUnit.MILLISECONDS);
        } catch (java.util.concurrent.TimeoutException e) {
            future.cancel(true);
            throw e;
        } catch (ExecutionException e) {
            Throwable cause = e.getCause();
            if (cause instanceof RuntimeException re) {
                throw re;
            }
            throw new RuntimeException(cause);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        }
    }
}
