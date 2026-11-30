package com.choruskube.core.model.enums;

import java.util.Arrays;

/**
 * Each type's cap on a node's {@code timeout_seconds}, mirrored by the {@code chk_timeout_seconds} CHECK on
 * {@code node_definition}: a cap raised here alone is still refused by the database.
 */
public enum ExecutorType {
    // An agent or script node's timeout is its workload's deadline, so a higher cap lets a stuck one run longer.
    ai(86_400),
    // A human node runs no workload while it waits.
    human(604_800),
    both(86_400),
    script(86_400);

    private final int maxTimeoutSeconds;

    ExecutorType(int maxTimeoutSeconds) {
        this.maxTimeoutSeconds = maxTimeoutSeconds;
    }

    public int maxTimeoutSeconds() {
        return maxTimeoutSeconds;
    }

    /** The cap of the type with this exact name; a name no type has gets the lowest cap of any type. */
    public static int maxTimeoutSeconds(String name) {
        return Arrays.stream(values())
                .filter(t -> t.name().equals(name))
                .findFirst()
                .map(ExecutorType::maxTimeoutSeconds)
                .orElseGet(() -> Arrays.stream(values())
                        .mapToInt(ExecutorType::maxTimeoutSeconds)
                        .min()
                        .orElseThrow());
    }
}
