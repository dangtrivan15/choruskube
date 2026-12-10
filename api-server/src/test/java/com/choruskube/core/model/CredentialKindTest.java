package com.choruskube.core.model;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

class CredentialKindTest {

    @Test
    void wire_roundTripsTheConfiguredStrings() {
        assertThat(CredentialKind.GITHUB.wire()).isEqualTo("github");
        assertThat(CredentialKind.ANTHROPIC.wire()).isEqualTo("anthropic");
        assertThat(CredentialKind.REGISTRY.wire()).isEqualTo("registry");

        assertThat(CredentialKind.fromWire("github")).isEqualTo(CredentialKind.GITHUB);
        assertThat(CredentialKind.fromWire("anthropic")).isEqualTo(CredentialKind.ANTHROPIC);
        assertThat(CredentialKind.fromWire("registry")).isEqualTo(CredentialKind.REGISTRY);
    }

    @Test
    void fromWire_claude_isUnknown() {
        assertThatThrownBy(() -> CredentialKind.fromWire("claude"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("claude");
    }

    @Test
    void fromWire_telepathy_throws() {
        assertThatThrownBy(() -> CredentialKind.fromWire("telepathy")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void json_writesAnthropicAsItsWireValue() throws Exception {
        assertThat(new com.fasterxml.jackson.databind.ObjectMapper().writeValueAsString(CredentialKind.ANTHROPIC))
                .isEqualTo("\"anthropic\"");
    }

    @Test
    void fromWire_unknownValue_throws() {
        assertThatThrownBy(() -> CredentialKind.fromWire("bogus")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void fromWire_wrongCase_throws() {
        assertThatThrownBy(() -> CredentialKind.fromWire("GitHub")).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void fromWire_nullOrEmpty_throws() {
        assertThatThrownBy(() -> CredentialKind.fromWire(null)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> CredentialKind.fromWire("")).isInstanceOf(IllegalArgumentException.class);
    }
}
