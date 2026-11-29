package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.e2e.E2eTestDataSeeder;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

/**
 * Every key the input manifest builds from template data must pass the entrypoint's own
 * {@code <label>/<file>} check. This test holds every seeded template's node label, group alias
 * and declared artifact name to the same {@link UploadService#isPlainFileName} the server's two
 * intakes already use, so a template that widens past the agent's alphabet fails here rather than
 * as a live agent node refusing its input.
 */
@Transactional
class SeededTemplateNamesArePlainTest extends SharedContextTest {

    private static final String MOCK = "/usr/local/bin/mock-agent.sh";

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository edgeRepo;

    @Autowired
    private GitRepoRepository gitRepoRepo;

    @Autowired
    private RepoGroupService repoGroupService;

    @Autowired
    private ObjectMapper objectMapper;

    @BeforeEach
    void seedE2eTemplatesToo() {
        // Production seeders have already run at context boot; this adds the e2e copies so the
        // guard covers every template the server ever ships, not just the production set.
        E2eTestDataSeeder seeder = new E2eTestDataSeeder(
                templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo, gitRepoRepo, repoGroupService);
        ReflectionTestUtils.setField(seeder, "agentImage", "claude-code:e2e");
        ReflectionTestUtils.setField(seeder, "mockScriptPath", MOCK);
        seeder.run(null);
    }

    @Test
    void everySeededTemplateNodesNamesArePlain() throws Exception {
        for (TemplateNode node : templateNodeRepo.findAll()) {
            assertThat(UploadService.isPlainFileName(node.getLabel()))
                    .as("node label %s (template %s)", node.getLabel(), node.getGraphTemplateId())
                    .isTrue();

            String declarations = node.getRequiredInputArtifacts();
            if (declarations == null || declarations.isBlank()) {
                continue;
            }
            JsonNode groups = objectMapper.readTree(declarations);
            if (!groups.isArray()) {
                continue;
            }
            for (JsonNode group : groups) {
                String groupName = group.has("newest_of")
                        ? group.path("alias").asText(null)
                        : group.path("template_node_label").asText(null);
                if (groupName != null) {
                    assertThat(UploadService.isPlainFileName(groupName))
                            .as("group name %s on node %s", groupName, node.getLabel())
                            .isTrue();
                }
                for (JsonNode artifact : group.path("artifacts")) {
                    String name = artifact.path("name").asText(null);
                    if (name != null) {
                        assertThat(UploadService.isPlainFileName(name))
                                .as("artifact name %s in group %s on node %s", name, groupName, node.getLabel())
                                .isTrue();
                    }
                }
            }
        }
    }
}
