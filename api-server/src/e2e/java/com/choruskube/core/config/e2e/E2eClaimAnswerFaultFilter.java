package com.choruskube.core.config.e2e;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.context.annotation.Profile;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.util.ContentCachingResponseWrapper;

/**
 * For an armed run's gate-decision claim route, lets the real handler run and commit its
 * transaction, then discards whatever it answered and writes a 500 once, so the claim step's retry
 * has to recognise a claim that already committed as its own. Every other request, and the retry
 * itself, passes through untouched.
 */
@Component
@Profile("e2e")
public class E2eClaimAnswerFaultFilter extends OncePerRequestFilter {

    private static final Pattern CLAIM_PATH =
            Pattern.compile("^/internal/runs/([0-9a-fA-F-]{36})/node-executions/[0-9a-fA-F-]{36}/gate-decision/claim$");

    private final E2eClaimAnswerFaultState state;

    public E2eClaimAnswerFaultFilter(E2eClaimAnswerFaultState state) {
        this.state = state;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        UUID runId = runIdOf(request.getRequestURI());
        // Consumed before the handler runs, so of two concurrent claims only one is answered 500.
        if (runId == null || !state.disarm(runId)) {
            chain.doFilter(request, response);
            return;
        }

        // Buffers the real handler's response instead of letting it reach the client, so the
        // transaction it committed is never visible through this response.
        ContentCachingResponseWrapper wrapper = new ContentCachingResponseWrapper(response);
        chain.doFilter(request, wrapper);

        if (!response.isCommitted()) {
            response.reset();
        }
        response.setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
        response.setContentType(MediaType.TEXT_PLAIN_VALUE);
        response.getWriter().write("e2e: simulated claim-answer fault");
        response.getWriter().flush();
    }

    private static UUID runIdOf(String uri) {
        Matcher matcher = CLAIM_PATH.matcher(uri);
        if (!matcher.find()) {
            return null;
        }
        try {
            return UUID.fromString(matcher.group(1));
        } catch (IllegalArgumentException e) {
            return null;
        }
    }
}
