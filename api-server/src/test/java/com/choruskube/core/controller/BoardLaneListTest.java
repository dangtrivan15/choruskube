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
import com.choruskube.core.model.enums.Priority;
import com.choruskube.core.model.enums.WorkItemStatus;
import com.choruskube.core.repository.GitRepoRepository;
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
    void epics_laneCombinesWithTitleAndPagesByLane() throws Exception {
        EpicFixture f = epicFixture();

        JsonNode page = objectMapper.readTree(mockMvc.perform(get("/api/v1/epics")
                        .param("lane", "done")
                        .param("title", "Lane Done")
                        .param("size", "2"))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
        assertThat(page.get("totalElements").asInt()).isEqualTo(3);
        assertThat(page.get("content")).hasSize(2);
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
