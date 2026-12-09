package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.dto.RepoGroupRequest;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.RepoGroup;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

@Transactional
class GraphSnapshotBuilderSoftwareProjectTest extends SharedContextTest {

    @Autowired
    private GraphSnapshotBuilder snapshotBuilder;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private WorkflowRunRepository runRepo;

    @Autowired
    private RepoGroupService repoGroupService;

    @Autowired
    private ObjectMapper objectMapper;

    @Test
    void snapshot_for_git_repo_software_project_yields_one_repo_and_its_image() throws Exception {
        GitRepo repo = createGitRepoWithName("r", "https://github.com/test/r", "registry/agent:v1", true);

        GraphTemplate template = createTemplateWithSoftwareProjectSchema();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setInputs("{\"software_project_id\":\"" + repo.getId() + "\",\"feature_request\":\"test\"}");
        run = runRepo.save(run);

        String snapshot = snapshotBuilder.buildSnapshotForRun(run);
        JsonNode snapshotJson = objectMapper.readTree(snapshot);

        assertThat(snapshotJson.has("repos")).isTrue();
        JsonNode repos = snapshotJson.get("repos");
        assertThat(repos.isArray()).isTrue();
        assertThat(repos.size()).isEqualTo(1);
        assertThat(repos.get(0).get("name").asText()).isEqualTo("r");

        assertThat(snapshotJson.get("inputs").get("agent_image").asText()).isEqualTo("registry/agent:v1");
        assertThat(snapshotJson.get("enable_docker").asBoolean()).isTrue();
    }

    @Test
    void snapshot_for_repo_group_software_project_uses_groups_image_and_own_enable_docker() throws Exception {
        // Both members have Docker off; the group's own enable_docker=true is what must reach the
        // snapshot, proving the value is self-composed and no longer inferred (OR-aggregated) from members.
        GitRepo r1 = createGitRepoWithName("r1", "https://github.com/test/r1", null, false);
        GitRepo r2 = createGitRepoWithName("r2", "https://github.com/test/r2", null, false);

        RepoGroup group = repoGroupService.create(new RepoGroupRequest(
                "g", "registry/group-agent:v1", null, List.of(r1.getId(), r2.getId()), true, null, null, null, null));

        GraphTemplate template = createTemplateWithSoftwareProjectSchema();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setInputs("{\"software_project_id\":\"" + group.getId() + "\",\"feature_request\":\"test\"}");
        run = runRepo.save(run);

        String snapshot = snapshotBuilder.buildSnapshotForRun(run);
        JsonNode snapshotJson = objectMapper.readTree(snapshot);

        assertThat(snapshotJson.has("repos")).isTrue();
        JsonNode repos = snapshotJson.get("repos");
        assertThat(repos.isArray()).isTrue();
        assertThat(repos.size()).isEqualTo(2);
        assertThat(repos.get(0).get("name").asText()).isEqualTo("r1");
        assertThat(repos.get(1).get("name").asText()).isEqualTo("r2");

        assertThat(snapshotJson.get("inputs").get("agent_image").asText()).isEqualTo("registry/group-agent:v1");
        assertThat(snapshotJson.get("enable_docker").asBoolean()).isTrue();
    }

    @Test
    void snapshot_for_repo_group_includes_dind_image_when_set() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        GitRepo r1 = createGitRepoWithName("rd1-" + suffix, "https://github.com/test/rd1-" + suffix, null, true);
        GitRepo r2 = createGitRepoWithName("rd2-" + suffix, "https://github.com/test/rd2-" + suffix, null, false);

        RepoGroup group = repoGroupService.create(new RepoGroupRequest(
                "gd-" + suffix,
                "registry/group-agent:v1",
                null,
                List.of(r1.getId(), r2.getId()),
                null,
                "registry.example/grp-dind:latest",
                null,
                null,
                null));

        GraphTemplate template = createTemplateWithSoftwareProjectSchema();

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(template.getId());
        run.setInputs("{\"software_project_id\":\"" + group.getId() + "\",\"feature_request\":\"test\"}");
        run = runRepo.save(run);

        String snapshot = snapshotBuilder.buildSnapshotForRun(run);
        JsonNode snapshotJson = objectMapper.readTree(snapshot);

        assertThat(snapshotJson.get("dind_image").asText()).isEqualTo("registry.example/grp-dind:latest");
    }

    @Test
    void snapshot_for_repo_group_includes_memory_requests_when_set() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        GitRepo r1 = createGitRepoWithName("rm1-" + suffix, "https://github.com/test/rm1-" + suffix, null, true);

        RepoGroup group = repoGroupService.create(
                new RepoGroupRequest("gm-" + suffix, null, null, List.of(r1.getId()), true, null, "4Gi", "3Gi", null));

        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(createTemplateWithSoftwareProjectSchema().getId());
        run.setInputs("{\"software_project_id\":\"" + group.getId() + "\",\"feature_request\":\"test\"}");
        run = runRepo.save(run);

        JsonNode snapshotJson = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run));

        assertThat(snapshotJson.get("agent_memory_request").asText()).isEqualTo("4Gi");
        assertThat(snapshotJson.get("dind_memory_request").asText()).isEqualTo("3Gi");
    }

    @Test
    void repoGroupSnapshot_carriesDependsOnByName() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        GitRepo x = createGitRepoWithName("dx-" + suffix, "https://github.com/test/dx-" + suffix, null, false);
        GitRepo y = createGitRepoWithName("dy-" + suffix, "https://github.com/test/dy-" + suffix, null, false);
        RepoGroup group = repoGroupService.create(new RepoGroupRequest(
                "gdep-" + suffix, null, null, List.of(x.getId(), y.getId()), null, null, null, null, null));
        repoGroupService.replaceTestScope(group.getId(), true, Map.of(x.getId(), Set.of(y.getId())));

        JsonNode repos = objectMapper
                .readTree(snapshotBuilder.buildSnapshotForRun(runFor(group.getId())))
                .get("repos");

        assertThat(repos.get(0).get("name").asText()).isEqualTo("dx-" + suffix);
        assertThat(repos.get(0).get("depends_on")).hasSize(1);
        assertThat(repos.get(0).get("depends_on").get(0).asText()).isEqualTo("dy-" + suffix);
        assertThat(repos.get(1).has("depends_on")).isFalse();
    }

    @Test
    void repoGroupSnapshot_carriesSwitch() throws Exception {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        GitRepo x = createGitRepoWithName("sx-" + suffix, "https://github.com/test/sx-" + suffix, null, false);
        RepoGroup group = repoGroupService.create(
                new RepoGroupRequest("gsw-" + suffix, null, null, List.of(x.getId()), null, null, null, null, null));

        JsonNode off = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(runFor(group.getId())));
        assertThat(off.get("test_affected_only").asBoolean()).isFalse();

        repoGroupService.replaceTestScope(group.getId(), true, Map.of());
        JsonNode on = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(runFor(group.getId())));
        assertThat(on.get("test_affected_only").asBoolean()).isTrue();
    }

    @Test
    void singleRepoSnapshot_hasNoSwitch() throws Exception {
        GitRepo repo = createGitRepoWithName("solo", "https://github.com/test/solo", null, false);

        JsonNode snapshotJson = objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(runFor(repo.getId())));

        assertThat(snapshotJson.has("test_affected_only")).isFalse();
        assertThat(snapshotJson.get("repos").get(0).has("depends_on")).isFalse();
    }

    private WorkflowRun runFor(UUID projectId) {
        WorkflowRun run = new WorkflowRun();
        run.setGraphTemplateId(createTemplateWithSoftwareProjectSchema().getId());
        run.setInputs("{\"software_project_id\":\"" + projectId + "\",\"feature_request\":\"test\"}");
        return runRepo.save(run);
    }

    private GraphTemplate createTemplateWithSoftwareProjectSchema() {
        String uniqueSuffix = UUID.randomUUID().toString().substring(0, 8);
        GraphTemplate template = new GraphTemplate();
        template.setName("Software Project Test " + uniqueSuffix);
        template.setGraphId("software-project-test-" + uniqueSuffix);
        template.setVersion(1);
        template.setInputSchema(
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true},{\"name\":\"feature_request\",\"label\":\"Feature\",\"type\":\"textarea\",\"required\":true}]");
        return templateRepo.save(template);
    }

    private GitRepo createGitRepoWithName(String name, String url, String agentImage, boolean enableDocker) {
        GitRepo gitRepo = new GitRepo();
        gitRepo.setName(name);
        gitRepo.setUrl(url);
        gitRepo.setTestCommand("./test.sh");
        gitRepo.setAgentImage(agentImage);
        gitRepo.setSecrets("[]");
        gitRepo.setEnableDocker(enableDocker);
        return gitRepoRepo.save(gitRepo);
    }
}
