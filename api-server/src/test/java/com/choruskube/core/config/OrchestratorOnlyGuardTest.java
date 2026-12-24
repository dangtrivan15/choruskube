package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.exception.ForbiddenException;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class OrchestratorOnlyGuardTest {

    private static final String SECRET = "test-orchestrator-secret";
    private static final String HASH = InternalAuthFilter.sha256Hex(SECRET);

    @Test
    void orchestratorSecret_isAdmitted() {
        assertThatCode(() -> new OrchestratorOnlyGuard(HASH, "enforce").require(bearer(SECRET)))
                .doesNotThrowAnyException();
    }

    @Test
    void anyOtherBearer_orNone_isForbidden() {
        OrchestratorOnlyGuard guard = new OrchestratorOnlyGuard(HASH, "enforce");

        assertThatThrownBy(() -> guard.require(bearer("an-agents-job-secret")))
                .isInstanceOf(ForbiddenException.class)
                .hasMessage(OrchestratorOnlyGuard.REFUSED);
        assertThatThrownBy(() -> guard.require(new MockHttpServletRequest("POST", "/internal/x")))
                .isInstanceOf(ForbiddenException.class);
        MockHttpServletRequest basic = new MockHttpServletRequest("POST", "/internal/x");
        basic.addHeader("Authorization", "Basic " + SECRET);
        assertThatThrownBy(() -> guard.require(basic)).isInstanceOf(ForbiddenException.class);
    }

    @Test
    void warnMode_admitsAnotherCaller_asTheFilterDoes() {
        assertThatCode(() -> new OrchestratorOnlyGuard(HASH, "warn").require(bearer("an-agents-job-secret")))
                .doesNotThrowAnyException();
    }

    @Test
    void noOrchestratorHashConfigured_admitsEveryCaller_asTheFilterDoes() {
        assertThatCode(() -> new OrchestratorOnlyGuard("", "enforce").require(bearer("anything")))
                .doesNotThrowAnyException();
        assertThatCode(() -> new OrchestratorOnlyGuard(null, "enforce").require(bearer("anything")))
                .doesNotThrowAnyException();
    }

    private static MockHttpServletRequest bearer(String token) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/internal/x");
        request.addHeader("Authorization", "Bearer " + token);
        return request;
    }
}
