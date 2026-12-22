package com.choruskube.core.service;

import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.StorySpecVersionMetaView;
import com.choruskube.core.repository.StorySpecVersionRepository;
import com.choruskube.core.repository.StoryVersionView;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.time.Instant;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * A Story's approved spec versions and its design runs. No method authorizes: callers reach it
 * either through an org-checked Story read or from a system path that already owns the Story.
 */
@Service
public class StorySpecService {

    private final StorySpecVersionRepository versionRepo;
    private final StoryRepository storyRepo;
    private final WorkflowRunRepository runRepo;

    public StorySpecService(
            StorySpecVersionRepository versionRepo, StoryRepository storyRepo, WorkflowRunRepository runRepo) {
        this.versionRepo = versionRepo;
        this.storyRepo = storyRepo;
        this.runRepo = runRepo;
    }

    @Transactional(readOnly = true)
    public Optional<StorySpecVersion> current(UUID storyId) {
        return versionRepo.findFirstByStoryIdOrderByVersionDesc(storyId);
    }

    @Transactional(readOnly = true)
    public Map<UUID, Integer> currentVersions(Collection<UUID> storyIds) {
        if (storyIds.isEmpty()) {
            return Map.of();
        }
        return versionRepo.findCurrentVersions(storyIds).stream()
                .collect(Collectors.toMap(StoryVersionView::getStoryId, StoryVersionView::getVersion));
    }

    /** Oldest first, without the spec and review text that loading the entity would read. */
    @Transactional(readOnly = true)
    public List<StorySpecVersionMetaView> versions(UUID storyId) {
        return versionRepo.findMetaByStoryIdOrderByVersionAsc(storyId);
    }

    @Transactional(readOnly = true)
    public StorySpecVersion version(UUID storyId, int v) {
        return versionRepo
                .findByStoryIdAndVersion(storyId, v)
                .orElseThrow(() -> new NotFoundException("Story " + storyId + " has no spec version " + v));
    }

    /**
     * Idempotent on {@code runId}: a repeated call returns the row the first one wrote, review
     * included. {@code finalReviewOrNull} is the run's final review text, or null when it had none;
     * either way the row is captured immediately, or retention never expires the run's tree.
     */
    @Transactional
    public StorySpecVersion recordApproved(UUID storyId, UUID runId, String content, String finalReviewOrNull) {
        Optional<StorySpecVersion> recorded = versionRepo.findByRunId(runId);
        if (recorded.isPresent()) {
            return recorded.get();
        }
        storyRepo.findWithLockById(storyId).orElseThrow(() -> new NotFoundException("Story not found: " + storyId));
        // Re-read under the lock: a writer we queued behind may have recorded this run already.
        recorded = versionRepo.findByRunId(runId);
        if (recorded.isPresent()) {
            return recorded.get();
        }
        StorySpecVersion row = new StorySpecVersion();
        row.setStoryId(storyId);
        row.setVersion(currentVersions(List.of(storyId)).getOrDefault(storyId, 0) + 1);
        row.setContent(content);
        row.setRunId(runId);
        row.setFinalReview(finalReviewOrNull);
        row.setReviewCapturedAt(Instant.now());
        return versionRepo.save(row);
    }

    @Transactional(readOnly = true)
    public Optional<WorkflowRun> openDesignRun(UUID storyId) {
        return openDesignRuns(List.of(storyId)).stream().findFirst();
    }

    /** Story id to its open design run's id, for the Stories that have one. */
    @Transactional(readOnly = true)
    public Map<UUID, UUID> openDesignRunIds(Collection<UUID> storyIds) {
        Map<UUID, UUID> byStory = new HashMap<>();
        for (WorkflowRun run : openDesignRuns(storyIds)) {
            byStory.putIfAbsent(run.getStoryId(), run.getId());
        }
        return byStory;
    }

    /** A Story's spec version and open design run, as the Story responses report them. */
    public record DesignState(Integer specVersion, UUID openDesignRunId) {

        /** A design run on top of an approved spec is a revision; with no spec, it is the first design. */
        public boolean underRevision() {
            return specVersion != null && openDesignRunId != null;
        }
    }

    /** Two queries for any number of Stories; every requested id gets an entry. */
    @Transactional(readOnly = true)
    public Map<UUID, DesignState> designStates(Collection<UUID> storyIds) {
        Map<UUID, Integer> versions = currentVersions(storyIds);
        Map<UUID, UUID> openRuns = openDesignRunIds(storyIds);
        Map<UUID, DesignState> states = new HashMap<>();
        for (UUID storyId : storyIds) {
            states.put(storyId, new DesignState(versions.get(storyId), openRuns.get(storyId)));
        }
        return states;
    }

    private List<WorkflowRun> openDesignRuns(Collection<UUID> storyIds) {
        if (storyIds.isEmpty()) {
            return List.of();
        }
        return runRepo
                .findOpenDesignRuns(storyIds, WorkflowRunStatusGroups.ACTIVE, WorkflowRunStatus.completed)
                .stream()
                .sorted(Comparator.comparing(
                        WorkflowRun::getCreatedAt, Comparator.nullsLast(Comparator.reverseOrder())))
                .toList();
    }
}
