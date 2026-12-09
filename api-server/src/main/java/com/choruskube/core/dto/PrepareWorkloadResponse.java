package com.choruskube.core.dto;

import java.util.Map;

/** What a Worker needs to launch a workload itself, resolved server-side (DB + config access). */
public record PrepareWorkloadResponse(
        String image,
        boolean enableDocker,
        String dindImage,
        String agentMemoryRequest,
        String dindMemoryRequest,
        boolean memoryCeilingExempt,
        String claudeOAuthToken,
        RegistryCredentialsDto registryCredentials,
        String namespace,
        String serviceAccount,
        Map<String, String> modelCredentials) {

    public record RegistryCredentialsDto(String host, String username, String password) {}
}
