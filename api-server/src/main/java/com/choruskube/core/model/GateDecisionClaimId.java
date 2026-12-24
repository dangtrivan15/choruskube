package com.choruskube.core.model;

import java.io.Serializable;
import java.util.UUID;

public record GateDecisionClaimId(UUID nodeExecutionId, String claimId) implements Serializable {}
