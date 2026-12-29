package com.choruskube.core.service;

import com.choruskube.core.config.WorkflowClientRegistry;
import com.choruskube.core.model.WorkflowRun;
import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.fasterxml.jackson.databind.JsonNode;
import io.grpc.Context;
import io.grpc.Deadline;
import io.grpc.Status;
import io.grpc.StatusRuntimeException;
import io.temporal.client.UpdateOptions;
import io.temporal.client.WorkflowNotFoundException;
import io.temporal.client.WorkflowServiceException;
import io.temporal.client.WorkflowStub;
import io.temporal.client.WorkflowUpdateHandle;
import io.temporal.client.WorkflowUpdateStage;
import io.temporal.failure.ActivityFailure;
import io.temporal.failure.ApplicationFailure;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CancellationException;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.lang.Nullable;
import org.springframework.stereotype.Component;

/**
 * Sends one reviewer decision to a gate's workflow as its {@code human-decision} Workflow Update,
 * the decision's first durable write, and reports how far it got. One call is one attempt: the
 * caller decides whether to send the same update id again.
 */
@Component
public class GateDecisionUpdateSender {

    /** The workflow's one update handler for gate decisions, registered at workflow start. */
    public static final String UPDATE_NAME = "human-decision";

    /** The application failure type of a decision the workflow's validator or handler refused. */
    public static final String REFUSED_TYPE = "HumanDecisionRefused";

    /** The application failure type of a claim the API refused when the workflow made it. */
    public static final String CLAIM_REFUSED_TYPE = "GateDecisionClaimRefused";

    private static final Logger log = LoggerFactory.getLogger(GateDecisionUpdateSender.class);

    private static final ScheduledExecutorService DEADLINES = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "gate-decision-update-deadline");
        t.setDaemon(true);
        return t;
    });

    /**
     * The update's payload, field for field the orchestrator's {@code HumanDecisionUpdate}. {@code
     * feedback} is the reviewer's own text: the claim adds it to the gate's result. {@code acceptBy}
     * is when the sender stops waiting; the workflow refuses the update once past it.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Update(
            @JsonProperty("nodeExecutionId") String nodeExecutionId,
            @JsonProperty("decision") String decision,
            @JsonProperty("feedback") @Nullable String feedback,
            @JsonProperty("attachmentRefs") @Nullable String attachmentRefs,
            @JsonProperty("approvedCandidates") @Nullable JsonNode approvedCandidates,
            @JsonProperty("listedDeletions") @Nullable List<UUID> listedDeletions,
            @JsonProperty("confirmedWaits") @Nullable List<UUID> confirmedWaits,
            @JsonProperty("acceptBy") String acceptBy) {}

    /** What the admitted decision's claim recorded: {@code outcome} is a {@link GateDecisionClaimService} outcome. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Decided(
            @JsonProperty("claimId") String claimId,
            @JsonProperty("outcome") String outcome,
            @JsonProperty("decision") String decision,
            @JsonProperty("approvalId") @Nullable String approvalId) {}

    /** How far one send got. */
    public sealed interface Outcome {}

    /** The decision was admitted and its claim recorded. */
    public record Completed(Decided decided) implements Outcome {}

    /** Admitted and durable, but its claim had not finished within the wait. */
    public record Pending() implements Outcome {}

    /** The workflow refused to admit the decision (or refused it on re-check); nothing was recorded. */
    public record Refused(String reason) implements Outcome {}

    /** Not admitted before the send gave up, or the send failed; the update id may be sent again. */
    public record NotAccepted(String reason) implements Outcome {}

    /** Admitted, then the API refused its claim; the workflow reopened the gate. */
    public record ClaimRefused(String reason) implements Outcome {}

    /** Admitted, then its claim failed for good; the workflow fails the gate's step. */
    public record Failed(String reason) implements Outcome {}

    /** The run's workflow no longer exists or has ended. */
    public record WorkflowGone() implements Outcome {}

    private final WorkflowClientRegistry workflowClients;

    public GateDecisionUpdateSender(WorkflowClientRegistry workflowClients) {
        this.workflowClients = workflowClients;
    }

    /**
     * Sends {@code update} under {@code updateId} and waits until {@code giveUpAt} for the workflow to
     * admit it, then until {@code replyBy} for its claim.
     */
    public Outcome send(WorkflowRun run, String updateId, Update update, Instant giveUpAt, Instant replyBy) {
        WorkflowStub stub =
                workflowClients.clientFor(run.getTemporalNamespace()).newUntypedWorkflowStub(run.getExternalRunId());
        UpdateOptions<Decided> options = UpdateOptions.newBuilder(Decided.class)
                .setUpdateName(UPDATE_NAME)
                .setUpdateId(updateId)
                .setWaitForStage(WorkflowUpdateStage.ACCEPTED)
                .build();

        WorkflowUpdateHandle<Decided> handle;
        long acceptMillis =
                Math.max(1, Duration.between(Instant.now(), giveUpAt).toMillis());
        // The SDK re-polls an unaccepted update with no overall bound; the context deadline is what
        // ends the wait, so a stalled orchestrator cannot hold the request past giveUpAt.
        Context.CancellableContext bounded =
                Context.current().withDeadline(Deadline.after(acceptMillis, TimeUnit.MILLISECONDS), DEADLINES);
        try {
            handle = bounded.call(() -> stub.startUpdate(options, update));
        } catch (WorkflowNotFoundException e) {
            return new WorkflowGone();
        } catch (WorkflowServiceException | CancellationException e) {
            return workflowGone(e) ? new WorkflowGone() : new NotAccepted(String.valueOf(e.getMessage()));
        } catch (Exception e) {
            return classify(e, false);
        } finally {
            bounded.cancel(null);
        }

        // Measured from the deadline, not fixed before the send: an update admitted late must not
        // wait a full budget more and hold the reply past the proxy's timeout.
        long completionMillis =
                Math.max(1, Duration.between(Instant.now(), replyBy).toMillis());
        try {
            return new Completed(handle.getResult(completionMillis, TimeUnit.MILLISECONDS));
        } catch (WorkflowServiceException | CancellationException e) {
            if (workflowGone(e)) {
                return new WorkflowGone();
            }
            log.info("Gate decision update {} was admitted; its claim had not finished: {}", updateId, e.getMessage());
            return new Pending();
        } catch (RuntimeException e) {
            return classify(e, true);
        }
    }

    // Refusals and failures arrive from the workflow wrapped (update -> activity -> application
    // failure), so the first typed application failure in the chain decides the outcome. Only a
    // failed claim activity means the decision was admitted; any other untyped failure recorded nothing.
    static Outcome classify(Throwable e, boolean answered) {
        if (workflowGone(e)) {
            return new WorkflowGone();
        }
        boolean claimFailed = false;
        for (Throwable t = e; t != null && t.getCause() != t; t = t.getCause()) {
            if (t instanceof ActivityFailure) {
                claimFailed = true;
            }
            if (t instanceof ApplicationFailure failure) {
                if (REFUSED_TYPE.equals(failure.getType())) {
                    return new Refused(failure.getOriginalMessage());
                }
                if (CLAIM_REFUSED_TYPE.equals(failure.getType())) {
                    return new ClaimRefused(failure.getOriginalMessage());
                }
            }
        }
        String reason = String.valueOf(e.getMessage());
        if (claimFailed) {
            return new Failed(reason);
        }
        return answered ? new Refused(reason) : new NotAccepted(reason);
    }

    // Polling an update of a run that has since ended answers a bare gRPC NOT_FOUND, which the SDK
    // rethrows unwrapped; read as a refusal, it would tell the reviewer to decide again forever.
    private static boolean workflowGone(Throwable e) {
        for (Throwable t = e; t != null && t.getCause() != t; t = t.getCause()) {
            if (t instanceof WorkflowNotFoundException
                    || (t instanceof StatusRuntimeException sre
                            && sre.getStatus().getCode() == Status.Code.NOT_FOUND)) {
                return true;
            }
        }
        return false;
    }
}
