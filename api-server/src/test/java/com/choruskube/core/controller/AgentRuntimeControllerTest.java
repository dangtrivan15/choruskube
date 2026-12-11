package com.choruskube.core.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

class AgentRuntimeControllerTest extends SharedContextTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void list_answersTheDefaultAndEveryCatalogRuntime() throws Exception {
        mockMvc.perform(get("/api/v1/agent-runtimes"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.defaultRuntime").value("claude-code"))
                .andExpect(jsonPath("$.runtimes.length()").value(1))
                .andExpect(jsonPath("$.runtimes[0].name").value("claude-code"))
                .andExpect(jsonPath("$.runtimes[0].modelVendor").value("anthropic"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[0]").value("effort"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[1]").value("quota_park"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[2]").value("repo_sessions"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[3]").value("reset"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[4]").value("resume"))
                .andExpect(jsonPath("$.runtimes[0].capabilities[5]").value("skills"))
                .andExpect(jsonPath("$.runtimes[0].capabilities.length()").value(6));
    }
}
