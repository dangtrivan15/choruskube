package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.choruskube.core.SharedContextTest;
import com.choruskube.core.TaskRunFixtures;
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
import com.choruskube.core.model.enums.WorkflowRunStatusGroups;
import com.choruskube.core.repository.AutopilotRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.StorySpecVersionMetaView;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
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

    private static final String ROUTE_TO_APPROVE_PLAN =
            DecisionOptionsResolver.ROUTE_PREFIX + StoryRunGraph.APPROVE_PLAN;
    private static final String ROUTE_TO_BUILD = DecisionOptionsResolver.ROUTE_PREFIX + StoryRunGraph.BUILD;
    private static final String ESCALATE = DecisionOptionsResolver.ESCALATE_DECISION;

    @Autowired
    private StorySpecLifecycleService lifecycle;

    @Autowired
    private StorySpecService specService;

    @Autowired
    private StoryRunService storyRunService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private AutopilotRepository autopilotRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private S3Client s3Client;

    /** Object key to content; a key not in the map answers like a missing object. */
    private final Map<String, String> objects = new HashMap<>();

    /** Each execution completes a minute after the one created before it, so a test's order is the run's path. */
    private Instant clock = Instant.now().minus(Duration.ofDays(2));

    @BeforeEach
    void setUp() {
        when(s3Client.getObject(any(GetObjectRequest.class))).thenAnswer(inv -> {
            String text = objects.get(inv.<GetObjectRequest>getArgument(0).key());
            if (text == null) {
                throw NoSuchKeyException.builder().message("missing").build();
            }
            return objectBody(text);
        });
        when(workflowClient.newUntypedWorkflowStub(anyString(), any(WorkflowOptions.class)))
                .thenReturn(mock(WorkflowStub.class));
    }

    @Test
    void recordCompletedDesigns_reviewFileMissing_recordsWithNoReviewButStillCaptured() {
        StoryResponse story = makeStory("lifecycle-review-missing");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, "# Plan");
        review(run, 1, null);

        lifecycle.recordCompletedDesigns();

        StorySpecVersion current = specService.current(story.id()).orElseThrow();
        assertThat(current.getFinalReview()).isNull();
        assertThat(current.getReviewCapturedAt()).isNotNull();
    }

    @Test
    void recordCompletedDesigns_reviewReadFailsOtherwise_leavesTheRunUnrecorded() {
        StoryResponse story = makeStory("lifecycle-review-storage-down");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, "# Plan");
        review(run, 1, "Findings");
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
        approvedPlan(run, 1, "# Plan still being built");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_secondRunBecomesV2() {
        StoryResponse story = makeStory("lifecycle-v2");
        WorkflowRun first = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(first, 1, "# Plan v1");
        lifecycle.recordCompletedDesigns();

        WorkflowRun second = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(second, 1, "# Plan v2");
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
    void recordCompletedDesigns_aRunWhoseApprovedPlanFileIsMissing_logsErrorAndOthersStillRecord() {
        StoryResponse noFileStory = makeStory("lifecycle-no-file");
        WorkflowRun noFile = storyRun(noFileStory.id(), WorkflowRunStatus.completed);
        approvedPlan(noFile, 1, null);
        StoryResponse goodStory = makeStory("lifecycle-good");
        WorkflowRun good = storyRun(goodStory.id(), WorkflowRunStatus.completed);
        approvedPlan(good, 1, "# Good plan");

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(goodStory.id()))
                .map(StorySpecVersion::getContent)
                .contains("# Good plan");
        assertThat(specService.current(noFileStory.id())).isEmpty();
        assertThat(errorsNaming(events, noFile.getId())).singleElement().satisfies(message -> assertThat(message)
                .contains(noFileStory.id().toString()));
        assertThat(errorsNaming(events, good.getId())).isEmpty();
    }

    @Test
    void recordCompletedDesigns_announceFails_stillRecordedWithoutError() {
        StoryResponse story = makeStory("lifecycle-announce-fails");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, "# Plan");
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
        approvedPlan(run, 1, "# Plan");
        when(s3Client.getObject(any(GetObjectRequest.class))).thenThrow(new IllegalStateException("storage down"));

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(errorsNaming(events, run.getId()))
                .singleElement()
                .satisfies(m -> assertThat(m).contains("will be retried").doesNotContain("deleted"));
    }

    @Test
    void aCompletedStoryRunRecordsTheApprovedPlanAndItsNewestReview() {
        StoryResponse story = makeStory("lifecycle-story-run");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        plan(run, 1, StoryRunGraph.READY, "# Plan as drafted");
        approval(run, 1, StoryRunGraph.REDRAFT);
        approvedPlan(run, 2, "# Plan as approved");
        review(run, 1, "Earlier findings");
        review(run, 2, "Review findings");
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

    /** A Plan pass after the run's last approval was never approved, whatever it decided. */
    @Test
    void aPlanPassAfterTheLastApprovalIsNeverRecorded() {
        StoryResponse story = makeStory("lifecycle-story-run-escalated-plan");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, "# Plan as approved");
        execution(run, StoryRunGraph.BUILD, 1, NodeExecutionStatus.completed, StoryRunGraph.REPLAN);
        plan(run, 2, ESCALATE, "# Plan the Supervisor routed past");
        execution(run, StoryRunGraph.SUPERVISOR, 1, NodeExecutionStatus.completed, ROUTE_TO_BUILD);
        plan(run, 3, StoryRunGraph.READY, "# Plan left unapproved");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id()).orElseThrow().getContent()).isEqualTo("# Plan as approved");
    }

    /**
     * The Supervisor can route an escalated Plan pass to Approve Plan, which then shows that pass:
     * the version is what the person approved, though no pass completed ready.
     */
    @Test
    void anEscalatedPlanTheSupervisorRoutedToApproval_isRecorded_andTheStoryIsReleased() {
        StoryResponse story = makeStory("lifecycle-supervisor-routes-to-approval");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        plan(run, 1, ESCALATE, "# Plan the person approved");
        execution(run, StoryRunGraph.SUPERVISOR, 1, NodeExecutionStatus.completed, ROUTE_TO_APPROVE_PLAN);
        approval(run, 1, StoryRunGraph.APPROVED);
        deliveredAndApproved(run);

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id()).orElseThrow().getContent()).isEqualTo("# Plan the person approved");
        assertThat(specService.designStates(List.of(story.id())).get(story.id()).openDesignRunId())
                .isNull();
        assertThat(runRepo.findExpirableById(WorkflowRunStatusGroups.TERMINAL, run.getId()))
                .contains(run.getId());
        assertThat(storyRunService.start(story.id()).id()).isNotNull();
    }

    /** Build sent the approved plan back; the person approved the replacement, which is the version. */
    @Test
    void aRunReplannedAfterItsFirstApproval_recordsTheLaterApprovedPlan() {
        StoryResponse story = makeStory("lifecycle-replanned");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, "# First plan");
        execution(run, StoryRunGraph.BUILD, 1, NodeExecutionStatus.completed, StoryRunGraph.REPLAN);
        plan(run, 2, ESCALATE, "# Replanned");
        execution(run, StoryRunGraph.SUPERVISOR, 1, NodeExecutionStatus.completed, ROUTE_TO_APPROVE_PLAN);
        approval(run, 2, StoryRunGraph.APPROVED);
        deliveredAndApproved(run);

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id()).orElseThrow().getContent()).isEqualTo("# Replanned");
    }

    /**
     * The Supervisor routed the escalated Plan pass straight to Build, so no person approved a plan:
     * the run records nothing and holds nothing, and its tree may expire.
     */
    @Test
    void aCompletedRunWithNoApprovedPlan_recordsNothingAndHoldsNoStory() {
        StoryResponse story = makeStory("lifecycle-no-approved-plan");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        plan(run, 1, ESCALATE, "# Plan nobody approved");
        execution(run, StoryRunGraph.SUPERVISOR, 1, NodeExecutionStatus.completed, ROUTE_TO_BUILD);
        deliveredAndApproved(run);
        UUID autopilotId = UUID.randomUUID();
        autopilotRepo.insertDefaults(autopilotId);

        List<ILoggingEvent> events = captureLogs(() -> lifecycle.recordCompletedDesigns());

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(errorsNaming(events, run.getId())).isEmpty();
        assertThat(runRepo.findCompletedDesignRunsWithoutVersion())
                .extracting(WorkflowRun::getId)
                .doesNotContain(run.getId());
        assertThat(specService.designStates(List.of(story.id())).get(story.id()).openDesignRunId())
                .isNull();
        assertThat(runRepo.findExpirableById(WorkflowRunStatusGroups.TERMINAL, run.getId()))
                .contains(run.getId());
        assertThat(storyRunService.startForAutopilot(story.id(), autopilotId).autopilotId())
                .isEqualTo(autopilotId);
    }

    /** A Story Design run left unrecorded at the upgrade has nothing a story run's record reads. */
    @Test
    void aCompletedLegacyDesignRunWithNoSpec_holdsNoStory() {
        StoryResponse story = makeStory("lifecycle-legacy-design");
        WorkflowRun legacy = run(GraphIds.STORY_DESIGN, story.id(), WorkflowRunStatus.completed);

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
        assertThat(runRepo.findCompletedDesignRunsWithoutVersion())
                .extracting(WorkflowRun::getId)
                .doesNotContain(legacy.getId());
        assertThat(specService.designStates(List.of(story.id())).get(story.id()).openDesignRunId())
                .isNull();
        assertThat(runRepo.findExpirableById(WorkflowRunStatusGroups.TERMINAL, legacy.getId()))
                .contains(legacy.getId());
        assertThat(storyRunService.start(story.id()).id()).isNotNull();
    }

    /**
     * The record, the Story hold, the reconciler's scan and retention read one rule: a completed run
     * that has a plan to record is waited on by all of them, and one that has none by none of them.
     */
    @Test
    void theRecordAndEveryReaderWaitingOnItAgreeOnEachRunShape() {
        List<RunShape> shapes = List.of(
                new RunShape("no executions", false, run -> {}),
                new RunShape("a ready plan, never approved", false, run -> plan(run, 1, StoryRunGraph.READY, "# P")),
                new RunShape("an approval before any plan", false, run -> {
                    approval(run, 1, StoryRunGraph.APPROVED);
                    plan(run, 1, StoryRunGraph.READY, "# P");
                }),
                new RunShape("a ready plan, approved", true, run -> approvedPlan(run, 1, "# P")),
                new RunShape("an escalated plan, approved", true, run -> {
                    plan(run, 1, ESCALATE, "# P");
                    approval(run, 1, StoryRunGraph.APPROVED);
                }),
                new RunShape("a failed plan, approved", false, run -> {
                    execution(run, StoryRunGraph.PLAN, 1, NodeExecutionStatus.failed, StoryRunGraph.READY);
                    output(run, StoryRunGraph.PLAN, 1, "plan.md", "# P");
                    approval(run, 1, StoryRunGraph.APPROVED);
                }),
                new RunShape("a plan sent back for a redraft", false, run -> {
                    plan(run, 1, StoryRunGraph.READY, "# P");
                    approval(run, 1, StoryRunGraph.REDRAFT);
                }),
                new RunShape("a plan whose approval failed", false, run -> {
                    plan(run, 1, StoryRunGraph.READY, "# P");
                    execution(run, StoryRunGraph.APPROVE_PLAN, 1, NodeExecutionStatus.failed, StoryRunGraph.APPROVED);
                }));
        Map<RunShape, StoryResponse> storyOf = new HashMap<>();
        Map<RunShape, WorkflowRun> runOf = new HashMap<>();
        for (RunShape shape : shapes) {
            StoryResponse story = makeStory("lifecycle-shape-" + shapes.indexOf(shape));
            WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
            shape.path().accept(run);
            storyOf.put(shape, story);
            runOf.put(shape, run);
        }
        List<UUID> scanned = runRepo.findCompletedDesignRunsWithoutVersion().stream()
                .map(WorkflowRun::getId)
                .toList();

        for (RunShape shape : shapes) {
            UUID runId = runOf.get(shape).getId();
            UUID storyId = storyOf.get(shape).id();
            assertThat(!execRepo.findApprovedPlanPasses(runId).isEmpty())
                    .as("record reads a plan: %s", shape.name())
                    .isEqualTo(shape.recordable());
            assertThat(scanned.contains(runId)).as("scanned: %s", shape.name()).isEqualTo(shape.recordable());
            assertThat(runId.equals(specService
                            .designStates(List.of(storyId))
                            .get(storyId)
                            .openDesignRunId()))
                    .as("holds its Story: %s", shape.name())
                    .isEqualTo(shape.recordable());
            assertThat(runRepo.findExpirableById(WorkflowRunStatusGroups.TERMINAL, runId)
                            .isEmpty())
                    .as("tree kept: %s", shape.name())
                    .isEqualTo(shape.recordable());
        }

        lifecycle.recordCompletedDesigns();

        for (RunShape shape : shapes) {
            assertThat(specService.current(storyOf.get(shape).id()).isPresent())
                    .as("recorded: %s", shape.name())
                    .isEqualTo(shape.recordable());
        }
    }

    private record RunShape(String name, boolean recordable, java.util.function.Consumer<WorkflowRun> path) {}

    /** Only a plan that completed was approved: one that failed is never the Story's spec. */
    @Test
    void aCompletedStoryRunWithoutACompletedPlanRecordsNothing() {
        StoryResponse story = makeStory("lifecycle-story-run-no-plan");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        execution(run, StoryRunGraph.PLAN, 1, NodeExecutionStatus.failed, StoryRunGraph.READY);
        output(run, StoryRunGraph.PLAN, 1, "plan.md", "# Plan that failed");
        approval(run, 1, StoryRunGraph.APPROVED);
        review(run, 1, "Review findings");

        lifecycle.recordCompletedDesigns();

        assertThat(specService.current(story.id())).isEmpty();
    }

    /** The reconciler's 10 s passes retry such a run, so its missing file is reported once. */
    @Test
    void aCompletedStoryRunWhoseApprovedPlanHasNoFileIsReportedOnce() {
        StoryResponse story = makeStory("lifecycle-story-run-reported-once");
        WorkflowRun run = storyRun(story.id(), WorkflowRunStatus.completed);
        approvedPlan(run, 1, null);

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
        return run(GraphIds.STORY_RUN, storyId, status);
    }

    private WorkflowRun run(String graphId, UUID storyId, WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(TaskRunFixtures.templateId(jdbc, graphId));
        run.setStatus(status);
        run.setStoryId(storyId);
        if (WorkflowRunStatusGroups.TERMINAL.contains(status)) {
            run.setCompletedAt(Instant.now().minus(Duration.ofDays(1)));
        }
        return runRepo.saveAndFlush(run);
    }

    /** A Plan pass that completed with {@code decision}; a null {@code plan} leaves its plan.md unwritten. */
    private void plan(WorkflowRun run, int iteration, String decision, String plan) {
        execution(run, StoryRunGraph.PLAN, iteration, NodeExecutionStatus.completed, decision);
        if (plan != null) {
            output(run, StoryRunGraph.PLAN, iteration, "plan.md", plan);
        }
    }

    private void approval(WorkflowRun run, int iteration, String decision) {
        execution(run, StoryRunGraph.APPROVE_PLAN, iteration, NodeExecutionStatus.completed, decision);
    }

    /** A Plan pass that completed ready, then the Approve Plan pass that approved it. */
    private void approvedPlan(WorkflowRun run, int iteration, String plan) {
        plan(run, iteration, StoryRunGraph.READY, plan);
        approval(run, iteration, StoryRunGraph.APPROVED);
    }

    /** A completed Review pass; a null {@code text} leaves its review.md unwritten. */
    private void review(WorkflowRun run, int iteration, String text) {
        execution(run, StoryRunGraph.REVIEW, iteration, NodeExecutionStatus.completed, StoryRunGraph.APPROVED);
        if (text != null) {
            output(run, StoryRunGraph.REVIEW, iteration, "review.md", text);
        }
    }

    /** Build, Review, Test and Final Approval, each passing once. */
    private void deliveredAndApproved(WorkflowRun run) {
        execution(
                run,
                StoryRunGraph.BUILD,
                iteration(run, StoryRunGraph.BUILD),
                NodeExecutionStatus.completed,
                StoryRunGraph.BUILT);
        review(run, iteration(run, StoryRunGraph.REVIEW), "Review findings");
        execution(run, StoryRunGraph.TEST, 1, NodeExecutionStatus.completed, StoryRunGraph.PASSED);
        execution(run, StoryRunGraph.FINAL_APPROVAL, 1, NodeExecutionStatus.completed, StoryRunGraph.APPROVED);
    }

    private int iteration(WorkflowRun run, String label) {
        return (int) execRepo.findByWorkflowRunId(run.getId()).stream()
                        .filter(e -> label.equals(e.getLabel()))
                        .count()
                + 1;
    }

    private static String outputPrefix(WorkflowRun run, String label, int iteration) {
        return "system/runs/" + run.getId() + "/outputs/" + label + "-" + iteration + "/";
    }

    private void output(WorkflowRun run, String label, int iteration, String file, String text) {
        objects.put(outputPrefix(run, label, iteration) + file, text);
    }

    private NodeExecution execution(
            WorkflowRun run, String label, int iteration, NodeExecutionStatus status, String decision) {
        TemplateNode node = templateNodeRepo.findByGraphTemplateId(run.getGraphTemplateId()).stream()
                .filter(n -> label.equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        clock = clock.plus(Duration.ofMinutes(1));
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(node.getId());
        exec.setLabel(label);
        exec.setStatus(status);
        exec.setIteration(iteration);
        exec.setDecision(decision);
        exec.setCompletedAt(clock);
        exec.setArtifactRefs("{\"output\":\"" + outputPrefix(run, label, iteration) + "\"}");
        return execRepo.saveAndFlush(exec);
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
