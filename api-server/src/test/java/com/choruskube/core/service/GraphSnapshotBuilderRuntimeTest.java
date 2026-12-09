package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.choruskube.core.runtime.RuntimeCapability;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class GraphSnapshotBuilderRuntimeTest extends SharedContextTest {

    @Autowired
    private GraphSnapshotBuilder snapshotBuilder;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private ObjectMapper objectMapper;

    @Test
    void snapshot_carriesRuntimeInputs() throws Exception {
        GitRepo repo = new GitRepo();
        repo.setName("rt-" + UUID.randomUUID());
        repo.setUrl("https://github.com/test/rt");
        repo.setTestCommand("./test.sh");
        repo.setAgentImage("registry/agent:v1");
        repo.setSecrets("[]");
        repo = gitRepoRepo.save(repo);

        GraphTemplate template = new GraphTemplate();
        template.setName("Runtime Inputs " + UUID.randomUUID());
        template.setGraphId("runtime-inputs-" + UUID.randomUUID());
        template.setVersion(1);
        template.setInputSchema("[{\"name\":\"software_project_id\",\"type\":\"software_project_id\"}]");
        template = templateRepo.save(template);

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setInputs(
                "{\"runtime\":\"mock\",\"model_vendor\":\"none\",\"software_project_id\":\"" + repo.getId() + "\"}");
        run = runRepo.save(run);

        JsonNode inputs =
                objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run)).get("inputs");

        assertThat(inputs.get("runtime").asText()).isEqualTo("mock");
        assertThat(inputs.get("model_vendor").asText()).isEqualTo("none");
        assertThat(inputs.get("agent_image").asText()).isEqualTo("registry/agent:v1");
    }

    @Test
    void projectFor_legacyGitRepoId_isThatRepoSoItsRuntimeApplies() {
        GitRepo repo = new GitRepo();
        repo.setName("legacy-" + UUID.randomUUID());
        repo.setUrl("https://github.com/test/legacy");
        repo.setSecrets("[]");
        repo.setRuntime("mock");
        repo = gitRepoRepo.save(repo);

        var project = snapshotBuilder.projectFor(
                UUID.randomUUID(), java.util.Map.of("git_repo_id", repo.getId().toString()));

        assertThat(project).isNotNull();
        assertThat(project.getRuntime()).isEqualTo("mock");
    }

    @Test
    void agentNodeRequirements_stringTrue_requiresRepoSessions() {
        UUID id = templateWith(ExecutorType.ai, "{\"repo_sessions\":\"true\"}");

        assertThat(snapshotBuilder.agentNodeRequirements(id))
                .singleElement()
                .extracting(GraphSnapshotBuilder.NodeRuntimeRequirement::required)
                .isEqualTo(Set.of(RuntimeCapability.REPO_SESSIONS));
    }

    @Test
    void agentNodeRequirements_booleanTrue_requiresRepoSessions() {
        UUID id = templateWith(ExecutorType.ai, "{\"repo_sessions\":true}");

        assertThat(snapshotBuilder.agentNodeRequirements(id))
                .singleElement()
                .extracting(GraphSnapshotBuilder.NodeRuntimeRequirement::required)
                .isEqualTo(Set.of(RuntimeCapability.REPO_SESSIONS));
    }

    @Test
    void agentNodeRequirements_stringFalse_requiresNothing() {
        UUID id = templateWith(ExecutorType.ai, "{\"repo_sessions\":\"false\"}");

        assertThat(snapshotBuilder.agentNodeRequirements(id))
                .singleElement()
                .extracting(GraphSnapshotBuilder.NodeRuntimeRequirement::required)
                .isEqualTo(Set.of());
    }

    @Test
    void agentNodeRequirements_scriptNode_isNotListed() {
        UUID id = templateWith(ExecutorType.script, "{\"repo_sessions\":\"true\"}");

        assertThat(snapshotBuilder.agentNodeRequirements(id)).isEmpty();
    }

    @Test
    void agentNodeRequirements_scriptOverrideOnAiDefinition_isNotListed() {
        UUID id = templateWith(ExecutorType.ai, "{\"executor_type\":\"script\",\"repo_sessions\":\"true\"}");

        assertThat(snapshotBuilder.agentNodeRequirements(id)).isEmpty();
    }

    @Test
    void agentNodeRequirements_listsEachAgentNodeByLabel() {
        UUID id = templateWith(ExecutorType.ai, "{}");

        List<GraphSnapshotBuilder.NodeRuntimeRequirement> reqs = snapshotBuilder.agentNodeRequirements(id);

        assertThat(reqs)
                .singleElement()
                .extracting(GraphSnapshotBuilder.NodeRuntimeRequirement::label)
                .asString()
                .startsWith("node-");
    }

    @Test
    void configOverridePromptTemplateReplacesTheNodePrompt() throws Exception {
        UUID id = templateWith(ExecutorType.ai, "{\"prompt_template\":\"mock-runtime: success\"}");
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(id);
        run.setInputs("{}");
        run = runRepo.save(run);

        JsonNode node = objectMapper
                .readTree(snapshotBuilder.buildSnapshotForRun(run))
                .get("nodes")
                .get(0);

        assertThat(node.get("prompt_template").asText()).isEqualTo("mock-runtime: success");
    }

    private UUID templateWith(ExecutorType type, String configOverrides) {
        GraphTemplate template = new GraphTemplate();
        template.setName("Runtime Req " + UUID.randomUUID());
        template.setGraphId("runtime-req-" + UUID.randomUUID());
        template.setVersion(1);
        UUID templateId = templateRepo.save(template).getId();

        NodeDefinition nodeDef = new NodeDefinition();
        nodeDef.setName("runtime-req-node-" + UUID.randomUUID());
        nodeDef.setExecutorType(type);
        nodeDef.setImage("test:latest");
        nodeDef.setPromptTemplate("test");
        nodeDef.setSkills("[]");
        nodeDef.setInputSpec("{}");
        nodeDef.setOutputSpec("{}");
        nodeDef.setSecrets("[]");
        nodeDef = nodeDefRepo.save(nodeDef);

        TemplateNode node = new TemplateNode();
        node.setGraphTemplateId(templateId);
        node.setNodeDefinitionId(nodeDef.getId());
        node.setLabel("node-" + UUID.randomUUID());
        node.setConfigOverrides(configOverrides);
        node.setEntrypoint(true);
        templateNodeRepo.save(node);
        return templateId;
    }
}
