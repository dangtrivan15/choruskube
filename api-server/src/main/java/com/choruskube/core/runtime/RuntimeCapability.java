package com.choruskube.core.runtime;

import java.util.Arrays;

/** What an agent runtime can do beyond running a prompt; each is named by its {@link #wire()} form in configuration. */
public enum RuntimeCapability {
    REPO_SESSIONS("repo_sessions"),
    RESUME("resume"),
    QUOTA_PARK("quota_park"),
    EFFORT("effort"),
    SKILLS("skills"),
    RESET("reset");

    private final String wire;

    RuntimeCapability(String wire) {
        this.wire = wire;
    }

    public String wire() {
        return wire;
    }

    public static RuntimeCapability fromWire(String value) {
        return Arrays.stream(values())
                .filter(c -> c.wire.equals(value))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("Unknown runtime capability '" + value + "'"));
    }
}
