package com.choruskube.core.dto;

import java.util.UUID;

/** The Story a run with a Story and no Task works on, with that Story's Epic. */
public record RunStorySummary(UUID id, String title, UUID epicId, String epicTitle) {}
