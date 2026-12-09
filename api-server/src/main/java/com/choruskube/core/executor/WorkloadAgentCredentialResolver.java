package com.choruskube.core.executor;

import jakarta.annotation.Nullable;
import java.util.UUID;

/**
 * Attaches the agent credentials (model-vendor credential, registry login) that a deployment brokers for a
 * run's workload. A deployment that brokers credentials for only some of where it runs decides,
 * per run, from where the run executes.
 *
 * <p>A Worker that holds its own credentials must receive none from here — see {@code
 * docs/decisions/2026-10-13---02-data-plane-credential-rule.md}.
 *
 * <p>The default is {@link NoWorkloadAgentCredentialResolver}.
 */
public interface WorkloadAgentCredentialResolver {

    /**
     * @param runId the run whose workload is being prepared
     * @param modelVendor the vendor of the model the run's agent calls, or {@code null} when the
     *     node launches no agent or the run's runtime has no model
     * @return the credentials to attach, or {@link WorkloadAgentCredentials#NONE} when this
     *     deployment has nothing to attach — never {@code null}. Must not return a model
     *     credential when {@code modelVendor} is null. May throw, and the throw fails the preparation rather
     *     than degrading to no credentials.
     */
    WorkloadAgentCredentials resolve(UUID runId, @Nullable String modelVendor);
}
