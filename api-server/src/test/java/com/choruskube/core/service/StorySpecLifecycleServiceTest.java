package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.StoryDesignGraph;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StorySpecVersionMetaView;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentMatchers;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.core.ResponseInputStream;
import software.amazon.awssdk.http.AbortableInputStream;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;

@Transactional
class StorySpecLifecycleServiceTest extends SharedContextTest {

    @Autowired
    private StorySpecLifecycleService lifecycle;

    @Autowired
    private StorySpecService specService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @PersistenceContext
    private EntityManager entityManager;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private S3Client s3Client;

    /** Object key to content; a key not in the map answers like a missing object. */
    private final Map<String, String> objects = new HashMap<>();

    @BeforeEach
    void setUp() {
        when(s3Client.getObject(any(GetObjectRequest.class))).thenAnswer(inv -> {
            String text = objects.get(inv.<GetObjectRequest>getArgument(0).key());
            if (text == null) {
                throw NoSuchKeyException.builder().message("missing").build();
            }
            return objectBody(text);
        });
    }

    @Test
    void recordCompletedDesigns_recordsApprovedSpecFromLatestReview() {
        StoryResponse story = makeStory("lifecycle-latest-review");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec as first reviewed", "Reasoning v1");
        reviewExecution(run, 2, "# Spec as finally approved", "Reasoning v2 final");
        clearInvocations(runEventPublisher);

        int recorded = lifecycle.recordCompletedDesigns();

        assertThat(recorded).isGreaterThanOrEqualTo(1);
        StorySpecVersion current = specService.current(story.id()).orElseThrow();
        assertThat(current.getContent()).isEqualTo("# Spec as finally approved");
        assertThat(current.getVersion()).isEqualTo(1);
        assertThat(current.getRunId()).isEqualTo(run.getId());
        assertThat(current.getFinalReview()).isEqualTo("Reasoning v2 final");
        assertThat(current.getReviewCapturedAt()).isNotNull();
        verify(runEventPublisher).publishRoadmapItemChanged("story", story.id(), story.stage());
    }

    @Test
    void recordCompletedDesigns_reviewFileMissing_recordsWithNoReviewButStillCaptured() {
        StoryResponse story = makeStory("lifecycle-review-missing");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec"); // no review text staged: the read answers NoSuchKeyException

        lifecycle.recordCompletedDesigns();

        StorySpecVersion current = specService.current(story.id()).orElseThrow();
        assertThat(current.getFinalReview()).isNull();
        assertThat(current.getReviewCapturedAt()).isNotNull();
    }

    @Test
    void recordCompletedDesigns_reviewReadFailsOtherwise_leavesTheRunUnrecorded() {
        StoryResponse story = makeStory("lifecycle-review-storage-down");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec", "Reasoning");
        String reviewKey = "system/runs/" + run.getId() + "/outputs/review-1/story_spec_review.md";
        when(s3Client.getObject(
                        ArgumentMatchers.<GetObjectRequest>argThat(req -> req != null && reviewKey.equals(req.key()))))
                .thenThrow(new IllegalStateException("storage down"));

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(errorsNaming(events, run.getId()))
                .singleElement()
                .satisfies(m -> assertThat(m).contains("will be retried").doesNotContain("deleted"));
    }

    @Test
    void backfillReviews_fillsAnUncapturedVersionFromItsRunsReviewFile() {
        StoryResponse story = makeStory("lifecycle-backfill-fills");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec", "Reasoning to backfill");
        StorySpecVersion version = StorySpecFixtures.insertUncaptured(jdbc, story.id(), run.getId());

        int backfilled = lifecycle.backfillReviews();

        assertThat(backfilled).isEqualTo(1);
        StorySpecVersion reloaded = specService.version(story.id(), version.getVersion());
        assertThat(reloaded.getFinalReview()).isEqualTo("Reasoning to backfill");
        assertThat(reloaded.getReviewCapturedAt()).isNotNull();
    }

    @Test
    void backfillReviews_capturesNoneWhenThereIsNothingToRead() {
        StoryResponse noReviewExec = makeStory("lifecycle-backfill-no-exec");
        WorkflowRun runNoExec = designRun(noReviewExec.id(), WorkflowRunStatus.completed);
        StorySpecVersion versionNoExec = StorySpecFixtures.insertUncaptured(jdbc, noReviewExec.id(), runNoExec.getId());

        StoryResponse missingFile = makeStory("lifecycle-backfill-missing-file");
        WorkflowRun runMissingFile = designRun(missingFile.id(), WorkflowRunStatus.completed);
        reviewExecution(runMissingFile, 1, "# Spec"); // no review text staged
        StorySpecVersion versionMissingFile =
                StorySpecFixtures.insertUncaptured(jdbc, missingFile.id(), runMissingFile.getId());

        StoryResponse noRun = makeStory("lifecycle-backfill-no-run");
        int noRunVersion = StorySpecFixtures.approve(jdbc, noRun.id());

        int backfilled = lifecycle.backfillReviews();

        assertThat(backfilled).isEqualTo(3);
        assertThat(specService
                        .version(noReviewExec.id(), versionNoExec.getVersion())
                        .getFinalReview())
                .isNull();
        assertThat(specService
                        .version(noReviewExec.id(), versionNoExec.getVersion())
                        .getReviewCapturedAt())
                .isNotNull();
        assertThat(specService
                        .version(missingFile.id(), versionMissingFile.getVersion())
                        .getFinalReview())
                .isNull();
        assertThat(specService
                        .version(missingFile.id(), versionMissingFile.getVersion())
                        .getReviewCapturedAt())
                .isNotNull();
        assertThat(specService.version(noRun.id(), noRunVersion).getFinalReview())
                .isNull();
        assertThat(specService.version(noRun.id(), noRunVersion).getReviewCapturedAt())
                .isNotNull();
    }

    @Test
    void backfillReviews_storageFailureLeavesThatVersionUncapturedButStillCapturesOthers() {
        StoryResponse failing = makeStory("lifecycle-backfill-storage-down");
        WorkflowRun failingRun = designRun(failing.id(), WorkflowRunStatus.completed);
        reviewExecution(failingRun, 1, "# Spec", "Unreachable review");
        StorySpecVersion failingVersion = StorySpecFixtures.insertUncaptured(jdbc, failing.id(), failingRun.getId());
        String reviewKey = "system/runs/" + failingRun.getId() + "/outputs/review-1/story_spec_review.md";
        when(s3Client.getObject(
                        ArgumentMatchers.<GetObjectRequest>argThat(req -> req != null && reviewKey.equals(req.key()))))
                .thenThrow(new IllegalStateException("storage down"));

        StoryResponse good = makeStory("lifecycle-backfill-storage-good");
        WorkflowRun goodRun = designRun(good.id(), WorkflowRunStatus.completed);
        reviewExecution(goodRun, 1, "# Spec", "Reachable review");
        StorySpecVersion goodVersion = StorySpecFixtures.insertUncaptured(jdbc, good.id(), goodRun.getId());

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.backfillReviews());

        StorySpecVersion reloadedGood = specService.version(good.id(), goodVersion.getVersion());
        assertThat(reloadedGood.getFinalReview()).isEqualTo("Reachable review");
        assertThat(specService.uncapturedReviews())
                .extracting(StorySpecVersionMetaView::getId)
                .containsExactly(failingVersion.getId());
        assertThat(events)
                .filteredOn(e -> e.getLevel() == Level.WARN)
                .map(ILoggingEvent::getFormattedMessage)
                .anySatisfy(m -> assertThat(m).contains(failingVersion.getId().toString()));
    }

    @Test
    void backfillReviews_secondPass_capturesNothingAndReadsNoStorage() {
        StoryResponse story = makeStory("lifecycle-backfill-idempotent");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec", "Reasoning");
        StorySpecFixtures.insertUncaptured(jdbc, story.id(), run.getId());
        lifecycle.backfillReviews();
        clearInvocations(s3Client);

        int second = lifecycle.backfillReviews();

        assertThat(second).isZero();
        verify(s3Client, never()).getObject(any(GetObjectRequest.class));
    }

    @Test
    void recordCompletedDesigns_idempotent() {
        StoryResponse story = makeStory("lifecycle-idempotent");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec");

        lifecycle.recordCompletedDesigns();
        int again = lifecycle.recordCompletedDesigns();

        assertThat(again).isZero();
        assertThat(specService.versions(story.id())).hasSize(1);
    }

    @Test
    void recordCompletedDesigns_ignoresRunningRun() {
        StoryResponse story = makeStory("lifecycle-running");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.running);
        reviewExecution(run, 1, "# Spec still under review");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_secondRunBecomesV2() {
        StoryResponse story = makeStory("lifecycle-v2");
        WorkflowRun first = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(first, 1, "# Spec v1");
        lifecycle.recordCompletedDesigns();

        WorkflowRun revision = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(revision, 1, "# Spec v2");
        lifecycle.recordCompletedDesigns();

        assertThat(specService.versions(story.id()))
                .extracting(StorySpecVersionMetaView::getVersion, StorySpecVersionMetaView::getRunId)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(1, first.getId()),
                        org.assertj.core.groups.Tuple.tuple(2, revision.getId()));
        assertThat(specService.version(story.id(), 1).getContent()).isEqualTo("# Spec v1");
        assertThat(specService.version(story.id(), 2).getContent()).isEqualTo("# Spec v2");
    }

    @Test
    void recordCompletedDesigns_unrecordableRun_logsErrorAndOthersStillRecord() {
        StoryResponse noReviewStory = makeStory("lifecycle-no-review");
        WorkflowRun noReview = designRun(noReviewStory.id(), WorkflowRunStatus.completed);
        StoryResponse noFileStory = makeStory("lifecycle-no-file");
        WorkflowRun noFile = designRun(noFileStory.id(), WorkflowRunStatus.completed);
        reviewExecution(noFile, 1, null);
        StoryResponse goodStory = makeStory("lifecycle-good");
        WorkflowRun good = designRun(goodStory.id(), WorkflowRunStatus.completed);
        reviewExecution(good, 1, "# Good spec");

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(goodStory.id()))
                .map(StorySpecVersion::getContent)
                .contains("# Good spec");
        assertThat(specService.current(noReviewStory.id())).isEmpty();
        assertThat(specService.current(noFileStory.id())).isEmpty();
        assertThat(errorsNaming(events, noReview.getId())).singleElement().satisfies(message -> assertThat(message)
                .contains(noReviewStory.id().toString()));
        assertThat(errorsNaming(events, noFile.getId())).singleElement().satisfies(message -> assertThat(message)
                .contains(noFileStory.id().toString()));
        assertThat(errorsNaming(events, good.getId())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_announceFails_stillRecordedWithoutError() {
        StoryResponse story = makeStory("lifecycle-announce-fails");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec");
        doThrow(new IllegalStateException("broker unavailable"))
                .when(runEventPublisher)
                .publishRoadmapItemChanged(any(), any(), any());

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(story.id()))
                .map(StorySpecVersion::getRunId)
                .contains(run.getId());
        assertThat(errorsNaming(events, run.getId())).isEmpty();
        assertThat(events)
                .filteredOn(e -> e.getLevel() == Level.WARN)
                .map(ILoggingEvent::getFormattedMessage)
                .anySatisfy(m -> assertThat(m).contains(run.getId().toString()));
    }

    @Test
    void recordCompletedDesigns_storageFailure_saysItWillBeRetried() {
        StoryResponse story = makeStory("lifecycle-storage-down");
        WorkflowRun run = designRun(story.id(), WorkflowRunStatus.completed);
        reviewExecution(run, 1, "# Spec");
        when(s3Client.getObject(any(GetObjectRequest.class))).thenThrow(new IllegalStateException("storage down"));

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(errorsNaming(events, run.getId()))
                .singleElement()
                .satisfies(m -> assertThat(m).contains("will be retried").doesNotContain("deleted"));
    }

    @Test
    void aCompletedStoryRunRecordsItsNewestPlanAndReview() {
        StoryResponse story = makeStory("lifecycle-story-run");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        storyRunExecution(run, StoryRunGraph.PLAN, 1, NodeExecutionStatus.completed, "plan.md", "# Plan as drafted");
        storyRunExecution(run, StoryRunGraph.PLAN, 2, NodeExecutionStatus.completed, "plan.md", "# Plan as approved");
        storyRunExecution(run, StoryRunGraph.REVIEW, 1, NodeExecutionStatus.completed, "review.md", "Earlier findings");
        storyRunExecution(run, StoryRunGraph.REVIEW, 2, NodeExecutionStatus.completed, "review.md", "Review findings");
        clearInvocations(runEventPublisher);

        lifecycle.recordCompletedDesigns();
        int again = lifecycle.recordCompletedDesigns();

        StorySpecVersion current = specService.current(story.id()).orElseThrow();
        assertThat(current.getVersion()).isEqualTo(1);
        assertThat(current.getContent()).isEqualTo("# Plan as approved");
        assertThat(current.getFinalReview()).isEqualTo("Review findings");
        assertThat(current.getRunId()).isEqualTo(run.getId());
        assertThat(again).isZero();
        assertThat(specService.versions(story.id())).hasSize(1);
        verify(runEventPublisher).publishRoadmapItemChanged("story", story.id(), story.stage());
    }

    /** A Plan pass that escalated was never approved: the plan an approval adopted is the newest ready one. */
    @Test
    void aCompletedStoryRunRecordsItsNewestReadyPlan() {
        StoryResponse story = makeStory("lifecycle-story-run-escalated-plan");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        storyRunExecution(run, StoryRunGraph.PLAN, 1, NodeExecutionStatus.completed, "plan.md", "# Plan as approved");
        storyRunExecution(
                run,
                StoryRunGraph.PLAN,
                2,
                NodeExecutionStatus.completed,
                "escalation.md",
                "Needs a person",
                "escalate");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id()).orElseThrow().getContent()).isEqualTo("# Plan as approved");
    }

    /** Only a plan that completed was approved: one that failed is never the Story's spec. */
    @Test
    void aCompletedStoryRunWithoutACompletedPlanRecordsNothing() {
        StoryResponse story = makeStory("lifecycle-story-run-no-plan");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        storyRunExecution(run, StoryRunGraph.PLAN, 1, NodeExecutionStatus.failed, "plan.md", "# Plan that failed");
        storyRunExecution(run, StoryRunGraph.REVIEW, 1, NodeExecutionStatus.completed, "review.md", "Review findings");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
    }

    // ---- helpers ----

    private static List<ILoggingEvent> captureLogs(Runnable work) {
        Logger logger = (Logger) LoggerFactory.getLogger(StorySpecLifecycleService.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            work.run();
        } finally {
            logger.detachAppender(appender);
        }
        return appender.list;
    }

    private static List<String> errorsNaming(List<ILoggingEvent> events, UUID runId) {
        return events.stream()
                .filter(e -> e.getLevel() == Level.ERROR)
                .map(ILoggingEvent::getFormattedMessage)
                .filter(m -> m.contains(runId.toString()))
                .toList();
    }

    private WorkflowRun designRun(UUID storyId, WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.STORY_DESIGN)
                .orElseThrow()
                .getId());
        run.setStatus(status);
        run.setStoryId(storyId);
        return runRepo.saveAndFlush(run);
    }

    /** A completed Story Spec Review execution; a null {@code spec} leaves its story_spec.md unwritten. */
    private void reviewExecution(WorkflowRun run, int iteration, String spec) {
        reviewExecution(run, iteration, spec, null);
    }

    /** As above, plus a null {@code review} leaves its story_spec_review.md unwritten. */
    private void reviewExecution(WorkflowRun run, int iteration, String spec, String review) {
        TemplateNode reviewNode = templateNodeRepo.findByGraphTemplateId(run.getGraphTemplateId()).stream()
                .filter(n -> StoryDesignGraph.REVIEW.equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        String prefix = "system/runs/" + run.getId() + "/outputs/review-" + iteration + "/";
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(reviewNode.getId());
        exec.setLabel(StoryDesignGraph.REVIEW);
        exec.setLoopGroup("story-spec");
        exec.setStatus(NodeExecutionStatus.completed);
        exec.setIteration(iteration);
        exec.setCompletedAt(Instant.now());
        exec.setArtifactRefs("{\"output\":\"" + prefix + "\"}");
        execRepo.saveAndFlush(exec);
        if (spec != null) {
            objects.put(prefix + "story_spec.md", spec);
        }
        if (review != null) {
            objects.put(prefix + "story_spec_review.md", review);
        }
    }

    private WorkflowRun storyRun(UUID storyId, WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.STORY_RUN)
                .orElseThrow()
                .getId());
        run.setStatus(status);
        run.setStoryId(storyId);
        return runRepo.saveAndFlush(run);
    }

    /** An execution of the story run's node {@code label} whose output holds {@code file}; a Plan pass reports ready. */
    private void storyRunExecution(
            WorkflowRun run, String label, int iteration, NodeExecutionStatus status, String file, String text) {
        storyRunExecution(
                run,
                label,
                iteration,
                status,
                file,
                text,
                StoryRunGraph.PLAN.equals(label) ? StoryRunGraph.READY : null);
    }

    private void storyRunExecution(
            WorkflowRun run,
            String label,
            int iteration,
            NodeExecutionStatus status,
            String file,
            String text,
            String decision) {
        TemplateNode node = templateNodeRepo.findByGraphTemplateId(run.getGraphTemplateId()).stream()
                .filter(n -> label.equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        String prefix = "system/runs/" + run.getId() + "/outputs/" + label + "-" + iteration + "/";
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(node.getId());
        exec.setLabel(label);
        exec.setStatus(status);
        exec.setIteration(iteration);
        exec.setDecision(decision);
        exec.setCompletedAt(Instant.now());
        exec.setArtifactRefs("{\"output\":\"" + prefix + "\"}");
        execRepo.saveAndFlush(exec);
        objects.put(prefix + file, text);
    }

    private StoryResponse makeStory(String slug) {
        String url = "https://github.com/test/" + slug + ".git";
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        GitRepo repo = gitRepoRepo.save(r);
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "D", null, repo.getId()), null);
        StoryResponse story = storyService.create(epic.id(), new StoryRequest("Story", "D"));
        // Flushed so a raw jdbc insert immediately after (the Story spec fixtures) sees this row:
        // JdbcTemplate bypasses Hibernate, so an unflushed Story would fail that insert's FK check.
        entityManager.flush();
        return story;
    }

    private static ResponseInputStream<GetObjectResponse> objectBody(String text) {
        return new ResponseInputStream<>(
                GetObjectResponse.builder().build(),
                AbortableInputStream.create(new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8))));
    }
}
