package com.choruskube.core.model;

import com.fasterxml.jackson.annotation.JsonCreator;
import com.fasterxml.jackson.annotation.JsonValue;

/**
 * One of the credentials a Worker may hold and report the health of: its GitHub credential (App
 * or PAT), its model-vendor credential, or its registry login. The wire string is the contract a Worker
 * binary and this server agree on, so it is fixed here rather than derived from the enum name.
 */
public enum CredentialKind {
    GITHUB("github"),
    ANTHROPIC("anthropic"),
    REGISTRY("registry");

    private final String wire;

    CredentialKind(String wire) {
        this.wire = wire;
    }

    @JsonValue
    public String wire() {
        return wire;
    }

    /**
     * Throws on anything other than a known wire value — there is no default. {@code "claude"} is
     * read as {@link #ANTHROPIC}: a Worker built before the rename still reports it, and refusing
     * it would refuse that Worker's registration.
     */
    @JsonCreator
    public static CredentialKind fromWire(String value) {
        if ("claude".equals(value)) {
            return ANTHROPIC;
        }
        for (CredentialKind kind : values()) {
            if (kind.wire.equals(value)) {
                return kind;
            }
        }
        throw new IllegalArgumentException("Unknown credential kind: " + value);
    }
}
