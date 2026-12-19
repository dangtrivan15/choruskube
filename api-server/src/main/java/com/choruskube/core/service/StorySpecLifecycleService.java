package com.choruskube.core.service;

import com.choruskube.core.config.StoryDesignGraph;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.exception.QuotaExceededException;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StoryRepository;
import com.choruskube.core.repository.StorySpecVersionMetaView;
import com.choruskube.core.repository.WorkflowRunRepository;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * Records each approved Story Design run's spec, and each completed story run's approved plan, as
 * its Story's next version. Logs ids only: specs and plans must never reach the logs.
 */
@Service
public class StorySpecLifecycleService {

    private static final Logger log = LoggerFactory.getLogger(StorySpecLifecycleService.class);

    static final String SPEC_FILE = "story_spec.md";
    static final String REVIEW_FILE = "story_spec_review.md";
    static final String PLAN_FILE = "plan.md";
    static final String PLAN_REVIEW_FILE = "review.md";

    private final WorkflowRunRepository runRepo;
    private final StoryRepository storyRepo;
    private final StorySpecService specService;
    private final ArtifactService artifactService;
    private final RunScopeBinder runScopeBinder;
    private final RunEventPublisher eventPublisher;
    private final NodeExecutionRepository execRepo;

    public StorySpecLifecycleService(
            WorkflowRunRepository runRepo,
            StoryRepository storyRepo,
            StorySpecService specService,
            ArtifactService artifactService,
            RunScopeBinder runScopeBinder,
            RunEventPublisher eventPublisher,
            NodeExecutionRepository execRepo) {
        this.runRepo = runRepo;
        this.storyRepo = storyRepo;
        this.specService = specService;
        this.artifactService = artifactService;
        this.runScopeBinder = runScopeBinder;
        this.eventPublisher = eventPublisher;
        this.execRepo = execRepo;
    }

    /**
     * Returns how many completed, unrecorded design and story runs it recorded, oldest first so
     * versions follow run order; only {@code completed} means the approval has materialized the
     * breakdown. Not transactional: each version commits on its own, so one unrecordable run never
     * rolls back another's.
     */
    public int recordCompletedDesigns() {
        List<WorkflowRun> runs = runRepo.findCompletedDesignRunsWithoutVersion().stream()
                .sorted(Comparator.comparing(
                        WorkflowRun::getCreatedAt, Comparator.nullsLast(Comparator.naturalOrder())))
                .toList();
        int recorded = 0;
        for (WorkflowRun run : runs) {
            AtomicBoolean done = new AtomicBoolean();
            try {
                // The output read is org-checked, and nothing else binds an org on this thread.
                runScopeBinder.runInScopeOf(run.getId(), () -> done.set(record(run)));
            } catch (Exception e) {
                log.error(
                        "Run {} for Story {} completed but its spec could not be recorded yet; the"
                                + " Story stays blocked until it is, and it will be retried",
                        run.getId(),
                        run.getStoryId(),
                        e);
            }
            if (done.get()) {
                recorded++;
            }
        }
        return recorded;
    }

    private boolean record(WorkflowRun run) {
        UUID runId = run.getId();
        UUID storyId = run.getStoryId();
        // Only a ready pass reaches Approve Plan; a later one that escalated was never approved.
        Optional<NodeExecution> plan =
                execRepo.findFirstByWorkflowRunIdAndLabelAndStatusAndDecisionOrderByIterationDesc(
                        runId, StoryRunGraph.PLAN, NodeExecutionStatus.completed, StoryRunGraph.READY);
        if (plan.isPresent()) {
            return recordPlan(run, plan.get());
        }
        Optional<NodeExecution> review = specService.finalReview(runId);
        if (review.isEmpty()) {
            log.error(
                    "Story Design run {} for Story {} completed with no completed {} execution, so it has no spec to"
                            + " record; the Story stays blocked until the run is deleted",
                    runId,
                    storyId,
                    StoryDesignGraph.REVIEW);
            return false;
        }
        String content;
        try {
            content = artifactService.getArtifactContent(runId, review.get().getId(), SPEC_FILE);
        } catch (NotFoundException e) {
            log.error(
                    "Story Design run {} for Story {} completed but its final {} execution has no {}; the Story"
                            + " stays blocked until the run is deleted",
                    runId,
                    storyId,
                    StoryDesignGraph.REVIEW,
                    SPEC_FILE);
            return false;
        }
        String finalReview;
        try {
            finalReview = artifactService.getArtifactContent(runId, review.get().getId(), REVIEW_FILE);
        } catch (NotFoundException e) {
            finalReview = null; // the review step ran without recording one, which is a valid outcome
        }
        return recordVersion(storyId, runId, content, finalReview);
    }

    /**
     * A story run's version is the newest plan it completed ready, which its approval adopted, with
     * its newest completed review's findings as the final review.
     */
    private boolean recordPlan(WorkflowRun run, NodeExecution plan) {
        UUID runId = run.getId();
        UUID storyId = run.getStoryId();
        String content;
        try {
            content = artifactService.getArtifactContent(runId, plan.getId(), PLAN_FILE);
        } catch (NotFoundException e) {
            log.error(
                    "Story run {} for Story {} completed but its final {} execution has no {}; the Story stays"
                            + " blocked until the run is deleted",
                    runId,
                    storyId,
                    StoryRunGraph.PLAN,
                    PLAN_FILE);
            return false;
        }
        String finalReview = null;
        Optional<NodeExecution> review = execRepo.findFirstByWorkflowRunIdAndLabelAndStatusOrderByIterationDesc(
                runId, StoryRunGraph.REVIEW, NodeExecutionStatus.completed);
        if (review.isPresent()) {
            try {
                finalReview =
                        artifactService.getArtifactContent(runId, review.get().getId(), PLAN_REVIEW_FILE);
            } catch (NotFoundException e) {
                // A missing review file records the plan without one rather than blocking the Story.
            }
        }
        return recordVersion(storyId, runId, content, finalReview);
    }

    private boolean recordVersion(UUID storyId, UUID runId, String content, String finalReview) {
        StorySpecVersion version = specService.recordApproved(storyId, runId, content, finalReview);
        // Past this point the version is committed: a failed announcement must not report it unrecorded.
        try {
            announce(storyId);
        } catch (RuntimeException e) {
            warn(
                    "Recorded spec v{} of Story {} from run {} but could not announce it",
                    version.getVersion(),
                    storyId,
                    runId,
                    e);
        }
        return true;
    }

    /**
     * Fills versions recorded before review capture existed, from their runs' storage, which still
     * exists because retention skips a design run until its version's review is captured. Returns
     * how many it captured. Not transactional: each capture commits on its own, so a storage failure
     * on one version never rolls back another's, and a second pass over an already-captured version
     * is a no-op.
     */
    public int backfillReviews() {
        int captured = 0;
        for (StorySpecVersionMetaView version : specService.uncapturedReviews()) {
            UUID versionId = version.getId();
            UUID runId = version.getRunId();
            try {
                String finalReview = runId == null ? null : reviewTextFromRun(runId);
                if (specService.captureReview(versionId, finalReview)) {
                    captured++;
                }
            } catch (Exception e) {
                warn(
                        "Could not backfill the final review of Story spec version {} of Story {}; will be retried",
                        versionId,
                        version.getStoryId(),
                        e);
            }
        }
        return captured;
    }

    /** Null when the run never completed a review, or its review file is gone: both mean "had none". */
    private String reviewTextFromRun(UUID runId) {
        AtomicReference<String> text = new AtomicReference<>();
        // The read is org-checked, and nothing else binds an org on this thread.
        runScopeBinder.runInScopeOf(runId, () -> {
            Optional<NodeExecution> review = specService.finalReview(runId);
            if (review.isEmpty()) {
                return;
            }
            try {
                text.set(artifactService.getArtifactContent(runId, review.get().getId(), REVIEW_FILE));
            } catch (NotFoundException e) {
                // the review step ran without recording one, which is a valid outcome
            }
        });
        return text.get();
    }

    private void announce(UUID storyId) {
        storyRepo
                .findById(storyId)
                .ifPresent(story -> eventPublisher.publishRoadmapItemChanged(
                        "story", storyId, story.getStage().name()));
    }

    /**
     * The last argument is the failure, whose message ends the line. Passes repeat every few seconds, so
     * an expected refusal gets no stack trace, and anything else needs one to be diagnosed.
     */
    private static void warn(String message, Object... args) {
        Throwable failure = (Throwable) args[args.length - 1];
        boolean expected = failure instanceof ConflictException || failure instanceof QuotaExceededException;
        Object[] withReason = Arrays.copyOf(args, expected ? args.length : args.length + 1);
        withReason[args.length - 1] = failure.getMessage();
        if (!expected) {
            withReason[args.length] = failure;
        }
        log.warn(message + ": {}", withReason);
    }
}
