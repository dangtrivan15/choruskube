package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StoryRunFixtures;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.TaskRunFixtures;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.dto.CreateDependencyRequest;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.RoadmapGraphSnapshot;
import com.choruskube.core.dto.RunResponse;
import com.choruskube.core.dto.RunStorySummary;
import com.choruskube.core.dto.RunSummary;
import com.choruskube.core.dto.StoryLatestRun;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.TaskRequest;
import com.choruskube.core.dto.TaskResponse;
import com.choruskube.core.exception.ConflictException;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.AutopilotRepository;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.temporal.client.WorkflowOptions;
import io.temporal.client.WorkflowStub;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.model.CopyObjectRequest;
import software.amazon.awssdk.services.s3.model.DeleteObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

@Transactional
class StoryRunServiceTest extends SharedContextTest {

    private static final String STORY_TITLE = "Widget backend";
    private static final String EPIC_TITLE = "Ship the widget";
    private static final String NO_LONGER_STARTABLE = "its blockers, runs or Tasks changed since the tick read them";

    @Autowired
    private StoryRunService service;

    @Autowired
    private RunService runService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private TaskService taskService;

    @Autowired
    private RoadmapGraphService roadmapGraphService;

    @Autowired
    private WorkItemDependencyService dependencyService;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private AutopilotRepository autopilotRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @PersistenceContext
    private EntityManager entityManager;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private S3Client s3Client;

    private UUID projectId;
    private UUID epicId;
    private UUID storyId;

    @BeforeEach
    void setUp() {
        when(workflowClient.newUntypedWorkflowStub(anyString(), any(WorkflowOptions.class)))
                .thenReturn(mock(WorkflowStub.class));
        String url = "https://github.com/test/story-run-" + UUID.randomUUID() + ".git";
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        projectId = gitRepoRepo.save(repo).getId();
        epicId = epicService
                .create(new EpicRequest(EPIC_TITLE, "Epic desc", "Because customers asked", projectId), null)
                .id();
        storyId = storyService
                .create(epicId, new StoryRequest(STORY_TITLE, "Story desc"))
                .id();
    }

    @Test
    void startCreatesAStoryRunWithTheStoryStamped() throws Exception {
        TaskResponse task = taskService.create(storyId, new TaskRequest("Add health check", "First desc"));
        clearInvocations(runEventPublisher);

        WorkflowRun stored = runRepo.findById(service.start(storyId).id()).orElseThrow();

        assertThat(stored.getStoryId()).isEqualTo(storyId);
        assertThat(stored.getTaskId()).isNull();
        assertThat(stored.getAutopilotId()).isNull();
        assertThat(stored.getName()).isEqualTo("Story run: " + STORY_TITLE);
        assertThat(stored.getGraphTemplateId())
                .isEqualTo(templateRepo
                        .findFirstByGraphIdOrderByVersionDesc(GraphIds.STORY_RUN)
                        .orElseThrow()
                        .getId());
        Map<String, Object> inputs = inputs(stored);
        assertThat(inputs)
                .containsEntry("software_project_id", projectId.toString())
                .containsEntry("story_id", storyId.toString())
                .containsEntry("epic_id", epicId.toString())
                .containsKey("story_request");
        assertThat((String) inputs.get("story_request"))
                .startsWith("## " + STORY_TITLE)
                .contains("### Epic: " + EPIC_TITLE)
                .contains("[Add health check](/tasks/" + task.id() + ") — status: backlog");
        assertThat(stored.getInputArtifactRefs()).isEqualTo("{}");
        verify(runEventPublisher).publishRoadmapItemChanged("story", storyId, "backlog");
    }

    @Test
    void aSecondStartWhileARunIsLive_isRefused() {
        UUID first = service.start(storyId).id();

        assertThatThrownBy(() -> service.start(storyId))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("live run")
                .hasMessageContaining(first.toString());
        assertThat(runsOf(storyId)).extracting(WorkflowRun::getId).containsExactly(first);
    }

    /** The guard reads every run of the Story, so a design run in flight is refused with 409, not by the index. */
    @Test
    void aLiveStoryDesignRun_holdsTheStory() {
        UUID design = insertRun(storyDesignTemplateId(), "running", Instant.now());

        assertThatThrownBy(() -> service.start(storyId))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining(design.toString());
    }

    /** Until its approved plan is recorded, a new run would plan without what the finished one approved. */
    @Test
    void aCompletedRunWhoseSpecIsNotRecordedYet_holdsTheStory() {
        UUID first = service.start(storyId).id();
        entityManager.flush();
        StoryRunFixtures.approvePlan(jdbc, first);
        setStatus(first, WorkflowRunStatus.completed);

        assertThatThrownBy(() -> service.start(storyId))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining(first.toString());
    }

    @ParameterizedTest
    @EnumSource(
            value = WorkflowRunStatus.class,
            names = {"failed", "cancelled", "blocked"})
    void aRunThatEndedWithoutApproval_letsTheStoryStartAgain(WorkflowRunStatus ended) {
        UUID first = service.start(storyId).id();
        setStatus(first, ended);

        UUID second = service.start(storyId).id();

        assertThat(runsOf(storyId)).extracting(WorkflowRun::getId).containsExactlyInAnyOrder(first, second);
    }

    @Test
    void aStoryWithAnApprovedSpec_stagesItAsAnInput() throws Exception {
        approveSpec();

        WorkflowRun stored = runRepo.findById(service.start(storyId).id()).orElseThrow();

        Map<String, Object> refs = objectMapper.readValue(stored.getInputArtifactRefs(), new TypeReference<>() {});
        assertThat(refs)
                .containsOnlyKeys("story_spec.md")
                .containsEntry("story_spec.md", "system/runs/" + stored.getId() + "/inputs/story_spec.md");
        assertThat(stagedTexts()).containsEntry("story_spec.md", "# Story spec (test fixture)");
    }

    @Test
    void aStartThatFails_discardsTheStagedSpec() {
        approveSpec();
        when(s3Client.copyObject(any(CopyObjectRequest.class))).thenThrow(new RuntimeException("storage down"));

        assertThatThrownBy(() -> service.start(storyId)).isInstanceOf(RuntimeException.class);

        ArgumentCaptor<PutObjectRequest> staged = ArgumentCaptor.forClass(PutObjectRequest.class);
        verify(s3Client, atLeastOnce()).putObject(staged.capture(), any(RequestBody.class));
        ArgumentCaptor<DeleteObjectRequest> deleted = ArgumentCaptor.forClass(DeleteObjectRequest.class);
        verify(s3Client, atLeastOnce()).deleteObject(deleted.capture());
        assertThat(deleted.getAllValues())
                .extracting(DeleteObjectRequest::key)
                .containsExactlyInAnyOrderElementsOf(staged.getAllValues().stream()
                        .map(PutObjectRequest::key)
                        .toList());
    }

    @Test
    void startForAutopilot_stampsTheAutopilot() {
        UUID autopilotId = UUID.randomUUID();
        autopilotRepo.insertDefaults(autopilotId);

        RunResponse started = service.startForAutopilot(storyId, autopilotId);

        assertThat(started.autopilotId()).isEqualTo(autopilotId);
        assertThat(runRepo.findById(started.id()).orElseThrow().getAutopilotId())
                .isEqualTo(autopilotId);
    }

    /** The tick read the roadmap before this lock was taken; a cancel since then still holds the Story. */
    @Test
    void startForAutopilot_refusesAStoryACancelHolds_whileAPersonMayStillStartIt() {
        UUID autopilotId = UUID.randomUUID();
        autopilotRepo.insertDefaults(autopilotId);
        UUID cancelled = service.start(storyId).id();
        setStatus(cancelled, WorkflowRunStatus.cancelled);

        // Only the reason: the tick's note already opens with "Story '<title>' was no longer startable: ".
        assertThatThrownBy(() -> service.startForAutopilot(storyId, autopilotId))
                .isInstanceOf(ConflictException.class)
                .hasMessage(NO_LONGER_STARTABLE);
        assertThat(runsOf(storyId)).extracting(WorkflowRun::getId).containsExactly(cancelled);

        assertThat(service.start(storyId).id()).isNotNull();
    }

    @Test
    void startForAutopilot_refusesAStoryAnUnfinishedOutsideTaskBlocks_whileAPersonMayStillStartIt() {
        UUID autopilotId = UUID.randomUUID();
        autopilotRepo.insertDefaults(autopilotId);
        TaskResponse own = taskService.create(storyId, new TaskRequest("Own work", "D"));
        UUID otherStory =
                storyService.create(epicId, new StoryRequest("Other", "D")).id();
        TaskResponse outside = taskService.create(otherStory, new TaskRequest("Outside work", "D"));
        dependencyService.create(new CreateDependencyRequest("task", outside.id(), "task", own.id()));

        assertThatThrownBy(() -> service.startForAutopilot(storyId, autopilotId))
                .isInstanceOf(ConflictException.class)
                .hasMessage(NO_LONGER_STARTABLE);

        // A person's run plans anyway, and ends blocked naming what it waits on.
        assertThat(service.start(storyId).id()).isNotNull();
    }

    @Test
    void theRouteAnswers201() throws Exception {
        mockMvc.perform(post("/api/v1/stories/" + storyId + "/run"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.story.id").value(storyId.toString()))
                .andExpect(jsonPath("$.story.title").value(STORY_TITLE))
                .andExpect(jsonPath("$.story.epicId").value(epicId.toString()))
                .andExpect(jsonPath("$.story.epicTitle").value(EPIC_TITLE));
    }

    @Test
    void theRouteAnswers409WhileARunIsLive() throws Exception {
        service.start(storyId);

        mockMvc.perform(post("/api/v1/stories/" + storyId + "/run")).andExpect(status().isConflict());
    }

    @Test
    void theRunResponseNamesItsStoryAndEpic() {
        assertThat(service.start(storyId).story())
                .isEqualTo(new RunStorySummary(storyId, STORY_TITLE, epicId, EPIC_TITLE));
    }

    @Test
    void aRunReadNamesItsStoryAndEpic() {
        UUID runId = service.start(storyId).id();

        assertThat(runService.getRun(runId).story())
                .isEqualTo(new RunStorySummary(storyId, STORY_TITLE, epicId, EPIC_TITLE));
    }

    @Test
    void aRunListingNamesItsStoryAndEpic() {
        UUID runId = service.start(storyId).id();

        assertThat(runService.listRuns(null, STORY_TITLE, PageRequest.of(0, 50)).getContent())
                .filteredOn(r -> r.id().equals(runId))
                .singleElement()
                .extracting(RunSummary::story)
                .isEqualTo(new RunStorySummary(storyId, STORY_TITLE, epicId, EPIC_TITLE));
    }

    @Test
    void aStoryReadCarriesItsNewestStoryRun_only() {
        assertThat(storyService.get(storyId).latestRun()).isNull();

        UUID runId = service.start(storyId).id();
        insertRun(storyDesignTemplateId(), "cancelled", Instant.now().plus(1, ChronoUnit.HOURS));

        assertThat(storyService.get(storyId).latestRun()).isEqualTo(new StoryLatestRun(runId, "pending"));
    }

    @Test
    void everyStoryReadCarriesTheLatestRun() {
        UUID runId = service.start(storyId).id();
        StoryLatestRun expected = new StoryLatestRun(runId, "pending");

        assertThat(storyService.list(epicId))
                .filteredOn(s -> s.id().equals(storyId))
                .singleElement()
                .extracting(StoryResponse::latestRun)
                .isEqualTo(expected);
        RoadmapGraphSnapshot graph = roadmapGraphService.getGraph(epicId);
        assertThat(graph.stories())
                .filteredOn(s -> s.id().equals(storyId))
                .singleElement()
                .extracting(StoryResponse::latestRun)
                .isEqualTo(expected);
    }

    /** The stamp is still unflushed when the read runs, so the read must flush it or miss the run. */
    @Test
    void theNewestRunQuerySeesTheStoryStampWithinTheStartsTransaction() {
        UUID runId = service.start(storyId).id();
        assertThat(jdbc.queryForList(
                        "SELECT id FROM workflow_run WHERE id = ? AND story_id IS NOT NULL", UUID.class, runId))
                .isEmpty();

        assertThat(service.latestStoryRuns(List.of(storyId)))
                .extractingByKey(storyId)
                .extracting(WorkflowRun::getId)
                .isEqualTo(runId);
    }

    /** A soft-deleted run never counts. */
    @Test
    void theLatestRunIsTheNewestUndeletedOne() {
        UUID first = service.start(storyId).id();
        setStatus(first, WorkflowRunStatus.failed);
        UUID second = service.start(storyId).id();
        assertThat(storyService.get(storyId).latestRun()).isEqualTo(new StoryLatestRun(second, "pending"));

        entityManager.flush();
        runRepo.softDeleteAllByIds(List.of(second), Instant.now());

        assertThat(storyService.get(storyId).latestRun()).isEqualTo(new StoryLatestRun(first, "failed"));
    }

    // ---- helpers ----

    private void approveSpec() {
        entityManager.flush();
        StorySpecFixtures.approve(jdbc, storyId);
    }

    private Map<String, Object> inputs(WorkflowRun run) throws Exception {
        return objectMapper.readValue(run.getInputs(), new TypeReference<>() {});
    }

    private Map<String, String> stagedTexts() throws Exception {
        ArgumentCaptor<PutObjectRequest> requests = ArgumentCaptor.forClass(PutObjectRequest.class);
        ArgumentCaptor<RequestBody> bodies = ArgumentCaptor.forClass(RequestBody.class);
        verify(s3Client, atLeastOnce()).putObject(requests.capture(), bodies.capture());
        Map<String, String> byName = new HashMap<>();
        for (int i = 0; i < requests.getAllValues().size(); i++) {
            String key = requests.getAllValues().get(i).key();
            byName.put(
                    key.substring(key.lastIndexOf('/') + 1),
                    new String(
                            bodies.getAllValues()
                                    .get(i)
                                    .contentStreamProvider()
                                    .newStream()
                                    .readAllBytes(),
                            StandardCharsets.UTF_8));
        }
        return byName;
    }

    private UUID storyDesignTemplateId() {
        return TaskRunFixtures.templateId(jdbc, GraphIds.STORY_DESIGN);
    }

    private UUID insertRun(UUID templateId, String status, Instant createdAt) {
        entityManager.flush();
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, created_at)"
                        + " VALUES (?, CAST(? AS workflow_run_status), ?, CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                templateId,
                status,
                storyId,
                createdAt.toString());
    }

    private void setStatus(UUID runId, WorkflowRunStatus status) {
        WorkflowRun run = runRepo.findById(runId).orElseThrow();
        run.setStatus(status);
        runRepo.saveAndFlush(run);
    }

    private List<WorkflowRun> runsOf(UUID storyId) {
        return runRepo.findByStoryIdInAndStatusInAndDeletedAtIsNull(
                List.of(storyId), List.of(WorkflowRunStatus.values()));
    }
}
