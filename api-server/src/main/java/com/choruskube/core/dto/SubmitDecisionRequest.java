package com.choruskube.core.dto;

/**
 * An agent node's decision. {@code storyCommitCheck} is {@code "passed"} when the driver ran a
 * Story run's commit check for this execution and it passed; null otherwise.
 */
public record SubmitDecisionRequest(String decision, String storyCommitCheck) {}
