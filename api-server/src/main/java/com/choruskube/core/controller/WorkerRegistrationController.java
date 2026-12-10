package com.choruskube.core.controller;

import com.choruskube.core.config.WorkerAuthFilter;
import com.choruskube.core.dto.WorkerRegisterRequest;
import com.choruskube.core.dto.WorkerRegisterResponse;
import com.choruskube.core.service.SingleFleetWorkerRegistrar;
import com.choruskube.core.service.WorkerRegistrar;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import java.util.Map;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * The only API-server endpoint a Worker ever calls. Everything after registration is an outbound
 * long-poll to Temporal, which is what keeps the API server off the critical path of every step.
 *
 * <p>The route lives here, in core, so the published Worker image works against this server as it
 * does against any deployment that serves more than one Fleet — two implementations of one
 * endpoint could not both declare {@code /worker/register}, so what varies is the
 * {@link WorkerRegistrar} behind it, not the route.
 *
 * <p>No {@code @PreAuthorize}: like the {@code /internal/**} controllers, authentication is done
 * entirely in the filter and the registrar, not by method security.
 */
@RestController
@RequestMapping("/worker")
public class WorkerRegistrationController {

    private static final Logger log = LoggerFactory.getLogger(WorkerRegistrationController.class);

    private final WorkerRegistrar registrar;

    public WorkerRegistrationController(
            ObjectProvider<WorkerRegistrar> registrarProvider,
            @Value("${temporal.namespace}") String temporalNamespace,
            // A registering Worker is told the queue it should poll: the Worker queue, distinct
            // from the orchestrator's temporal.task-queue (the orchestrator refuses agent-step
            // activities). Falls back to temporal.task-queue when Worker and orchestrator share it.
            @Value("${temporal.worker-task-queue:${temporal.task-queue}}") String taskQueue,
            @Value("${worker.registration.token:}") String registrationToken) {
        this.registrar = registrarProvider.getIfAvailable(
                () -> new SingleFleetWorkerRegistrar(temporalNamespace, taskQueue, registrationToken));
    }

    @PostMapping("/register")
    public ResponseEntity<WorkerRegisterResponse> register(
            HttpServletRequest httpRequest, @Valid @RequestBody WorkerRegisterRequest request) {
        String token = (String) httpRequest.getAttribute(WorkerAuthFilter.FLEET_TOKEN_ATTRIBUTE);
        if (token == null || token.isBlank()) {
            // Defense in depth: WorkerAuthFilter guards /worker/** by raw-URI prefix, but Spring MVC
            // routes on the decoded path, so an encoded path (e.g. /%77orker/register) reaches here
            // unfiltered. Never assume a filter we cannot see from here actually ran.
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        return ResponseEntity.ok(registrar.register(token, request));
    }

    /**
     * Spring's default 400 body for an unreadable request says only "Failed to read request", which leaves a Worker
     * operator guessing. This returns the request's own validation message and nothing else.
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<Map<String, String>> unreadable(HttpMessageNotReadableException ex) {
        Throwable cause = ex.getCause();
        while (cause != null && !(cause instanceof IllegalArgumentException)) {
            cause = cause.getCause();
        }
        String error = Objects.requireNonNullElse(cause != null ? cause.getMessage() : null, "Failed to read request");
        String loggable = error.replaceAll("[\\r\\n]", " ");
        log.warn("Worker registration refused: {}", loggable.length() > 200 ? loggable.substring(0, 200) : loggable);
        return ResponseEntity.badRequest().body(Map.of("error", error));
    }
}
