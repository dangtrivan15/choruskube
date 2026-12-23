package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.config.GraphIds;
import com.choruskube.core.config.e2e.E2eTestDataSeeder;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

/**
 * The input manifest keys a node's declared inputs as {@code <group>/<artifact>}, and the agent
 * entrypoint refuses any key whose two segments are not plain file names. This holds every seeded
 * template's node labels, group names and declared artifact names to {@link
 * UploadService#isPlainFileName}, so a seeded name outside that rule fails here rather than as a live
 * node refusing its inputs. Rolled back after each test: the shared database never keeps the e2e
 * fixtures.
 */
@Transactional
class SeededTemplateNamesArePlainTest extends SharedContextTest {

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
    void seedTheE2eTemplatesToo() {
        // The production seeders run at context boot; the e2e seeder runs only in the e2e stack.
        E2eTestDataSeeder seeder = new E2eTestDataSeeder(
                templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo, gitRepoRepo, repoGroupService);
        ReflectionTestUtils.setField(seeder, "agentImage", "claude-code:e2e");
        ReflectionTestUtils.setField(seeder, "mockScriptPath", "/usr/local/bin/mock-agent.sh");
        seeder.run(null);
    }

    @Test
    void everySeededLabel_groupName_andArtifactName_isPlain() throws Exception {
        Map<UUID, String> graphIdByTemplate = templateRepo.findAll().stream()
                .collect(Collectors.toMap(GraphTemplate::getId, GraphTemplate::getGraphId));
        Set<String> checkedGraphIds = new HashSet<>();
        List<String> notPlain = new ArrayList<>();
        int declaredArtifacts = 0;

        for (TemplateNode node : templateNodeRepo.findAll()) {
            String where = graphIdByTemplate.get(node.getGraphTemplateId()) + " node " + node.getLabel();
            checkedGraphIds.add(graphIdByTemplate.get(node.getGraphTemplateId()));
            check("label", node.getLabel(), where, notPlain);

            String declarations = node.getRequiredInputArtifacts();
            if (declarations == null || declarations.isBlank()) {
                continue;
            }
            JsonNode groups = objectMapper.readTree(declarations);
            for (JsonNode group : groups) {
                String groupName = group.has("newest_of")
                        ? group.path("alias").asText(null)
                        : group.path("template_node_label").asText(null);
                check("group", groupName, where, notPlain);
                for (JsonNode artifact : group.path("artifacts")) {
                    check("artifact", artifact.path("name").asText(null), where + " group " + groupName, notPlain);
                    declaredArtifacts++;
                }
            }
        }

        assertThat(notPlain).as("seeded names that are not plain file names").isEmpty();
        assertThat(declaredArtifacts).as("declared artifact names checked").isPositive();
        assertThat(checkedGraphIds)
                .as("the templates this guard reached")
                .contains(
                        GraphIds.FEATURE_DEVELOPMENT,
                        GraphIds.ROADMAP_PROVISIONER,
                        GraphIds.DELIVERY_CHECK,
                        GraphIds.STORY_RUN,
                        "e2e-human-gate",
                        "e2e-gate-attachment-input");
    }

    private static void check(String kind, String name, String where, List<String> notPlain) {
        if (!UploadService.isPlainFileName(name)) {
            notPlain.add(kind + " '" + name + "' at " + where);
        }
    }
}
