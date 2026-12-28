package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.options;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.cors.CorsConfigurationSource;

/**
 * The allowed-origins list, and the open-mode security chain that enforces it: the web UI is served from
 * its own address and calls the API across origins, so the browser reads a reply only when its page's
 * origin is listed.
 */
@TestPropertySource(properties = "cors.allowed-origins=https://choruskube.com,http://localhost:13000")
class CorsConfigurationSourceTest extends SharedContextTest {

    private static final String LISTED = "http://localhost:13000";

    @Autowired
    private CorsConfigurationSource corsConfigurationSource;

    @Autowired
    private MockMvc mockMvc;

    @Test
    void allowsLandingOriginAndDevOrigin() {
        var req = new MockHttpServletRequest("OPTIONS", "/api/public/v1/landing-metrics");
        var config = corsConfigurationSource.getCorsConfiguration(req);
        assertThat(config).isNotNull();
        assertThat(config.getAllowedOrigins()).contains("https://choruskube.com", "http://localhost:13000");
        // The endpoint inherits the existing bean's allow-credentials flag (used by the
        // authenticated app, harmless for the anonymous public endpoint).
        assertThat(config.getAllowCredentials()).isTrue();
    }

    @Test
    void aListedOriginsPreflightIsAnswered() throws Exception {
        mockMvc.perform(options("/api/v1/graph-templates")
                        .header("Origin", LISTED)
                        .header("Access-Control-Request-Method", "POST")
                        .header("Access-Control-Request-Headers", "content-type"))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", LISTED));
    }

    @Test
    void aListedOriginReadsTheReply() throws Exception {
        mockMvc.perform(get("/api/v1/graph-templates").header("Origin", LISTED))
                .andExpect(status().isOk())
                .andExpect(header().string("Access-Control-Allow-Origin", LISTED));
    }

    @Test
    void anUnlistedOriginIsRefused() throws Exception {
        mockMvc.perform(get("/api/v1/graph-templates").header("Origin", "https://some-other-site.example"))
                .andExpect(status().isForbidden());
    }

    @Test
    void aCallerSendingNoOriginIsUnaffected() throws Exception {
        mockMvc.perform(get("/api/v1/graph-templates"))
                .andExpect(status().isOk())
                .andExpect(header().doesNotExist("Access-Control-Allow-Origin"));
    }
}
