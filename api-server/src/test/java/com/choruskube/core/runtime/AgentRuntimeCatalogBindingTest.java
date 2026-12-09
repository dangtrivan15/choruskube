package com.choruskube.core.runtime;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import java.util.Set;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class AgentRuntimeCatalogBindingTest extends SharedContextTest {

    @Autowired
    AgentRuntimeCatalog catalog;

    @Test
    void shippedCatalog_defaultsToClaudeCodeWithEveryCapability() {
        AgentRuntime runtime = catalog.defaultRuntime();

        assertThat(runtime.name()).isEqualTo("claude-code");
        assertThat(runtime.modelVendor()).isEqualTo("anthropic");
        assertThat(runtime.capabilities()).isEqualTo(Set.of(RuntimeCapability.values()));
    }
}
