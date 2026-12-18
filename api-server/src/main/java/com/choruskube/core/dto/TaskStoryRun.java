package com.choruskube.core.dto;

import java.util.UUID;

/** A Task's row in the live Story run whose set holds it: that run, and the Task's state in it. */
public record TaskStoryRun(UUID runId, String state) {}
