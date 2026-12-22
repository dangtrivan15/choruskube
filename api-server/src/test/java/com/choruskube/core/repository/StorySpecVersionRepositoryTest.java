package com.choruskube.core.repository;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.model.Epic;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.NodeExecution;
import com.choruskube.core.model.Story;
import com.choruskube.core.model.StorySpecVersion;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.NodeExecutionStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class StorySpecVersionRepositoryTest extends SharedContextTest {

    @Autowired
    private StorySpecVersionRepository versionRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private NodeExecutionRepository execRepo;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private EpicRepository epicRepo;

    @Autowired
    private StoryRepository storyRepo;

    @Autowired
    private JdbcTemplate jdbc;

    private GitRepo project;
    private Epic epic;
    private GraphTemplate template;
    private TemplateNode templateNode;
    private int iteration;

    @BeforeEach
    void setUp() {
        iteration = 1;
        project = new GitRepo();
        project.setName("story-spec-repo-test-" + UUID.randomUUID());
        project.setUrl("https://github.com/acme/story-spec-repo-test.git");
        project = gitRepoRepo.save(project);

        epic = new Epic();
        epic.setSoftwareProjectId(project.getId());
        epic.setTitle("Story spec epic");
        epic.setDescription("d");
        epic = epicRepo.save(epic);

        template = new GraphTemplate();
        template.setName("Story Spec Repo Test Template");
        template.setGraphId("story-spec-repo-test-" + UUID.randomUUID());
        template.setVersion(1);
        template = graphTemplateRepo.save(template);

        NodeDefinition nodeDef = new NodeDefinition();
        nodeDef.setName("story-spec-repo-test-node-" + UUID.randomUUID());
        nodeDef.setExecutorType(ExecutorType.human);
        nodeDef.setSkills("[]");
        nodeDef.setInputSpec("{}");
        nodeDef.setOutputSpec("{}");
        nodeDef.setSecrets("[]");
        nodeDef = nodeDefRepo.save(nodeDef);

        templateNode = new TemplateNode();
        templateNode.setGraphTemplateId(template.getId());
        templateNode.setNodeDefinitionId(nodeDef.getId());
        templateNode.setLabel("analyze");
        templateNode.setConfigOverrides("{}");
        templateNode.setEntrypoint(true);
        templateNode = templateNodeRepo.save(templateNode);
    }

    private Story newStory(String title) {
        Story story = new Story();
        story.setEpicId(epic.getId());
        story.setTitle(title);
        story.setDescription("d");
        return storyRepo.saveAndFlush(story);
    }

    private WorkflowRun newRun(UUID storyId, WorkflowRunStatus status) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setStoryId(storyId);
        run.setStatus(status);
        return runRepo.saveAndFlush(run);
    }

    private StorySpecVersion version(UUID storyId, int version) {
        StorySpecVersion row = new StorySpecVersion();
        row.setStoryId(storyId);
        row.setVersion(version);
        row.setContent("# spec v" + version);
        return row;
    }

    @Test
    void uniqueStoryAndVersion() {
        Story story = newStory("unique");
        versionRepo.saveAndFlush(version(story.getId(), 1));

        assertThatThrownBy(() -> versionRepo.saveAndFlush(version(story.getId(), 1)))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void currentVersions_returnsMaxPerStory() {
        Story a = newStory("A");
        Story b = newStory("B");
        versionRepo.saveAndFlush(version(a.getId(), 1));
        versionRepo.saveAndFlush(version(a.getId(), 2));
        versionRepo.saveAndFlush(version(b.getId(), 1));

        Map<UUID, Integer> current = versionRepo.findCurrentVersions(List.of(a.getId(), b.getId())).stream()
                .collect(Collectors.toMap(StoryVersionView::getStoryId, StoryVersionView::getVersion));

        assertThat(current).containsExactlyInAnyOrderEntriesOf(Map.of(a.getId(), 2, b.getId(), 1));
    }

    @Test
    void finders_resolveLatestAndSpecificVersions() {
        Story story = newStory("finders");
        UUID runId = newRun(story.getId(), WorkflowRunStatus.completed).getId();
        versionRepo.saveAndFlush(version(story.getId(), 1));
        StorySpecVersion v2 = version(story.getId(), 2);
        v2.setRunId(runId);
        versionRepo.saveAndFlush(v2);

        assertThat(versionRepo.findFirstByStoryIdOrderByVersionDesc(story.getId()))
                .get()
                .extracting(StorySpecVersion::getVersion)
                .isEqualTo(2);
        assertThat(versionRepo.findByStoryIdAndVersion(story.getId(), 1))
                .get()
                .extracting(StorySpecVersion::getContent)
                .isEqualTo("# spec v1");
        assertThat(versionRepo.findMetaByStoryIdOrderByVersionAsc(story.getId()))
                .extracting(StorySpecVersionMetaView::getVersion)
                .containsExactly(1, 2);
        assertThat(versionRepo.findByRunId(runId))
                .get()
                .extracting(StorySpecVersion::getVersion)
                .isEqualTo(2);
        assertThat(versionRepo.findByStoryIdAndVersion(story.getId(), 3)).isEmpty();
    }

    @Test
    void approvedAt_isSetAndTruncatedToMicros() {
        Story story = newStory("approved-at");
        StorySpecVersion saved = versionRepo.saveAndFlush(version(story.getId(), 1));

        assertThat(saved.getApprovedAt()).isNotNull();
        assertThat(saved.getApprovedAt().getNano() % 1000).isZero();
    }

    @Test
    void reviewCapturedCheck_rejectsFinalReviewSetWhileCapturedAtIsNull() {
        Story story = newStory("review-check");

        assertThatThrownBy(() -> jdbc.update(
                        "INSERT INTO story_spec_version (story_id, version, content, final_review) "
                                + "VALUES (?, 1, 'c', 'has text')",
                        story.getId()))
                .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test
    void deletingStory_cascadesVersionsAndConflicts_andNullsRunStoryId() {
        Story story = newStory("cascade");
        WorkflowRun designRun = newRun(story.getId(), WorkflowRunStatus.completed);
        WorkflowRun taskRun = newRun(null, WorkflowRunStatus.running);
        versionRepo.saveAndFlush(version(story.getId(), 1));
        conflict(story, taskRun, taskRun, null);

        jdbc.update("DELETE FROM story WHERE id = ?", story.getId());

        assertThat(count("story_spec_version", story.getId())).isZero();
        assertThat(count("story_conflict", story.getId())).isZero();
        assertThat(jdbc.queryForObject("SELECT story_id FROM workflow_run WHERE id = ?", UUID.class, designRun.getId()))
                .isNull();
    }

    /** Run deletes are hard deletes: a Task run takes its conflicts with it, a revision run only its references. */
    @Test
    void deletingRuns_cascadesTheirConflicts_andNullsTheReferencesToThem() {
        Story story = newStory("run-deletes");
        WorkflowRun revision = newRun(story.getId(), WorkflowRunStatus.completed);
        WorkflowRun endedTaskRun = newRun(null, WorkflowRunStatus.cancelled);
        WorkflowRun survivingTaskRun = newRun(null, WorkflowRunStatus.running);
        // The Analyze execution belongs to a third run, so only task_run_id can take the conflict away.
        WorkflowRun analyzeHolder = newRun(null, WorkflowRunStatus.running);
        StorySpecVersion approved = version(story.getId(), 1);
        approved.setRunId(revision.getId());
        versionRepo.saveAndFlush(approved);
        conflict(story, analyzeHolder, endedTaskRun, revision);
        UUID kept = conflict(story, survivingTaskRun, survivingTaskRun, revision);

        jdbc.update("DELETE FROM workflow_run WHERE id = ?", endedTaskRun.getId());

        assertThat(jdbc.queryForList("SELECT id FROM story_conflict WHERE story_id = ?", UUID.class, story.getId()))
                .containsExactly(kept);

        jdbc.update("DELETE FROM workflow_run WHERE id = ?", revision.getId());

        assertThat(jdbc.queryForObject("SELECT revision_run_id FROM story_conflict WHERE id = ?", UUID.class, kept))
                .isNull();
        assertThat(jdbc.queryForObject(
                        "SELECT run_id FROM story_spec_version WHERE id = ?", UUID.class, approved.getId()))
                .isNull();
        assertThat(count("story_spec_version", story.getId())).isEqualTo(1);
    }

    @Test
    void workflowRun_findsRunsByStoryAndStatus_skippingDeleted() {
        Story story = newStory("run-finders");
        WorkflowRun deleted = newRun(story.getId(), WorkflowRunStatus.running);
        jdbc.update("UPDATE workflow_run SET deleted_at = now() WHERE id = ?", deleted.getId());
        WorkflowRun running = newRun(story.getId(), WorkflowRunStatus.running);
        newRun(story.getId(), WorkflowRunStatus.completed);

        assertThat(runRepo.findByStoryIdInAndStatusInAndDeletedAtIsNull(
                        List.of(story.getId()), List.of(WorkflowRunStatus.running, WorkflowRunStatus.pending)))
                .extracting(WorkflowRun::getId)
                .containsExactly(running.getId());
    }

    @Test
    void completedDesignRunsWithoutVersion_listsOnlyUnrecordedCompletedDesignRuns() {
        Story story = newStory("unrecorded");
        WorkflowRun unrecorded = approvedPlan(newRun(story.getId(), WorkflowRunStatus.completed));
        WorkflowRun nothingToRecord = newRun(story.getId(), WorkflowRunStatus.completed);
        WorkflowRun recorded = approvedPlan(newRun(story.getId(), WorkflowRunStatus.completed));
        WorkflowRun stillRunning = approvedPlan(newRun(story.getId(), WorkflowRunStatus.running));
        WorkflowRun taskRun = approvedPlan(newRun(null, WorkflowRunStatus.completed));
        StorySpecVersion row = version(story.getId(), 1);
        row.setRunId(recorded.getId());
        versionRepo.saveAndFlush(row);

        assertThat(runRepo.findCompletedDesignRunsWithoutVersion())
                .extracting(WorkflowRun::getId)
                .contains(unrecorded.getId())
                .doesNotContain(nothingToRecord.getId(), recorded.getId(), stillRunning.getId(), taskRun.getId());
    }

    /** A completed Plan pass and, after it, the approval a completed story run's record reads. */
    private WorkflowRun approvedPlan(WorkflowRun run) {
        Instant planned = Instant.now().minus(2, ChronoUnit.MINUTES);
        completedExecution(run, StoryRunGraph.PLAN, StoryRunGraph.READY, planned);
        completedExecution(run, StoryRunGraph.APPROVE_PLAN, StoryRunGraph.APPROVED, planned.plusSeconds(60));
        return run;
    }

    private void completedExecution(WorkflowRun run, String label, String decision, Instant completedAt) {
        NodeExecution exec = new NodeExecution();
        exec.setWorkflowRunId(run.getId());
        exec.setTemplateNodeId(templateNode.getId());
        exec.setGraphVersion(1);
        exec.setIteration(iteration++);
        exec.setLabel(label);
        exec.setDecision(decision);
        exec.setStatus(NodeExecutionStatus.completed);
        exec.setCompletedAt(completedAt);
        execRepo.saveAndFlush(exec);
    }

    @Test
    void fixtureApprove_incrementsVersion() {
        Story story = newStory("fixture");

        assertThat(StorySpecFixtures.approve(jdbc, story.getId())).isEqualTo(1);
        assertThat(StorySpecFixtures.approve(jdbc, story.getId())).isEqualTo(2);
        assertThat(versionRepo.findByStoryIdAndVersion(story.getId(), 2))
                .get()
                .extracting(StorySpecVersion::getContent)
                .isEqualTo("# Story spec (test fixture)");
    }

    @Test
    void storyConflictRunReferences_areIndexed() {
        // Deleting a run checks story_conflict through both references; unindexed, each run
        // delete scans the whole table.
        List<String> indexDefs = jdbc.queryForList(
                "SELECT indexdef FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'story_conflict'",
                String.class);

        assertThat(indexDefs)
                .anySatisfy(def -> assertThat(def).endsWith("(task_run_id)"))
                .anySatisfy(def -> assertThat(def).endsWith("(revision_run_id)"));
    }

    /** Inserted by SQL: no entity maps the table, which an upgraded install still holds rows of. */
    private UUID conflict(Story story, WorkflowRun analyzeRun, WorkflowRun taskRun, WorkflowRun revisionOrNull) {
        NodeExecution analyze = new NodeExecution();
        analyze.setWorkflowRunId(analyzeRun.getId());
        analyze.setTemplateNodeId(templateNode.getId());
        analyze.setGraphVersion(1);
        analyze.setIteration(iteration++);
        analyze.setStatus(NodeExecutionStatus.completed);
        analyze = execRepo.saveAndFlush(analyze);
        return jdbc.queryForObject(
                "INSERT INTO story_conflict (story_id, task_run_id, analyze_node_execution_id, raised_against_version,"
                        + " report, revision_run_id) VALUES (?, ?, ?, 1, 'report', ?) RETURNING id",
                UUID.class,
                story.getId(),
                taskRun.getId(),
                analyze.getId(),
                revisionOrNull == null ? null : revisionOrNull.getId());
    }

    private long count(String table, UUID storyId) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table + " WHERE story_id = ?", Long.class, storyId);
    }
}
