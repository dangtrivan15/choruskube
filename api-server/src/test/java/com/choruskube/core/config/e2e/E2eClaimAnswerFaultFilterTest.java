package com.choruskube.core.config.e2e;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.PrintWriter;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * A pure unit test: the filter's own behavior (pass-through, arm/disarm, response replacement) is
 * provable with mocked servlet objects and no Spring context. Whether the handler it lets through
 * actually wrote to the database is exercised by the real end-to-end suite — this test instead
 * proves the one thing scoped to the filter: the real handler ran (the mock chain's doFilter fired)
 * before the response it produced was discarded.
 */
class E2eClaimAnswerFaultFilterTest {

    private E2eClaimAnswerFaultState state;
    private E2eClaimAnswerFaultFilter filter;
    private HttpServletRequest request;
    private HttpServletResponse response;
    private FilterChain chain;
    private PrintWriter writer;

    private static final UUID RUN_ID = UUID.randomUUID();
    private static final String CLAIM_PATH =
            "/internal/runs/" + RUN_ID + "/node-executions/" + UUID.randomUUID() + "/gate-decision/claim";

    @BeforeEach
    void setUp() throws Exception {
        state = new E2eClaimAnswerFaultState();
        filter = new E2eClaimAnswerFaultFilter(state);
        request = mock(HttpServletRequest.class);
        response = mock(HttpServletResponse.class);
        chain = mock(FilterChain.class);
        writer = mock(PrintWriter.class);
        when(response.getWriter()).thenReturn(writer);
    }

    @Test
    void unarmedRun_passesThroughUntouched() throws Exception {
        when(request.getRequestURI()).thenReturn(CLAIM_PATH);

        filter.doFilterInternal(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
    }

    @Test
    void differentPath_passesThroughUntouchedEvenWhenArmed() throws Exception {
        state.arm(RUN_ID);
        when(request.getRequestURI())
                .thenReturn(
                        "/internal/runs/" + RUN_ID + "/node-executions/" + UUID.randomUUID() + "/gate-finalize/held");

        filter.doFilterInternal(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
        assertThat(state.isArmed(RUN_ID)).isTrue();
    }

    @Test
    void armedRun_claimPath_runsTheRealHandlerThenAnswers500Once() throws Exception {
        state.arm(RUN_ID);
        when(request.getRequestURI()).thenReturn(CLAIM_PATH);
        when(response.isCommitted()).thenReturn(false);

        // Simulates the real claim handler: it ran (and, in the real app, committed its
        // transaction) and wrote a success response into the wrapper this filter installed.
        doAnswer(invocation -> {
                    HttpServletResponse wrapped = invocation.getArgument(1);
                    wrapped.setStatus(HttpServletResponse.SC_OK);
                    wrapped.getWriter().write("{\"result\":\"ok\"}");
                    return null;
                })
                .when(chain)
                .doFilter(any(), any());

        filter.doFilterInternal(request, response, chain);

        verify(chain).doFilter(eq(request), any());
        verify(response).reset();
        verify(response).setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
        verify(writer).write("e2e: simulated claim-answer fault");
        assertThat(state.isArmed(RUN_ID)).as("disarmed after firing once").isFalse();
    }

    @Test
    void secondClaimAfterFiring_isUnarmedAndPassesThrough() throws Exception {
        state.arm(RUN_ID);
        when(request.getRequestURI()).thenReturn(CLAIM_PATH);
        when(response.isCommitted()).thenReturn(false);

        filter.doFilterInternal(request, response, chain);
        assertThat(state.isArmed(RUN_ID)).isFalse();

        org.mockito.Mockito.clearInvocations(chain, response);
        filter.doFilterInternal(request, response, chain);

        verify(chain).doFilter(request, response);
        verify(response, never()).setStatus(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
    }
}
