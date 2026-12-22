package com.choruskube.core.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.choruskube.core.SharedContextTest;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

/** Real seeded ids: {@code RunScopeInterceptor} rejects a run and execution that do not belong together. */
@Transactional
class StoryRunTaskRoutesTest extends SharedContextTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    private JdbcTemplate jdbc;

    private UUID runId;
    private UUID execId;
    private UUID taskId;

    @BeforeEach
    void seed() {
        UUID projectId = UUID.randomUUID();
        jdbc.update(
                "INSERT INTO public.software_project (id, name, type) VALUES (?, ?, 'git_repo')",
                projectId,
                "srtr-" + projectId);
        UUID epicId = jdbc.queryForObject(
                "INSERT INTO epic (title, description, software_project_id) VALUES ('e', 'd', ?) RETURNING id",
                UUID.class,
                projectId);
        UUID storyId = jdbc.queryForObject(
                "INSERT INTO story (epic_id, title, description) VALUES (?, 's', 'd') RETURNING id",
                UUID.class,
                epicId);
        UUID templateId = jdbc.queryForObject(
                "INSERT INTO graph_template (graph_id, version, name, input_schema, system)"
                        + " VALUES (?, 1, 'srtr', '[]'::jsonb, false) RETURNING id",
                UUID.class,
                "gt-" + UUID.randomUUID());
        UUID def = jdbc.queryForObject(
                "INSERT INTO node_definition (name, executor_type, image, prompt_template)"
                        + " VALUES (?, 'ai', 'img', 'p') RETURNING id",
                UUID.class,
                "nd-" + UUID.randomUUID());
        UUID node = jdbc.queryForObject(
                "INSERT INTO template_node (graph_template_id, node_definition_id, label, is_entrypoint)"
                        + " VALUES (?, ?, 'build', true) RETURNING id",
                UUID.class,
                templateId,
                def);
        runId = jdbc.queryForObject(
                "INSERT INTO workflow_run (graph_template_id, status, story_id) VALUES (?, 'running', ?) RETURNING id",
                UUID.class,
                templateId,
                storyId);
        execId = jdbc.queryForObject(
                "INSERT INTO node_execution (workflow_run_id, template_node_id, graph_version)"
                        + " VALUES (?, ?, 1) RETURNING id",
                UUID.class,
                runId,
                node);
        taskId = jdbc.queryForObject(
                "INSERT INTO task (story_id, title, description, software_project_id)"
                        + " VALUES (?, 'T', 'd', ?) RETURNING id",
                UUID.class,
                storyId,
                projectId);
        jdbc.update("INSERT INTO story_run_task (run_id, task_id) VALUES (?, ?)", runId, taskId);
    }

    private String base() {
        return "/internal/runs/" + runId + "/node-executions/" + execId + "/story-tasks";
    }

    @Test
    void internalGet_listsTheSetWithExactlyTheContractFields() throws Exception {
        mockMvc.perform(get(base()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1))
                .andExpect(jsonPath("$[0].taskId").value(taskId.toString()))
                .andExpect(jsonPath("$[0].state").value("planned"))
                .andExpect(jsonPath("$[0].keys()")
                        .value(org.hamcrest.Matchers.containsInAnyOrder(
                                "taskId", "title", "state", "branches", "note", "updatedAt")));
    }

    @Test
    void put_anIllegalMove_is409() throws Exception {
        mockMvc.perform(put(base() + "/" + taskId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"state\":\"built\"}"))
                .andExpect(status().isConflict());
    }

    @Test
    void put_anUnknownTask_is404() throws Exception {
        mockMvc.perform(put(base() + "/" + UUID.randomUUID())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"state\":\"started\"}"))
                .andExpect(status().isNotFound());
    }

    @Test
    void put_aLegalMove_returnsTheRow() throws Exception {
        mockMvc.perform(put(base() + "/" + taskId)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"state\":\"started\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.state").value("started"));
    }

    @Test
    void webGet_listsTheSet() throws Exception {
        mockMvc.perform(get("/api/v1/runs/" + runId + "/story-tasks"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$[0].title").value("T"));
    }
}
