package com.choruskube.core.executor;

import com.choruskube.core.runtime.RunRuntime;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public record ExecutionParams(
        UUID nodeExecutionId,
        UUID runId,
        UUID nodeId,
        String image,
        Map<String, Object> configJson,
        boolean enableDocker,
        String dindImage,
        String agentMemoryRequest,
        String dindMemoryRequest,
        List<CredentialSpec> nodeCredentials,
        IdentitySpec identity,
        RunRuntime runtime) {}
