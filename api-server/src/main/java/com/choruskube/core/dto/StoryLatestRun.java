package com.choruskube.core.dto;

import java.util.UUID;

/** A Story's newest run of the Story Run template, whatever its status. */
public record StoryLatestRun(UUID id, String status) {}
