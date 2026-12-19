package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.Task;
import com.choruskube.core.model.WorkItemDependency;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.BlockableItemType;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.util.RepoNameUtil;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * The rule in memory, plus the two holds that only the real newest-run query can decide: which
 * template a run belongs to is not something the rule itself can see.
 */
@Transactional
class StoryRunEligibilityTest extends SharedContextTest {

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @Autowired
    private StoryRunService storyRunService;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private JdbcTemplate jdbc;

    @PersistenceContext
    private EntityManager entityManager;

    private final Epic epic = epic();
    private final Story story = story(epic);

    /** What {@code loadEpicCandidates} reads: this Epic's own items. */
    private final Map<UUID, String> candidateStatuses = new HashMap<>();

    /** What only {@code assemble} resolves: a direct blocker that lives in another Epic. */
    private final Map<UUID, String> externalStatuses = new HashMap<>();

    private final List<WorkItemDependency> edges = new ArrayList<>();
    private final Set<UUID> storiesWithLiveRun = new HashSet<>();
    private final Map<UUID, WorkflowRun> latestRuns = new HashMap<>();
    private final List<Task> tasks = new ArrayList<>();

    @Test
    void aStoryWithABacklogTaskAndNoBlocker_isStartable() {
        task(WorkItemStatus.done);
        task(WorkItemStatus.backlog);

        assertThat(startable()).isTrue();
    }

    @Test
    void aStoryWithNoTasks_isStartable() {
        // Its plan is what creates the Tasks, so waiting for one would wait forever.
        assertThat(startable()).isTrue();
    }

    @Test
    void aStoryWhoseTasksAllStarted_isNotStartable() {
        task(WorkItemStatus.in_progress);
        task(WorkItemStatus.done);

        assertThat(startable()).isFalse();
    }

    @Test
    void aDoneOrRolledOutStory_isNotStartable() {
        task(WorkItemStatus.backlog);
        candidateStatuses.put(story.getId(), WorkItemStatus.done.name());
        assertThat(startable()).isFalse();

        candidateStatuses.put(story.getId(), WorkItemStatus.backlog.name());
        story.setStage(WorkItemStatus.rolled_out);
        assertThat(startable()).isFalse();
    }

    @Test
    void aLiveRunBlocksAStart() {
        task(WorkItemStatus.backlog);
        storiesWithLiveRun.add(story.getId());

        assertThat(startable()).isFalse();
    }

    @Test
    void anUnfinishedOutsideBlockerBlocksIt_untilItIsDone() {
        Task own = task(WorkItemStatus.backlog);
        UUID outside = inEpicItem(WorkItemStatus.in_progress);
        blocks(outside, BlockableItemType.task, own.getId(), BlockableItemType.task);

        assertThat(startable()).isFalse();

        candidateStatuses.put(outside, WorkItemStatus.done.name());
        assertThat(startable()).isTrue();
    }

    @Test
    void aBlockerOfItsEpicInAnotherEpic_blocksIt_untilTheReadinessWalkReadsItDone() {
        task(WorkItemStatus.backlog);
        UUID blockingEpic = UUID.randomUUID();
        externalStatuses.put(blockingEpic, WorkItemStatus.in_progress.name());
        blocks(blockingEpic, BlockableItemType.epic, epic.getId(), BlockableItemType.epic);

        assertThat(startable()).isFalse();

        externalStatuses.put(blockingEpic, WorkItemStatus.done.name());
        assertThat(startable()).isTrue();
    }

    @Test
    void aBlockerOfADoneTask_doesNotBlockIt() {
        Task done = task(WorkItemStatus.done);
        task(WorkItemStatus.backlog);
        UUID outside = inEpicItem(WorkItemStatus.in_progress);
        blocks(outside, BlockableItemType.task, done.getId(), BlockableItemType.task);

        assertThat(startable()).isTrue();
    }

    @Test
    void aSiblingTaskBlockingAnother_doesNotBlockTheStory() {
        Task first = task(WorkItemStatus.backlog);
        Task second = task(WorkItemStatus.backlog);
        blocks(first.getId(), BlockableItemType.task, second.getId(), BlockableItemType.task);

        assertThat(startable()).isTrue();
    }

    @Test
    void aBlockedRun_neverHoldsTheStory() {
        task(WorkItemStatus.backlog);
        latestRun(WorkflowRunStatus.blocked);

        assertThat(holdingRun()).isEmpty();
        assertThat(startable()).isTrue();
    }

    @Test
    void aFailedOrCancelledRun_holdsIt() {
        task(WorkItemStatus.backlog);
        for (WorkflowRunStatus ended : List.of(WorkflowRunStatus.failed, WorkflowRunStatus.cancelled)) {
            WorkflowRun run = latestRun(ended);

            assertThat(holdingRun()).as(ended.name()).contains(run);
            assertThat(startable()).as(ended.name()).isFalse();
        }
    }

    @Test
    void aCompletedRun_doesNotHoldIt() {
        task(WorkItemStatus.backlog);
        latestRun(WorkflowRunStatus.completed);

        assertThat(holdingRun()).isEmpty();
        assertThat(startable()).isTrue();
    }

    @Test
    void aCancelledStoryDesignRun_doesNotHoldItsStory() {
        UUID storyId = persistedStory();
        insertRun(storyId, GraphIds.STORY_DESIGN, "cancelled", Instant.now());

        Map<UUID, WorkflowRun> newest = storyRunService.latestStoryRuns(List.of(storyId));

        assertThat(newest).doesNotContainKey(storyId);
        assertThat(StoryRunEligibility.holdingRun(withId(storyId), newest)).isEmpty();
    }

    @Test
    void aFailedStoryRunRun_holdsIt() {
        UUID storyId = persistedStory();
        UUID failed = insertRun(storyId, GraphIds.STORY_RUN, "failed", Instant.now());
        insertRun(storyId, GraphIds.STORY_DESIGN, "cancelled", Instant.now().plus(1, ChronoUnit.HOURS));

        Map<UUID, WorkflowRun> newest = storyRunService.latestStoryRuns(List.of(storyId));

        assertThat(StoryRunEligibility.holdingRun(withId(storyId), newest))
                .map(WorkflowRun::getId)
                .contains(failed);
    }

    @Test
    void aBlockerStoryWithAnApprovedSpecButUndoneTasks_stillBlocks() {
        // The rule takes no spec versions at all: a Story builds on what its blockers merged, not
        // on what they designed, so dependent Stories run one after another.
        task(WorkItemStatus.backlog);
        UUID blocker = inEpicItem(WorkItemStatus.in_progress);
        blocks(blocker, BlockableItemType.story, story.getId(), BlockableItemType.story);

        assertThat(startable()).isFalse();
    }

    @Test
    void aHeldStoryWithNoBacklogWork_awaitsNoRun() {
        // Only a Story a start would act on is reported as held; one whose work all started is not.
        task(WorkItemStatus.in_progress);
        latestRun(WorkflowRunStatus.cancelled);

        assertThat(StoryRunEligibility.awaitsRun(story, candidates(), storiesWithLiveRun))
                .isFalse();
    }

    private boolean startable() {
        EpicReadinessAssembler.EpicCandidates candidates = candidates();
        Map<UUID, String> effective = new HashMap<>(candidateStatuses);
        effective.putAll(externalStatuses);
        EpicReadinessAssembler.Assembly assembly =
                new EpicReadinessAssembler.Assembly(Map.of(), List.of(), List.of(), edges, Map.of(), effective);
        return StoryRunEligibility.isStartable(story, candidates, assembly, storiesWithLiveRun, latestRuns);
    }

    private Optional<WorkflowRun> holdingRun() {
        return StoryRunEligibility.holdingRun(story, latestRuns);
    }

    private EpicReadinessAssembler.EpicCandidates candidates() {
        candidateStatuses.putIfAbsent(story.getId(), WorkItemStatus.backlog.name());
        tasks.forEach(t -> candidateStatuses.put(t.getId(), t.getStatus().name()));
        return new EpicReadinessAssembler.EpicCandidates(
                List.of(story),
                Map.of(story.getId(), List.copyOf(tasks)),
                Set.copyOf(candidateStatuses.keySet()),
                Map.copyOf(candidateStatuses),
                Map.of(story.getId(), epic.getId()));
    }

    private WorkflowRun latestRun(WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setId(UUID.randomUUID());
        run.setStoryId(story.getId());
        run.setStatus(status);
        latestRuns.put(story.getId(), run);
        return run;
    }

    private Task task(WorkItemStatus status) {
        Task t = new Task();
        t.setId(UUID.randomUUID());
        t.setStoryId(story.getId());
        t.setStatus(status);
        tasks.add(t);
        return t;
    }

    /** An item of this Epic outside the Story: another Story, or a Task of one. */
    private UUID inEpicItem(WorkItemStatus status) {
        UUID id = UUID.randomUUID();
        candidateStatuses.put(id, status.name());
        return id;
    }

    private void blocks(
            UUID blockingId, BlockableItemType blockingType, UUID blockedId, BlockableItemType blockedType) {
        WorkItemDependency edge = new WorkItemDependency();
        edge.setId(UUID.randomUUID());
        edge.setBlockingItemId(blockingId);
        edge.setBlockingItemType(blockingType);
        edge.setBlockedItemId(blockedId);
        edge.setBlockedItemType(blockedType);
        edges.add(edge);
    }

    private UUID persistedStory() {
        String url = "https://github.com/test/story-run-eligibility-" + UUID.randomUUID() + ".git";
        GitRepo repo = new GitRepo();
        repo.setUrl(url);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(url));
        UUID projectId = gitRepoRepo.save(repo).getId();
        UUID epicId = epicService
                .create(new EpicRequest("Epic", "Epic desc", null, projectId), null)
                .id();
        return storyService
                .create(epicId, new StoryRequest("Story", "Story desc"))
                .id();
    }

    private UUID insertRun(UUID storyId, String graphId, String status, Instant createdAt) {
        entityManager.flush();
        UUID templateId = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(graphId)
                .orElseThrow()
                .getId();
        return jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id, created_at)"
                        + " VALUES (?, CAST(? AS workflow_run_status), ?, CAST(? AS timestamptz)) RETURNING id",
                UUID.class,
                templateId,
                status,
                storyId,
                createdAt.toString());
    }

    private static Story withId(UUID id) {
        Story s = new Story();
        s.setId(id);
        return s;
    }

    private static Epic epic() {
        Epic e = new Epic();
        e.setId(UUID.randomUUID());
        e.setStage(WorkItemStatus.backlog);
        return e;
    }

    private static Story story(Epic parent) {
        Story s = new Story();
        s.setId(UUID.randomUUID());
        s.setEpicId(parent.getId());
        s.setTitle("Story");
        s.setStage(WorkItemStatus.backlog);
        return s;
    }
}
