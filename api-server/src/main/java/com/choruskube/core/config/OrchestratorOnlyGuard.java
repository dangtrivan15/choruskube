package com.choruskube.core.config;

import com.choruskube.core.exception.ForbiddenException;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Narrows one internal route to the orchestrator's own credential. {@link InternalAuthFilter} also
 * admits an agent's {@code JOB_SECRET} and a Worker credential on every route of an execution's
 * window; a handler calling {@link #require} refuses both with 403. It reads the same settings as
 * the filter, so it is off exactly when internal auth is (no hash configured) and only logs in
 * {@code warn} mode. See docs/decisions/2026-12-24---02-a-gate-decision-is-claimed-only-by-the-orchestrator.md.
 */
@Component
public class OrchestratorOnlyGuard {

    static final String REFUSED = "Only the orchestrator may call this route";

    private static final Logger log = LoggerFactory.getLogger(OrchestratorOnlyGuard.class);
    private static final String BEARER = "Bearer ";

    private final String orchestratorSecretHash;
    private final String authMode;

    public OrchestratorOnlyGuard(
            @Value("${internal.auth.orchestrator-secret-hash:}") String orchestratorSecretHash,
            @Value("${internal.auth.mode:enforce}") String authMode) {
        this.orchestratorSecretHash = orchestratorSecretHash;
        this.authMode = authMode;
    }

    /** Returns when {@code request} carries the orchestrator secret; throws {@link ForbiddenException} otherwise. */
    public void require(HttpServletRequest request) {
        if (orchestratorSecretHash == null || orchestratorSecretHash.isBlank() || isOrchestrator(request)) {
            return;
        }
        if ("warn".equalsIgnoreCase(authMode)) {
            log.warn("ORCHESTRATOR_ONLY_WARN: {} {}", request.getMethod(), request.getRequestURI());
            return;
        }
        log.error("ORCHESTRATOR_ONLY_REJECT: {} {}", request.getMethod(), request.getRequestURI());
        throw new ForbiddenException(REFUSED);
    }

    /**
     * Whether {@code request} may do what only the orchestrator may, without refusing the rest of
     * the request: true exactly when {@link #require} would return.
     */
    public boolean admits(HttpServletRequest request) {
        if (orchestratorSecretHash == null || orchestratorSecretHash.isBlank() || isOrchestrator(request)) {
            return true;
        }
        if ("warn".equalsIgnoreCase(authMode)) {
            log.warn("ORCHESTRATOR_ONLY_WARN: {} {}", request.getMethod(), request.getRequestURI());
            return true;
        }
        return false;
    }

    private boolean isOrchestrator(HttpServletRequest request) {
        String header = request.getHeader("Authorization");
        if (header == null || !header.startsWith(BEARER)) {
            return false;
        }
        String tokenHash = InternalAuthFilter.sha256Hex(header.substring(BEARER.length()));
        return MessageDigest.isEqual(
                tokenHash.getBytes(StandardCharsets.UTF_8), orchestratorSecretHash.getBytes(StandardCharsets.UTF_8));
    }
}
