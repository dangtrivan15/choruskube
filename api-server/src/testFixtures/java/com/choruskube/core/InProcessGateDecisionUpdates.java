package com.choruskube.core;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.choruskube.core.dto.ClaimGateDecisionRequest;
import com.choruskube.core.dto.RoadmapCandidatesDocument;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.exception.ValidationException;
import com.choruskube.core.service.GateDecisionClaimService;
import com.choruskube.core.service.GateDecisionUpdateSender;
import com.choruskube.core.service.GateDecisionUpdateSender.Decided;
import com.choruskube.core.service.GateDecisionUpdateSender.Update;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.grpc.Status;
import io.temporal.api.common.v1.WorkflowExecution;
import io.temporal.api.enums.v1.RetryState;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateException;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.client.WorkflowUpdateTimeoutOrCancelledException;
import io.temporal.failure.ActivityFailure;
import io.temporal.failure.ApplicationFailure;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;

/**
 * An in-process stand-in for a run's workflow taking gate decisions as {@code human-decision}
 * Workflow Updates. Installed on a mocked {@link WorkflowStub}, it answers {@code startUpdate} as
 * the orchestrator's handler does: it admits one decision per gate, makes the decision's claim
 * through {@link Claimer} (normally {@code RunService#claimGateDecision}) under the update id,
 * answers a repeated update id with its first outcome, and reopens the gate when the claim is
 * refused. {@link #admission} switches it to the other ways a send can end.
 */
public final class InProcessGateDecisionUpdates {

    /** Makes a decision's claim, as the workflow's claim activity calls the API. */
    @FunctionalInterface
    public interface Claimer {
        GateDecisionClaimService.Claim claim(UUID runId, UUID gateExecId, ClaimGateDecisionRequest request);
    }

    /** How the stand-in answers the next sends. */
    public enum Admission {
        /** Admit and claim, as a running workflow does. */
        ADMIT,
        /** Never admit: the send times out as it does while the orchestrator is down. */
        NOT_ACCEPTED,
        /** Refuse every decision, as the workflow does for a gate it is not waiting on. */
        REFUSE,
        /** Admit, but leave the claim unfinished until {@link #finishPendingClaims}. */
        PENDING
    }

    private static final WorkflowExecution EXECUTION = WorkflowExecution.getDefaultInstance();

    private final UUID runId;
    private final Claimer claimer;
    private final ObjectMapper objectMapper;
    private final Map<String, WorkflowUpdateHandle<Decided>> byUpdateId = new ConcurrentHashMap<>();
    private final Set<String> decidedGates = ConcurrentHashMap.newKeySet();
    private final List<String> sent = new CopyOnWriteArrayList<>();
    private final List<Runnable> pendingClaims = new CopyOnWriteArrayList<>();
    private volatile Admission admission = Admission.ADMIT;

    private InProcessGateDecisionUpdates(UUID runId, Claimer claimer, ObjectMapper objectMapper) {
        this.runId = runId;
        this.claimer = claimer;
        this.objectMapper = objectMapper;
    }

    /** Answers {@code stub}'s updates for run {@code runId}'s gates. */
    public static InProcessGateDecisionUpdates install(
            WorkflowStub stub, UUID runId, Claimer claimer, ObjectMapper objectMapper) {
        InProcessGateDecisionUpdates standIn = new InProcessGateDecisionUpdates(runId, claimer, objectMapper);
        doAnswer(invocation -> standIn.startUpdate(invocation.getArgument(0), invocation.getArgument(1)))
                .when(stub)
                .startUpdate(any(UpdateOptions.class), any());
        return standIn;
    }

    public InProcessGateDecisionUpdates admission(Admission admission) {
        this.admission = admission;
        return this;
    }

    /** Every update id sent, in order, repeats included. */
    public List<String> sentUpdateIds() {
        return List.copyOf(sent);
    }

    /** Makes the claims a {@link Admission#PENDING} send left unfinished. */
    public void finishPendingClaims() {
        List<Runnable> claims = List.copyOf(pendingClaims);
        pendingClaims.clear();
        claims.forEach(Runnable::run);
    }

    private WorkflowUpdateHandle<Decided> startUpdate(UpdateOptions<?> options, Object argument) {
        String updateId = options.getUpdateId();
        sent.add(updateId);
        if (!GateDecisionUpdateSender.UPDATE_NAME.equals(options.getUpdateName())) {
            throw new IllegalArgumentException("Unknown update " + options.getUpdateName());
        }
        WorkflowUpdateHandle<Decided> first = byUpdateId.get(updateId);
        if (first != null) {
            return first;
        }
        Update update = (Update) argument;
        switch (admission) {
            case NOT_ACCEPTED ->
                throw new WorkflowUpdateTimeoutOrCancelledException(
                        EXECUTION, options.getUpdateName(), updateId, Status.DEADLINE_EXCEEDED.asRuntimeException());
            case REFUSE -> {
                return failed(updateId, refusal("human gate " + update.nodeExecutionId() + " is not waiting"));
            }
            default -> {}
        }
        // The validator: one decision per gate, before its accept-by time. A refusal is not kept,
        // so the same update id may be admitted later.
        if (update.acceptBy() != null && Instant.now().isAfter(Instant.parse(update.acceptBy()))) {
            return failed(updateId, refusal("the decision arrived after its accept-by time"));
        }
        if (!decidedGates.add(update.nodeExecutionId())) {
            return failed(updateId, refusal("human gate " + update.nodeExecutionId() + " is already decided"));
        }
        if (admission == Admission.PENDING) {
            CompletableFuture<Decided> result = new CompletableFuture<>();
            WorkflowUpdateHandle<Decided> handle = new Handle(updateId, result);
            byUpdateId.put(updateId, handle);
            pendingClaims.add(() -> {
                try {
                    result.complete(claim(updateId, update));
                } catch (RuntimeException e) {
                    result.completeExceptionally(e);
                }
            });
            return handle;
        }
        WorkflowUpdateHandle<Decided> handle;
        try {
            handle = new Handle(updateId, CompletableFuture.completedFuture(claim(updateId, update)));
        } catch (WorkflowUpdateException e) {
            handle = new Handle(updateId, CompletableFuture.failedFuture(e));
        }
        byUpdateId.put(updateId, handle);
        return handle;
    }

    private Decided claim(String updateId, Update update) {
        UUID gateId = UUID.fromString(update.nodeExecutionId());
        try {
            GateDecisionClaimService.Claim claim = claimer.claim(
                    runId,
                    gateId,
                    new ClaimGateDecisionRequest(
                            updateId,
                            update.decision(),
                            update.feedback(),
                            update.attachmentRefs(),
                            update.approvedCandidates() == null
                                    ? null
                                    : objectMapper.treeToValue(
                                            update.approvedCandidates(), RoadmapCandidatesDocument.class),
                            update.listedDeletions(),
                            update.confirmedWaits()));
            return new Decided(
                    claim.claimId(),
                    claim.outcome(),
                    claim.decision(),
                    claim.approvalId() == null ? null : claim.approvalId().toString());
        } catch (BadRequestException | NotFoundException | ConflictException | ValidationException e) {
            // The handler reopens the gate for a refused claim, so another decision may be admitted.
            decidedGates.remove(update.nodeExecutionId());
            throw updateFailure(
                    updateId,
                    activityFailure(ApplicationFailure.newNonRetryableFailure(
                            e.getMessage(), GateDecisionUpdateSender.CLAIM_REFUSED_TYPE)));
        } catch (JsonProcessingException | RuntimeException e) {
            throw updateFailure(updateId, activityFailure(ApplicationFailure.newFailure(e.getMessage(), "Error")));
        }
    }

    private static ApplicationFailure refusal(String message) {
        return ApplicationFailure.newNonRetryableFailure(message, GateDecisionUpdateSender.REFUSED_TYPE);
    }

    private static ActivityFailure activityFailure(Throwable cause) {
        return new ActivityFailure(
                "activity error",
                0,
                0,
                "ClaimGateDecision",
                "1",
                RetryState.RETRY_STATE_NON_RETRYABLE_FAILURE,
                "",
                cause);
    }

    private static WorkflowUpdateException updateFailure(String updateId, Throwable cause) {
        return new WorkflowUpdateException(EXECUTION, updateId, GateDecisionUpdateSender.UPDATE_NAME, cause);
    }

    private static WorkflowUpdateHandle<Decided> failed(String updateId, Throwable cause) {
        return new Handle(updateId, CompletableFuture.failedFuture(updateFailure(updateId, cause)));
    }

    /** An update's handle; a pending one times out on {@code getResult} until its claim is made. */
    private record Handle(String id, CompletableFuture<Decided> result) implements WorkflowUpdateHandle<Decided> {

        @Override
        public WorkflowExecution getExecution() {
            return EXECUTION;
        }

        @Override
        public String getId() {
            return id;
        }

        @Override
        public Decided getResult() {
            return getResult(0, TimeUnit.MILLISECONDS);
        }

        @Override
        public Decided getResult(long timeout, TimeUnit unit) {
            if (!result.isDone()) {
                throw new WorkflowUpdateTimeoutOrCancelledException(
                        EXECUTION,
                        GateDecisionUpdateSender.UPDATE_NAME,
                        id,
                        Status.DEADLINE_EXCEEDED.asRuntimeException());
            }
            try {
                return result.join();
            } catch (java.util.concurrent.CompletionException e) {
                throw e.getCause() instanceof RuntimeException r ? r : e;
            }
        }

        @Override
        public CompletableFuture<Decided> getResultAsync() {
            return result;
        }

        @Override
        public CompletableFuture<Decided> getResultAsync(long timeout, TimeUnit unit) {
            return result;
        }
    }
}
