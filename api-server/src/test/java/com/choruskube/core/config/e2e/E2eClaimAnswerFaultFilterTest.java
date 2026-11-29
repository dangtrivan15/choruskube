package com.choruskube.core.config.e2e;

import static org.assertj.core.api.Assertions.assertThat;

import jakarta.servlet.FilterChain;
import jakarta.servlet.http.HttpServletResponse;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/**
 * The filter alone, on Spring's servlet test doubles: whether the handler it lets through wrote to
 * the database is the end-to-end suite's to prove; this proves the handler ran before its answer
 * was replaced, and that its answer never reached the client.
 */
class E2eClaimAnswerFaultFilterTest {

    private static final UUID RUN_ID = UUID.randomUUID();
    private static final String CLAIM_PATH =
            "/internal/runs/" + RUN_ID + "/node-executions/" + UUID.randomUUID() + "/gate-decision/claim";
    private static final String HANDLER_BODY = "{\"approvalId\":\"a\"}";

    private E2eClaimAnswerFaultState state;
    private E2eClaimAnswerFaultFilter filter;
    private AtomicInteger handlerRuns;
    private FilterChain handler;

    @BeforeEach
    void setUp() {
        state = new E2eClaimAnswerFaultState();
        filter = new E2eClaimAnswerFaultFilter(state);
        handlerRuns = new AtomicInteger();
        handler = (req, res) -> {
            handlerRuns.incrementAndGet();
            HttpServletResponse http = (HttpServletResponse) res;
            http.setStatus(HttpServletResponse.SC_OK);
            http.getWriter().write(HANDLER_BODY);
        };
    }

    private MockHttpServletResponse send(String path) throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", path);
        MockHttpServletResponse response = new MockHttpServletResponse();
        filter.doFilterInternal(request, response, handler);
        return response;
    }

    @Test
    void unarmedRun_passesThroughUntouched() throws Exception {
        MockHttpServletResponse response = send(CLAIM_PATH);

        assertThat(response.getStatus()).isEqualTo(HttpServletResponse.SC_OK);
        assertThat(response.getContentAsString()).isEqualTo(HANDLER_BODY);
    }

    @Test
    void differentPath_passesThroughUntouchedEvenWhenArmed() throws Exception {
        state.arm(RUN_ID);

        MockHttpServletResponse response =
                send("/internal/runs/" + RUN_ID + "/node-executions/" + UUID.randomUUID() + "/gate-finalize/held");

        assertThat(response.getContentAsString()).isEqualTo(HANDLER_BODY);
        assertThat(state.isArmed(RUN_ID)).isTrue();
    }

    @Test
    void pathThatOnlyEndsLikeTheClaimRoute_passesThroughEvenWhenArmed() throws Exception {
        state.arm(RUN_ID);

        MockHttpServletResponse response = send("/api/v1/proxy" + CLAIM_PATH);

        assertThat(response.getContentAsString()).isEqualTo(HANDLER_BODY);
        assertThat(state.isArmed(RUN_ID)).isTrue();
    }

    @Test
    void armedRun_claimPath_runsTheRealHandler_thenAnswers500WithoutItsBody() throws Exception {
        state.arm(RUN_ID);

        MockHttpServletResponse response = send(CLAIM_PATH);

        assertThat(handlerRuns).hasValue(1);
        assertThat(response.getStatus()).isEqualTo(HttpServletResponse.SC_INTERNAL_SERVER_ERROR);
        assertThat(response.getContentAsString()).isEqualTo("e2e: simulated claim-answer fault");
        assertThat(state.isArmed(RUN_ID)).as("disarmed after firing once").isFalse();
    }

    @Test
    void secondClaimAfterFiring_isUnarmedAndPassesThrough() throws Exception {
        state.arm(RUN_ID);
        send(CLAIM_PATH);

        MockHttpServletResponse retry = send(CLAIM_PATH);

        assertThat(handlerRuns).hasValue(2);
        assertThat(retry.getStatus()).isEqualTo(HttpServletResponse.SC_OK);
        assertThat(retry.getContentAsString()).isEqualTo(HANDLER_BODY);
    }
}
