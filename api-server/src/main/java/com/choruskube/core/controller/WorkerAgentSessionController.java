package com.choruskube.core.controller;

import com.choruskube.core.config.WorkerAuthFilter;
import com.choruskube.core.exception.BadRequestException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.AgentSession;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.service.AgentSessionService;
import com.choruskube.core.service.SingleFleetWorkerAuthorizer;
import com.choruskube.core.service.WorkerAuthorizer;
import com.choruskube.core.util.NodeExecutionUtil;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.time.Instant;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * A Worker's view of the warm-pod registry. Every route names its run and a session id is accepted
 * only for the run in its path, so a Worker authorized for one run cannot drive another's session.
 * Pod tokens arrive already hashed: the api-server only ever compares hashes.
 */
@RestController
@RequestMapping("/worker/runs/{runId}")
public class WorkerAgentSessionController {

    public record CreateRequest(String launchSpec, String tokenHash, UUID firstNodeExecutionId, Instant deadlineAt) {}

    public record ClaimRequest(String launchSpec, UUID nodeExecutionId, JsonNode work) {}

    public record TokenRequest(String tokenHash, UUID nodeExecutionId) {}

    public record AckRequest(String tokenHash, UUID nodeExecutionId, String jobSecretHash) {}

    public record VerifyRequest(String jobSecretHash) {}

    public record PodRequest(String podName) {}

    public record EndedResponse(boolean ended) {}

    public record FinishedRequest(UUID nodeExecutionId, boolean ok) {}

    public record AbandonRequest(UUID nodeExecutionId) {}

    public record DeadlineRequest(Instant deadlineAt) {}

    public record IdResponse(UUID id) {}

    public record SessionResponse(
            String state,
            String podName,
            boolean hello,
            UUID boundNodeExecutionId,
            JsonNode work,
            boolean workAcknowledged,
            String workSecretHash,
            String tokenHash,
            boolean runFinished,
            Instant deadlineAt) {}

    private final WorkerAuthorizer authorizer;
    private final AgentSessionService sessions;
    private final NodeExecutionRepository execs;
    private final ObjectMapper json;

    public WorkerAgentSessionController(
            ObjectProvider<WorkerAuthorizer> authorizerProvider,
            @Value("${worker.registration.token:}") String registrationToken,
            AgentSessionService sessions,
            NodeExecutionRepository execs,
            ObjectMapper json) {
        this.authorizer = authorizerProvider.getIfAvailable(() -> new SingleFleetWorkerAuthorizer(registrationToken));
        this.sessions = sessions;
        this.execs = execs;
        this.json = json;
    }

    @PostMapping("/agent-sessions")
    public ResponseEntity<IdResponse> create(
            HttpServletRequest http, @PathVariable UUID runId, @RequestBody CreateRequest request) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        required(request.launchSpec(), "launchSpec");
        required(request.tokenHash(), "tokenHash");
        required(request.firstNodeExecutionId(), "firstNodeExecutionId");
        required(request.deadlineAt(), "deadlineAt");
        requireExecInRun(runId, request.firstNodeExecutionId());
        UUID id = sessions.create(
                runId, request.launchSpec(), request.tokenHash(), request.firstNodeExecutionId(), request.deadlineAt());
        return ResponseEntity.ok(new IdResponse(id));
    }

    @PostMapping("/agent-sessions/claim")
    public ResponseEntity<IdResponse> claim(
            HttpServletRequest http, @PathVariable UUID runId, @RequestBody ClaimRequest request) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        required(request.launchSpec(), "launchSpec");
        required(request.nodeExecutionId(), "nodeExecutionId");
        if (request.work() != null && request.work().path("env").has("JOB_SECRET")) {
            throw new BadRequestException("work must not carry a node secret");
        }
        requireExecInRun(runId, request.nodeExecutionId());
        String work = request.work() == null ? "{}" : request.work().toString();
        return sessions.claim(runId, request.launchSpec(), request.nodeExecutionId(), work)
                .map(id -> ResponseEntity.ok(new IdResponse(id)))
                .orElseGet(() -> ResponseEntity.noContent().build());
    }

    @GetMapping("/node-executions/{nodeExecId}/agent-session")
    public ResponseEntity<IdResponse> byExecution(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID nodeExecId) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        return sessions.findByExecution(runId, nodeExecId)
                .map(s -> ResponseEntity.ok(new IdResponse(s.getId())))
                .orElseThrow(() -> new NotFoundException("Agent session not found for execution: " + nodeExecId));
    }

    @GetMapping("/agent-sessions/{id}")
    public ResponseEntity<SessionResponse> get(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        AgentSession s = owned(runId, id);
        return ResponseEntity.ok(new SessionResponse(
                s.getState(),
                s.getPodName(),
                s.isHello(),
                s.getBoundNodeExecutionId(),
                parse(s.getWork()),
                s.isWorkAcknowledged(),
                s.getWorkSecretHash(),
                s.getTokenHash(),
                sessions.runFinished(runId),
                s.getDeadlineAt()));
    }

    @PostMapping("/agent-sessions/{id}/hello")
    public ResponseEntity<Void> hello(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody TokenRequest r) {
        return transition(http, runId, id, () -> sessions.hello(id, required(r.tokenHash(), "tokenHash")));
    }

    @PostMapping("/agent-sessions/{id}/ack")
    public ResponseEntity<Void> ack(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody AckRequest r) {
        return transition(
                http,
                runId,
                id,
                () -> sessions.acknowledge(
                        id,
                        required(r.tokenHash(), "tokenHash"),
                        required(r.nodeExecutionId(), "nodeExecutionId"),
                        required(r.jobSecretHash(), "jobSecretHash")));
    }

    @PostMapping("/agent-sessions/{id}/release")
    public ResponseEntity<Void> release(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody TokenRequest r) {
        return transition(http, runId, id, () -> sessions.release(id, required(r.tokenHash(), "tokenHash")));
    }

    @PostMapping("/agent-sessions/{id}/end")
    public ResponseEntity<Void> end(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody TokenRequest r) {
        return transition(http, runId, id, () -> sessions.end(id, required(r.tokenHash(), "tokenHash")));
    }

    @PostMapping("/agent-sessions/{id}/abandon")
    public ResponseEntity<Void> abandon(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody AbandonRequest r) {
        return transition(
                http, runId, id, () -> sessions.abandon(id, required(r.nodeExecutionId(), "nodeExecutionId")));
    }

    @PostMapping("/agent-sessions/{id}/finished")
    public ResponseEntity<Void> finished(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody FinishedRequest r) {
        return transition(
                http, runId, id, () -> sessions.finished(id, required(r.nodeExecutionId(), "nodeExecutionId"), r.ok()));
    }

    @PutMapping("/agent-sessions/{id}/deadline")
    public ResponseEntity<Void> deadline(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody DeadlineRequest r) {
        return transition(http, runId, id, () -> sessions.moveDeadline(id, required(r.deadlineAt(), "deadlineAt")));
    }

    @PutMapping("/agent-sessions/{id}/pod")
    public ResponseEntity<Void> pod(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id, @RequestBody PodRequest r) {
        return transition(http, runId, id, () -> sessions.setPodName(id, required(r.podName(), "podName")));
    }

    /** Run-scoped by the interceptor: a foreign run's execution is a 404 before this runs. */
    @PostMapping("/node-executions/{nodeExecId}/agent-session/end")
    public ResponseEntity<EndedResponse> endForExecution(
            HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID nodeExecId) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        return ResponseEntity.ok(new EndedResponse(sessions.endForExecution(runId, nodeExecId)));
    }

    /**
     * Run-scoped by the interceptor. Every refusal of the hash this route makes is the same 404,
     * so it never says which part failed.
     */
    @PostMapping("/node-executions/{nodeExecId}/agent-session/verify")
    public ResponseEntity<Void> verify(
            HttpServletRequest http,
            @PathVariable UUID runId,
            @PathVariable UUID nodeExecId,
            @RequestBody VerifyRequest r) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        if (!sessions.nodeSecretValid(runId, nodeExecId, required(r.jobSecretHash(), "jobSecretHash"))) {
            throw new NotFoundException("Node secret not valid");
        }
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/agent-sessions/{id}/touch")
    public ResponseEntity<Void> touch(HttpServletRequest http, @PathVariable UUID runId, @PathVariable UUID id) {
        return transition(http, runId, id, () -> sessions.touch(id));
    }

    /** 204 when the change applied, 409 when it did not: the Worker reads 409 as a guarded move that lost. */
    private ResponseEntity<Void> transition(HttpServletRequest http, UUID runId, UUID id, BooleanSupplier change) {
        if (!authorize(http, runId)) {
            return unauthorized();
        }
        owned(runId, id);
        return change.getAsBoolean()
                ? ResponseEntity.noContent().build()
                : ResponseEntity.status(HttpStatus.CONFLICT).build();
    }

    /** Answers 400 for a missing field, or a blank string one. */
    private static <T> T required(T value, String field) {
        if (value == null || (value instanceof String text && text.isBlank())) {
            throw new BadRequestException(field + " is required");
        }
        return value;
    }

    /** A missing and a foreign execution answer alike, so a session is never bound across runs. */
    private void requireExecInRun(UUID runId, UUID execId) {
        NodeExecution exec = execs.findById(execId).orElseThrow(() -> NodeExecutionUtil.notFound(execId));
        NodeExecutionUtil.requireInRun(exec, runId);
    }

    /** A foreign run's session answers exactly like a missing one. */
    private AgentSession owned(UUID runId, UUID id) {
        return sessions.find(id)
                .filter(s -> runId.equals(s.getWorkflowRunId()))
                .orElseThrow(() -> new NotFoundException("Agent session not found: " + id));
    }

    private JsonNode parse(String work) {
        if (work == null) {
            return null;
        }
        try {
            return json.readTree(work);
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Stored session work is not JSON", e);
        }
    }

    private boolean authorize(HttpServletRequest http, UUID runId) {
        String credential = (String) http.getAttribute(WorkerAuthFilter.FLEET_TOKEN_ATTRIBUTE);
        if (credential == null || credential.isBlank()) {
            return false;
        }
        authorizer.requireMayActOn(credential, runId);
        return true;
    }

    private static <T> ResponseEntity<T> unauthorized() {
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
    }
}
