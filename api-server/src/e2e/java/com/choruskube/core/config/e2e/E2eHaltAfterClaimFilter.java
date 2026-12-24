package com.choruskube.core.config.e2e;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.ContentCachingResponseWrapper;

/**
 * Lets an end-to-end spec crash the api-server at the worst moment of a gate decision: once armed for
 * a gate, the first claim of its decision that succeeds halts the JVM after the claim's transaction
 * has committed and before any byte of the reply leaves the process. The orchestrator's claim
 * activity and the reviewer's click both lose their connection, and the gate must still finish.
 */
@Component
@Profile("e2e")
public class E2eHaltAfterClaimFilter extends OncePerRequestFilter {

    private static final Logger logger = LoggerFactory.getLogger(E2eHaltAfterClaimFilter.class);

    private final AtomicReference<UUID> armed = new AtomicReference<>();

    /** Halts the process after the next successful claim of {@code gateExecId}'s decision. */
    public void arm(UUID gateExecId) {
        armed.set(gateExecId);
    }

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        UUID gate = armed.get();
        String uri = request.getRequestURI();
        return gate == null
                || !"POST".equals(request.getMethod())
                || !uri.startsWith("/internal/runs/")
                || !uri.endsWith("/node-executions/" + gate + "/claim-decision");
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        // The reply is held in memory, so nothing of it is sent before the halt.
        ContentCachingResponseWrapper held = new ContentCachingResponseWrapper(response);
        chain.doFilter(request, held);
        UUID gate = armed.get();
        if (gate != null && held.getStatus() / 100 == 2 && armed.compareAndSet(gate, null)) {
            logger.warn("e2e fault: halting the api-server after the claim of gate {}'s decision", gate);
            Runtime.getRuntime().halt(1);
        }
        held.copyBodyToResponse();
    }
}
