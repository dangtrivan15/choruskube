package com.choruskube.core.dto;

import jakarta.validation.constraints.NotBlank;

/** A branch built for one Task in one repository, at the commit the agent reported. */
public record StoryTaskBranch(
        @NotBlank String repo,
        @NotBlank String branch,
        @NotBlank String sha) {}
