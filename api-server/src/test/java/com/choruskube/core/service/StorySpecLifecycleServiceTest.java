package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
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
    void recordCompletedDesigns_reviewFileMissing_recordsWithNoReviewButStillCaptured() {
        StoryResponse story = makeStory("lifecycle-review-missing");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(run, 1, "# Plan");
        storyRunExecution(run, StoryRunGraph.REVIEW, 1, NodeExecutionStatus.completed, "review.md", null);

        lifecycle.recordCompletedDesigns();

        StorySpecVersion current = specService.current(story.id()).orElseThrow();
        assertThat(current.getFinalReview()).isNull();
        assertThat(current.getReviewCapturedAt()).isNotNull();
    }

    @Test
    void recordCompletedDesigns_reviewReadFailsOtherwise_leavesTheRunUnrecorded() {
        StoryResponse story = makeStory("lifecycle-review-storage-down");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(run, 1, "# Plan");
        storyRunExecution(run, StoryRunGraph.REVIEW, 1, NodeExecutionStatus.completed, "review.md", "Findings");
        String reviewKey = outputPrefix(run, StoryRunGraph.REVIEW, 1) + "review.md";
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
    void recordCompletedDesigns_ignoresRunningRun() {
        StoryResponse story = makeStory("lifecycle-running");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.running);
        readyPlan(run, 1, "# Plan still being built");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_secondRunBecomesV2() {
        StoryResponse story = makeStory("lifecycle-v2");
        WorkflowRun first = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(first, 1, "# Plan v1");
        lifecycle.recordCompletedDesigns();

        WorkflowRun second = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(second, 1, "# Plan v2");
        lifecycle.recordCompletedDesigns();

        assertThat(specService.versions(story.id()))
                .extracting(StorySpecVersionMetaView::getVersion, StorySpecVersionMetaView::getRunId)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple(1, first.getId()),
                        org.assertj.core.groups.Tuple.tuple(2, second.getId()));
        assertThat(specService.version(story.id(), 1).getContent()).isEqualTo("# Plan v1");
        assertThat(specService.version(story.id(), 2).getContent()).isEqualTo("# Plan v2");
    }

    @Test
    void recordCompletedDesigns_unrecordableRun_logsErrorAndOthersStillRecord() {
        StoryResponse noPlanStory = makeStory("lifecycle-no-plan");
        WorkflowRun noPlan = storyRun(noPlanStory.id(), WorkflowRunStatus.completed);
        StoryResponse noFileStory = makeStory("lifecycle-no-file");
        WorkflowRun noFile = storyRun(noFileStory.id(), WorkflowRunStatus.completed);
        readyPlan(noFile, 1, null);
        StoryResponse goodStory = makeStory("lifecycle-good");
        WorkflowRun good = storyRun(goodStory.id(), WorkflowRunStatus.completed);
        readyPlan(good, 1, "# Good plan");

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(goodStory.id()))
                .map(StorySpecVersion::getContent)
                .contains("# Good plan");
        assertThat(specService.current(noPlanStory.id())).isEmpty();
        assertThat(specService.current(noFileStory.id())).isEmpty();
        assertThat(errorsNaming(events, noPlan.getId())).singleElement().satisfies(message -> assertThat(message)
                .contains(noPlanStory.id().toString()));
        assertThat(errorsNaming(events, noFile.getId())).singleElement().satisfies(message -> assertThat(message)
                .contains(noFileStory.id().toString()));
        assertThat(errorsNaming(events, good.getId())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_announceFails_stillRecordedWithoutError() {
        StoryResponse story = makeStory("lifecycle-announce-fails");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(run, 1, "# Plan");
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
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        readyPlan(run, 1, "# Plan");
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

    /** No later pass can give such a run a plan, so the reconciler's 10 s passes report it once. */
    @Test
    void aCompletedStoryRunWithNoReadyPlanIsReportedOnce() {
        StoryResponse story = makeStory("lifecycle-story-run-reported-once");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        storyRunExecution(
                run,
                StoryRunGraph.PLAN,
                1,
                NodeExecutionStatus.completed,
                "escalation.md",
                "Needs a person",
                "escalate");

        List<ILoggingEvent> events = captureLogs(() -> {
            lifecycle.recordCompletedDesigns();
            lifecycle.recordCompletedDesigns();
        });

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(errorsNaming(events, run.getId())).singleElement().satisfies(m -> assertThat(m)
                .contains(story.id().toString(), "no approved plan")
                .doesNotContain("deleted"));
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

    /** A Plan pass that completed ready; a null {@code plan} leaves its plan.md unwritten. */
    private void readyPlan(WorkflowRun run, int iteration, String plan) {
        storyRunExecution(run, StoryRunGraph.PLAN, iteration, NodeExecutionStatus.completed, "plan.md", plan);
    }

    private static String outputPrefix(WorkflowRun run, String label, int iteration) {
        return "system/runs/" + run.getId() + "/outputs/" + label + "-" + iteration + "/";
    }

    /**
     * An execution of the story run's node {@code label} whose output holds {@code file}, unwritten when
     * {@code text} is null; a Plan pass reports ready.
     */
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
        String prefix = outputPrefix(run, label, iteration);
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
        if (text != null) {
            objects.put(prefix + file, text);
        }
    }

    private StoryResponse makeStory(String slug) {
        String url = "https://github.com/test/" + slug + ".git";
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        GitRepo repo = gitRepoRepo.save(r);
        EpicResponse epic = epicService.create(new EpicRequest("Epic", "D", null, repo.getId()), null);
        return storyService.create(epic.id(), new StoryRequest("Story", "D"));
    }

    private static ResponseInputStream<GetObjectResponse> objectBody(String text) {
        return new ResponseInputStream<>(
                GetObjectResponse.builder().build(),
                AbortableInputStream.create(new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8))));
    }
}
