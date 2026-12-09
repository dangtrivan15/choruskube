package com.choruskube.core.runtime;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.exception.UnknownAgentRuntimeException;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

class AgentRuntimeCatalogTest {

    private static final AgentRuntimeProperties.Entry CLAUDE =
            new AgentRuntimeProperties.Entry("anthropic", List.of("resume", "skills"));

    private static AgentRuntimeCatalog catalog() {
        return new AgentRuntimeCatalog(new AgentRuntimeProperties(
                "claude-code",
                Map.of("claude-code", CLAUDE, "mock", new AgentRuntimeProperties.Entry("none", List.of()))));
    }

    private static AgentRuntimeCatalog catalogWith(String name, AgentRuntimeProperties.Entry entry) {
        return new AgentRuntimeCatalog(new AgentRuntimeProperties(name, Map.of(name, entry)));
    }

    @Test
    void resolve_nullOrBlank_isTheDefault() {
        AgentRuntimeCatalog catalog = catalog();

        assertThat(catalog.resolve(null)).isSameAs(catalog.defaultRuntime());
        assertThat(catalog.resolve("  ")).isSameAs(catalog.defaultRuntime());
        assertThat(catalog.resolve("mock").name()).isEqualTo("mock");
    }

    @Test
    void all_isSortedByName() {
        assertThat(catalog().all()).extracting(AgentRuntime::name).containsExactly("claude-code", "mock");
    }

    @Test
    void require_unknown_throwsNamingIt() {
        assertThatThrownBy(() -> catalog().require("nope"))
                .isInstanceOf(UnknownAgentRuntimeException.class)
                .hasMessage("Unknown agent runtime 'nope'");
    }

    @Test
    void startup_defaultNotInCatalog_fails() {
        assertThatThrownBy(() -> new AgentRuntimeCatalog(new AgentRuntimeProperties("missing", Map.of("a", CLAUDE))))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("executor.default-runtime");
    }

    @Test
    void startup_badName_fails() {
        assertThatThrownBy(() -> catalogWith("Bad_Name", CLAUDE))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Bad_Name");
    }

    @Test
    void startup_digitLeadingNameAndVendor_areAccepted() {
        AgentRuntimeCatalog c = catalogWith("2fa-agent", new AgentRuntimeProperties.Entry("3rd-party", List.of()));

        assertThat(c.require("2fa-agent").modelVendor()).isEqualTo("3rd-party");
    }

    @Test
    void startup_badVendor_fails() {
        assertThatThrownBy(() -> catalogWith("a", new AgentRuntimeProperties.Entry("", List.of())))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> catalogWith("a", new AgentRuntimeProperties.Entry("Anthropic", List.of())))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    void startup_unknownCapability_fails() {
        assertThatThrownBy(() -> catalogWith("a", new AgentRuntimeProperties.Entry("anthropic", List.of("telepathy"))))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("telepathy");
    }

    @Test
    void ofRunInputs_absentRuntime_isDefaultWithItsVendor() {
        assertThat(catalog().ofRunInputs(null)).isEqualTo(new RunRuntime("claude-code", "anthropic"));
        assertThat(catalog().ofRunInputs(Map.of())).isEqualTo(new RunRuntime("claude-code", "anthropic"));
    }

    @Test
    void ofRunInputs_presentRuntimeAndVendor_returnedVerbatim_evenWhenNotInCatalog() {
        RunRuntime r = catalog().ofRunInputs(Map.of("runtime", "retired", "model_vendor", "acme"));

        assertThat(r).isEqualTo(new RunRuntime("retired", "acme"));
    }

    @Test
    void ofRunInputs_runtimeWithoutVendor_takesCatalogVendor() {
        assertThat(catalog().ofRunInputs(Map.of("runtime", "mock"))).isEqualTo(new RunRuntime("mock", "none"));
    }

    @Test
    void none_hasNoModel() {
        assertThat(new AgentRuntime("mock", "none", Set.of()).hasModel()).isFalse();
        assertThat(new AgentRuntime("c", "anthropic", Set.of()).hasModel()).isTrue();
    }
}
