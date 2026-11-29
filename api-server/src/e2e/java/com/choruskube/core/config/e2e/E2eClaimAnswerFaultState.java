package com.choruskube.core.config.e2e;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * Shared in-memory arm/disarm state between {@link E2eClaimAnswerFaultController} and {@link
 * E2eClaimAnswerFaultFilter}. Arming is per run and fires once: disarmed the instant the filter
 * acts on it, so a second claim answer for the same run is unaffected.
 */
@Component
@Profile("e2e")
public class E2eClaimAnswerFaultState {

    private final Set<UUID> armedRuns = ConcurrentHashMap.newKeySet();

    public void arm(UUID runId) {
        armedRuns.add(runId);
    }

    public boolean isArmed(UUID runId) {
        return armedRuns.contains(runId);
    }

    /** @return whether this call is the one that found it armed (so the caller fires exactly once) */
    public boolean disarm(UUID runId) {
        return armedRuns.remove(runId);
    }
}
