package com.choruskube.core.service;

import com.choruskube.core.dto.BranchCleanupPlanResponse;
import com.choruskube.core.dto.GraphRuntimeSnapshotResponse;
import com.choruskube.core.dto.StoryTaskBranch;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.StoryRunTask;
import com.choruskube.core.model.enums.StoryTaskState;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.StoryRunTaskRepository;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Plans the run-end branch cleanup: a read-only list of a completed run's repos, each with the
 * story-run Tasks merged in it, for the orchestrator to carry to the run's Worker, which holds the
 * credential, compares and deletes. Nothing here calls GitHub.
 */
@Service
public class BranchCleanupService {

    private static final Logger log = LoggerFactory.getLogger(BranchCleanupService.class);

    private final InternalRunService internalRunService;
    private final GitRepoRepository gitRepoRepo;
    private final StoryRunTaskRepository storyRunTaskRepo;
    private final ObjectMapper objectMapper;

    public BranchCleanupService(
            InternalRunService internalRunService,
            GitRepoRepository gitRepoRepo,
            StoryRunTaskRepository storyRunTaskRepo,
            ObjectMapper objectMapper) {
        this.internalRunService = internalRunService;
        this.gitRepoRepo = gitRepoRepo;
        this.storyRunTaskRepo = storyRunTaskRepo;
        this.objectMapper = objectMapper;
    }

    /**
     * Each of the run's repos' id, {@code owner/repo} slug, default branch and merged Tasks, in
     * snapshot order. Resolves no credential and calls no GitHub API — the Worker does both itself,
     * with the repos this returns.
     *
     * @throws ConflictException if the run has not reached {@code completed}
     */
    public BranchCleanupPlanResponse plan(UUID runId) {
        String status = internalRunService.getRunStatus(runId).status();
        if (!"completed".equals(status)) {
            throw new ConflictException("Branch cleanup is planned only for a completed run");
        }

        GraphRuntimeSnapshotResponse snapshot = internalRunService.getGraphRuntimeSnapshot(runId);
        Map<String, Set<UUID>> mergedByRepoName = mergedTasksByRepoName(runId);
        List<BranchCleanupPlanResponse.Repo> repos = new ArrayList<>();
        for (GraphRuntimeSnapshotResponse.RuntimeRepo runtimeRepo : snapshot.repos()) {
            UUID gitRepoId;
            try {
                gitRepoId = UUID.fromString(runtimeRepo.id());
            } catch (IllegalArgumentException e) {
                log.warn(
                        "Branch cleanup plan for run {} skipped a repo with an unparseable id {}: {}",
                        runId,
                        runtimeRepo.id(),
                        e.getMessage());
                continue;
            }
            GitRepo repo = gitRepoRepo.findById(gitRepoId).orElse(null);
            if (repo == null) {
                log.warn("Branch cleanup plan for run {} skipped missing repo {}", runId, gitRepoId);
                continue;
            }
            Optional<String> ownerRepo = RepoNameUtil.githubOwnerRepo(repo.getUrl());
            if (ownerRepo.isEmpty()) {
                log.warn("Branch cleanup plan for run {} skipped repo {} not hosted on GitHub", runId, gitRepoId);
                continue;
            }
            List<UUID> mergedTaskIds = List.copyOf(mergedByRepoName.getOrDefault(runtimeRepo.name(), Set.of()));
            repos.add(new BranchCleanupPlanResponse.Repo(
                    gitRepoId, ownerRepo.get(), repo.getDefaultBranch(), mergedTaskIds));
        }
        return new BranchCleanupPlanResponse(repos);
    }

    /**
     * The run's {@code merged} Tasks, by the repo names their branch records name. Only those are
     * on the story branch: a Task a re-plan dropped after its branch was pushed is not, and its
     * branch can hold the only copy of its work, so a row that cannot be read adds nothing.
     */
    private Map<String, Set<UUID>> mergedTasksByRepoName(UUID runId) {
        Map<String, Set<UUID>> merged = new HashMap<>();
        for (StoryRunTask row : storyRunTaskRepo.findByRunId(runId)) {
            if (row.getState() != StoryTaskState.merged) {
                continue;
            }
            List<StoryTaskBranch> branches;
            try {
                branches = objectMapper.readValue(row.getBranches(), new TypeReference<>() {});
            } catch (JsonProcessingException e) {
                log.warn(
                        "Branch cleanup plan for run {} reads Task {} as not merged: its branches are unreadable",
                        runId,
                        row.getTaskId());
                continue;
            }
            for (StoryTaskBranch branch : branches) {
                merged.computeIfAbsent(branch.repo(), k -> new LinkedHashSet<>())
                        .add(row.getTaskId());
            }
        }
        return merged;
    }
}
