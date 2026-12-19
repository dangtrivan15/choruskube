package com.choruskube.core.dto;

import java.util.List;
import java.util.UUID;

/**
 * The repos a completed run touched, for the orchestrator to carry through to the Worker's
 * branch-cleanup step. Read-only: resolves no credential and makes no GitHub call.
 */
public record BranchCleanupPlanResponse(List<Repo> repos) {

    /**
     * @param mergedTaskIds the run's Tasks merged in this repo, whose Task branches the Worker deletes
     *     whatever they compare as; any other Task branch goes only when it is not ahead
     */
    public record Repo(UUID gitRepoId, String ownerRepo, String defaultBranch, List<UUID> mergedTaskIds) {}
}
