package com.choruskube.core.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.StorySpecFixtures;
import com.choruskube.core.config.OrgSecurity;
import com.choruskube.core.dto.EpicRequest;
import com.choruskube.core.dto.EpicResponse;
import com.choruskube.core.dto.StoryRequest;
import com.choruskube.core.dto.StoryResponse;
import com.choruskube.core.dto.TaskRequest;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.Priority;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.model.enums.WorkflowRunStatus;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.service.EpicService;
import com.choruskube.core.service.RunEventPublisher;
import com.choruskube.core.service.StoryService;
import com.choruskube.core.service.TaskService;
import com.choruskube.core.util.RepoNameUtil;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.persistence.EntityManager;
import jakarta.persistence.PersistenceContext;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;
import software.amazon.awssdk.services.s3.S3Client;

/**
 * {@code lane} on {@code GET /api/v1/epics} and {@code GET /api/v1/stories}: the board column an
 * item sits in, derived from its Tasks. "Done" must agree with {@code progress}, so each fixture
 * also asserts the response's own counts.
 */
@Transactional
public class BoardLaneListTest extends SharedContextTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private ObjectMapper objectMapper;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private EpicService epicService;

    @Autowired
    private StoryService storyService;

    @Autowired
    private TaskService taskService;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private GraphTemplateRepository graphTemplateRepo;

    @Autowired
    private WorkflowRunRepository workflowRunRepo;

    @PersistenceContext
    private EntityManager entityManager;

    @MockitoBean
    private RunEventPublisher runEventPublisher;

    @MockitoBean
    private OrgSecurity orgSecurity;

    @MockitoBean
    private S3Client s3Client;

    @BeforeEach
    void allowAll() {
        when(orgSecurity.canRead()).thenReturn(true);
        when(orgSecurity.canOperate()).thenReturn(true);
        when(orgSecurity.canAdmin()).thenReturn(true);
        when(orgSecurity.isPlatformAdmin()).thenReturn(true);
    }

    private record EpicFixture(
            UUID empty,
            UUID emptyStoryOnly,
            UUID doneInProgress,
            UUID doneBacklog,
            UUID doneWithEmptySibling,
            UUID rolledOutDone,
            UUID partial) {}

    @Test
    void epics_eachLaneHoldsExactlyItsEpics() throws Exception {
        EpicFixture f = epicFixture();

        assertThat(epicIds("backlog", null, f)).containsExactlyInAnyOrder(f.empty, f.emptyStoryOnly);
        assertThat(epicIds("in_progress", null, f)).containsExactly(f.partial);
        assertThat(epicIds("done", null, f))
                .containsExactlyInAnyOrder(f.doneInProgress, f.doneBacklog, f.doneWithEmptySibling);
        assertThat(epicIds("rolled_out", null, f)).containsExactly(f.rolledOutDone);
    }

    @Test
    void epics_laneAgreesWithProgressCounts() throws Exception {
        EpicFixture f = epicFixture();
        Set<UUID> fixture = fixtureIds(f);

        Set<UUID> doneByProgress = new HashSet<>();
        for (JsonNode e : listEpics(null, null).get("content")) {
            UUID id = UUID.fromString(e.get("id").asText());
            JsonNode p = e.get("progress");
            boolean allDone = p.get("totalTasks").asInt() > 0
                    && p.get("doneTasks").asInt() == p.get("totalTasks").asInt();
            if (fixture.contains(id)
                    && allDone
                    && !"rolled_out".equals(e.get("stage").asText())) {
                doneByProgress.add(id);
            }
        }

        assertThat(epicIds("done", null, f)).isEqualTo(doneByProgress);
    }

    @Test
    void epics_laneCombinesWithPriority() throws Exception {
        EpicFixture f = epicFixture();
        epicService.updatePriority(f.doneBacklog, Priority.high);

        assertThat(epicIds("done", "high", f)).containsExactly(f.doneBacklog);
        assertThat(epicIds("backlog", "high", f)).isEmpty();
    }

    @Test
    void epics_unknownLane_returns400() throws Exception {
        mockMvc.perform(get("/api/v1/epics").param("lane", "sideways")).andExpect(status().isBadRequest());
    }

    @Test
    void epics_totalAndPagesCountOnlyTheLane() throws Exception {
        epicFixture();

        // "Lane" matches every fixture Epic, so only the lane predicate narrows to the 3 Done ones.
        JsonNode first = page("/api/v1/epics", "lane", "done", "title", "Lane", "size", "2", "page", "0");
        assertThat(first.get("totalElements").asInt()).isEqualTo(3);
        assertThat(first.get("content")).hasSize(2);

        JsonNode second = page("/api/v1/epics", "lane", "done", "title", "Lane", "size", "2", "page", "1");
        assertThat(second.get("totalElements").asInt()).isEqualTo(3);
        assertThat(second.get("content")).hasSize(1);
    }

    @Test
    void epics_pagingThroughRowsWithOneUpdatedAt_returnsEveryRowOnce() throws Exception {
        GitRepo repo = repo("https://github.com/test/lane-ties-" + UUID.randomUUID() + ".git");
        Set<UUID> expected = new HashSet<>();
        for (int i = 0; i < 25; i++) expected.add(epic(repo, "TieBreak " + i).id());
        entityManager.flush();
        entityManager.clear();
        jdbc.update("UPDATE epic SET updated_at = ?::timestamptz WHERE title LIKE 'TieBreak %'", LONG_AGO);

        List<UUID> seen = new java.util.ArrayList<>();
        for (int p = 0; p < 13; p++) {
            var req = get("/api/v1/epics")
                    .param("title", "TieBreak")
                    .param("size", "2")
                    .param("page", String.valueOf(p))
                    .param("sort", SORT_KEYS);
            seen.addAll(ids(objectMapper.readTree(mockMvc.perform(req)
                    .andExpect(status().isOk())
                    .andReturn()
                    .getResponse()
                    .getContentAsString())));
        }

        assertThat(seen).hasSize(25).doesNotHaveDuplicates();
        assertThat(new HashSet<>(seen)).isEqualTo(expected);
    }

    @Test
    void stories_totalAndPagesCountOnlyTheLane() throws Exception {
        // Stories have no title filter, so the fixture is measured against what the lane held before it.
        int before = page("/api/v1/stories", "lane", "done", "size", "1")
                .get("totalElements")
                .asInt();
        EpicResponse epic = makeEpic("https://github.com/test/lane-stories-page.git", "Lane Pages");
        story(epic.id(), "empty", WorkItemStatus.backlog);
        story(epic.id(), "doneA", WorkItemStatus.in_progress, "done");
        story(epic.id(), "doneB", WorkItemStatus.backlog, "done");
        story(epic.id(), "partial", WorkItemStatus.in_progress, "done", "backlog");
        story(epic.id(), "rolledOut", WorkItemStatus.rolled_out, "done");

        JsonNode first = page("/api/v1/stories", "lane", "done", "size", "1", "page", "0");
        assertThat(first.get("totalElements").asInt()).isEqualTo(before + 2);
        assertThat(first.get("content")).hasSize(1);

        JsonNode second = page("/api/v1/stories", "lane", "done", "size", "1", "page", "1");
        assertThat(second.get("totalElements").asInt()).isEqualTo(before + 2);
        assertThat(second.get("content")).hasSize(1);
    }

    private static final String[] SORT_KEYS = {"updatedAt,desc", "id,desc"};

    private static final List<WorkItemStatus> STAGES =
            List.of(WorkItemStatus.backlog, WorkItemStatus.in_progress, WorkItemStatus.rolled_out);

    @Test
    void stories_laneEqualsLaneDerivedFromProgress_forEveryTaskStatus() throws Exception {
        EpicResponse epic = makeEpic("https://github.com/test/lane-stories-agree.git", "Lane Agree");
        Set<UUID> mine = new HashSet<>();
        for (WorkItemStatus stage : STAGES) {
            for (WorkItemStatus s : WorkItemStatus.values()) {
                mine.add(story(epic.id(), "one " + stage + s, stage, s.name()).id());
                mine.add(story(epic.id(), "mix " + stage + s, stage, "done", s.name())
                        .id());
            }
        }

        assertLanesMatchProgress("/api/v1/stories", mine);
    }

    @Test
    void epics_laneEqualsLaneDerivedFromProgress_forEveryTaskStatus() throws Exception {
        GitRepo repo = repo("https://github.com/test/lane-epics-agree-" + UUID.randomUUID() + ".git");
        Set<UUID> mine = new HashSet<>();
        for (WorkItemStatus stage : STAGES) {
            for (WorkItemStatus s : WorkItemStatus.values()) {
                UUID one = epic(repo, "Lane one " + stage + s).id();
                story(one, "a", WorkItemStatus.backlog, s.name());
                epicService.updateStage(one, stage);
                UUID mix = epic(repo, "Lane mix " + stage + s).id();
                story(mix, "a", WorkItemStatus.backlog, "done");
                story(mix, "b", WorkItemStatus.backlog, s.name());
                epicService.updateStage(mix, stage);
                mine.add(one);
                mine.add(mix);
            }
        }

        assertLanesMatchProgress("/api/v1/epics", mine);
    }

    /** Every item must be in exactly the lane its own {@code stage} and {@code progress} imply. */
    private void assertLanesMatchProgress(String path, Set<UUID> mine) throws Exception {
        java.util.Map<UUID, String> expected = new java.util.HashMap<>();
        for (JsonNode n : page(path, "size", "500").get("content")) {
            UUID id = UUID.fromString(n.get("id").asText());
            if (!mine.contains(id)) continue;
            JsonNode p = n.get("progress");
            String stage = n.get("stage").asText();
            boolean allDone = p.get("totalTasks").asInt() > 0
                    && p.get("doneTasks").asInt() == p.get("totalTasks").asInt();
            expected.put(id, allDone && !"rolled_out".equals(stage) ? "done" : stage);
        }
        assertThat(expected).hasSameSizeAs(mine);
        for (String lane : List.of("backlog", "in_progress", "done", "rolled_out")) {
            Set<UUID> inLane = new HashSet<>();
            for (JsonNode n : page(path, "lane", lane, "size", "500").get("content")) {
                inLane.add(UUID.fromString(n.get("id").asText()));
            }
            inLane.retainAll(mine);
            Set<UUID> want = new HashSet<>();
            expected.forEach((id, l) -> {
                if (l.equals(lane)) want.add(id);
            });
            assertThat(inLane).as("lane " + lane).isEqualTo(want);
        }
    }

    private JsonNode page(String path, String... params) throws Exception {
        var req = get(path);
        for (int i = 0; i < params.length; i += 2) req = req.param(params[i], params[i + 1]);
        return objectMapper.readTree(mockMvc.perform(req)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
    }

    @Test
    void stories_eachLaneHoldsExactlyItsStories() throws Exception {
        EpicResponse epic = makeEpic("https://github.com/test/lane-stories.git", "Lane Stories");
        UUID empty = story(epic.id(), "empty", WorkItemStatus.backlog).id();
        UUID doneInProgress = story(epic.id(), "doneInProgress", WorkItemStatus.in_progress, "done")
                .id();
        UUID doneBacklog = story(epic.id(), "doneBacklog", WorkItemStatus.backlog, "done", "done")
                .id();
        UUID rolledOutDone = story(epic.id(), "rolledOutDone", WorkItemStatus.rolled_out, "done")
                .id();
        UUID partial = story(epic.id(), "partial", WorkItemStatus.in_progress, "done", "backlog")
                .id();
        UUID started = story(epic.id(), "started", WorkItemStatus.backlog, "in_progress")
                .id();
        Set<UUID> mine = Set.of(empty, doneInProgress, doneBacklog, rolledOutDone, partial, started);

        assertThat(storyIds("backlog", null, mine)).containsExactlyInAnyOrder(empty, started);
        assertThat(storyIds("in_progress", null, mine)).containsExactly(partial);
        assertThat(storyIds("done", null, mine)).containsExactlyInAnyOrder(doneInProgress, doneBacklog);
        assertThat(storyIds("rolled_out", null, mine)).containsExactly(rolledOutDone);

        storyService.updatePriority(doneBacklog, Priority.high);
        assertThat(storyIds("done", "high", mine)).containsExactly(doneBacklog);
    }

    @Test
    void stories_stageFilterKeepsWorkingAndCombinesWithLane() throws Exception {
        EpicResponse epic = makeEpic("https://github.com/test/lane-stories-stage.git", "Lane Stage");
        UUID doneInProgress = story(epic.id(), "doneInProgress", WorkItemStatus.in_progress, "done")
                .id();
        UUID partial = story(epic.id(), "partial", WorkItemStatus.in_progress, "done", "backlog")
                .id();

        JsonNode byStage = objectMapper.readTree(mockMvc.perform(
                        get("/api/v1/stories").param("stage", "in_progress").param("size", "200"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(ids(byStage)).contains(doneInProgress, partial);

        JsonNode both = objectMapper.readTree(mockMvc.perform(get("/api/v1/stories")
                        .param("stage", "in_progress")
                        .param("lane", "in_progress")
                        .param("size", "200"))
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(ids(both)).contains(partial).doesNotContain(doneInProgress);
    }

    @Test
    void stories_unknownLane_returns400() throws Exception {
        mockMvc.perform(get("/api/v1/stories").param("lane", "sideways")).andExpect(status().isBadRequest());
    }

    // The board lists each column most recently changed first, so a card moved into a column stays in
    // view after the refetch. That holds only while a move advances updatedAt.

    private static final String LONG_AGO = "2020-01-01T00:00:00Z";

    private java.time.Instant updatedAt(String table, UUID id) {
        entityManager.flush();
        entityManager.clear();
        return jdbc.queryForObject(
                        "SELECT updated_at FROM " + table + " WHERE id = ?", java.time.OffsetDateTime.class, id)
                .toInstant();
    }

    private void backdate(String table, UUID id) {
        entityManager.flush();
        entityManager.clear();
        jdbc.update("UPDATE " + table + " SET updated_at = ?::timestamptz WHERE id = ?", LONG_AGO, id);
    }

    @Test
    void epicStageChange_advancesUpdatedAt() {
        UUID id = makeEpic("https://github.com/test/lane-updated-epic.git", "Lane Updated")
                .id();
        backdate("epic", id);

        epicService.updateStage(id, WorkItemStatus.rolled_out);

        assertThat(updatedAt("epic", id)).isAfter(java.time.Instant.parse(LONG_AGO));
    }

    @Test
    void storyStageChange_advancesUpdatedAt() {
        EpicResponse epic = makeEpic("https://github.com/test/lane-updated-story.git", "Lane Updated Story");
        UUID id = story(epic.id(), "s", WorkItemStatus.backlog).id();
        backdate("story", id);

        storyService.updateStage(id, WorkItemStatus.rolled_out);

        assertThat(updatedAt("story", id)).isAfter(java.time.Instant.parse(LONG_AGO));
    }

    @Test
    void taskStatusChange_advancesUpdatedAt() {
        EpicResponse epic = makeEpic("https://github.com/test/lane-updated-task.git", "Lane Updated Task");
        UUID storyId =
                story(epic.id(), "s", WorkItemStatus.backlog, "in_progress").id();
        UUID taskId = jdbc.queryForObject("SELECT id FROM task WHERE story_id = ?", UUID.class, storyId);
        GraphTemplate template = new GraphTemplate();
        template.setName("Lane updated template");
        template.setGraphId("lane-updated-" + UUID.randomUUID());
        template.setVersion(1);
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(graphTemplateRepo.save(template).getId());
        run.setTaskId(taskId);
        run.setStatus(WorkflowRunStatus.completed);
        run.setExternalRunId("lane-updated-run-" + UUID.randomUUID());
        workflowRunRepo.save(run);
        backdate("task", taskId);

        taskService.updateStatus(taskId, WorkItemStatus.backlog, null, null);

        assertThat(updatedAt("task", taskId)).isAfter(java.time.Instant.parse(LONG_AGO));
    }

    // --- helpers ---

    private EpicFixture epicFixture() {
        String slug = UUID.randomUUID().toString();
        GitRepo repo = repo("https://github.com/test/lane-" + slug + ".git");
        UUID empty = epic(repo, "Lane Empty").id();
        UUID emptyStoryOnly = epic(repo, "Lane Story Without Tasks").id();
        story(emptyStoryOnly, "no tasks", WorkItemStatus.backlog);
        UUID doneInProgress = doneEpic(repo, "Lane Done In Progress", WorkItemStatus.in_progress, 2);
        UUID doneBacklog = doneEpic(repo, "Lane Done Backlog", WorkItemStatus.backlog, 1);
        UUID doneWithEmptySibling = doneEpic(repo, "Lane Done Empty Sibling", WorkItemStatus.backlog, 1);
        story(doneWithEmptySibling, "no tasks", WorkItemStatus.backlog);
        UUID rolledOutDone = doneEpic(repo, "Lane Rolled Out", WorkItemStatus.rolled_out, 1);
        UUID partial = epic(repo, "Lane Partial").id();
        story(partial, "a", WorkItemStatus.backlog, "done");
        story(partial, "b", WorkItemStatus.backlog, "backlog");
        epicService.updateStage(partial, WorkItemStatus.in_progress);
        return new EpicFixture(
                empty, emptyStoryOnly, doneInProgress, doneBacklog, doneWithEmptySibling, rolledOutDone, partial);
    }

    private UUID doneEpic(GitRepo repo, String title, WorkItemStatus stage, int stories) {
        UUID id = epic(repo, title).id();
        for (int i = 0; i < stories; i++) {
            story(id, "s" + i, WorkItemStatus.backlog, "done");
        }
        epicService.updateStage(id, stage);
        return id;
    }

    private Set<UUID> fixtureIds(EpicFixture f) {
        return Set.of(
                f.empty,
                f.emptyStoryOnly,
                f.doneInProgress,
                f.doneBacklog,
                f.doneWithEmptySibling,
                f.rolledOutDone,
                f.partial);
    }

    private Set<UUID> epicIds(String lane, String priority, EpicFixture f) throws Exception {
        Set<UUID> fixture = fixtureIds(f);
        Set<UUID> found = new HashSet<>(ids(listEpics(lane, priority)));
        found.retainAll(fixture);
        return found;
    }

    private JsonNode listEpics(String lane, String priority) throws Exception {
        var req = get("/api/v1/epics").param("size", "200");
        if (lane != null) req = req.param("lane", lane);
        if (priority != null) req = req.param("priority", priority);
        return objectMapper.readTree(mockMvc.perform(req)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
    }

    private Set<UUID> storyIds(String lane, String priority, Set<UUID> mine) throws Exception {
        var req = get("/api/v1/stories").param("size", "200").param("lane", lane);
        if (priority != null) req = req.param("priority", priority);
        JsonNode body = objectMapper.readTree(mockMvc.perform(req)
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
        Set<UUID> found = new HashSet<>(ids(body));
        found.retainAll(mine);
        return found;
    }

    private List<UUID> ids(JsonNode page) {
        List<UUID> out = new java.util.ArrayList<>();
        page.get("content").forEach(n -> out.add(UUID.fromString(n.get("id").asText())));
        return out;
    }

    private GitRepo repo(String url) {
        GitRepo r = new GitRepo();
        r.setUrl(url);
        r.setName(RepoNameUtil.deriveOwnerRepoName(url));
        return gitRepoRepo.save(r);
    }

    private EpicResponse epic(GitRepo repo, String title) {
        return epicService.create(new EpicRequest(title, "desc", null, repo.getId()), null);
    }

    private EpicResponse makeEpic(String url, String title) {
        return epic(repo(url), title);
    }

    /** Creates a Story at {@code stage} with one Task per entry of {@code taskStatuses}. */
    private StoryResponse story(UUID epicId, String title, WorkItemStatus stage, String... taskStatuses) {
        StoryResponse story = storyService.create(epicId, new StoryRequest(title, "desc"));
        entityManager.flush();
        StorySpecFixtures.approve(jdbc, story.id());
        for (String status : taskStatuses) {
            UUID taskId =
                    taskService.create(story.id(), new TaskRequest("T", "D")).id();
            entityManager.flush();
            jdbc.update("UPDATE task SET status = ?::work_item_status WHERE id = ?", status, taskId);
        }
        if (stage != WorkItemStatus.backlog) {
            storyService.updateStage(story.id(), stage);
        }
        entityManager.flush();
        entityManager.clear();
        return story;
    }
}
