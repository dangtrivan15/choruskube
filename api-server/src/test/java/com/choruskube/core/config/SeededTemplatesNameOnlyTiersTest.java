package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class SeededTemplatesNameOnlyTiersTest extends SharedContextTest {

    private static final Map<String, Integer> LATEST_VERSION = Map.of(
            GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION,
            GraphIds.STORY_DESIGN, BaseStoryDesignSeeder.VERSION,
            GraphIds.TASK_DELIVERY, BaseTaskDeliverySeeder.VERSION,
            GraphIds.ROADMAP_PROVISIONER, BaseRoadmapProvisionerSeeder.VERSION,
            GraphIds.DELIVERY_CHECK, BaseDeliveryCheckSeeder.VERSION,
            GraphIds.STORY_RUN, BaseStoryRunSeeder.VERSION);

    private static final Set<String> TIERS = Set.of(ModelTiers.DEEP, ModelTiers.FAST);
    private static final Pattern CLAUDE_MODEL = Pattern.compile("(?i)\\b(opus|sonnet|haiku)\\b");

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private ObjectMapper objectMapper;

    private record SeededNode(String name, String model, String config, String prompt) {

        @Override
        public String toString() {
            return name;
        }
    }

    private List<SeededNode> latestNodes() {
        List<SeededNode> nodes = new ArrayList<>();
        LATEST_VERSION.forEach((graphId, version) -> {
            var template =
                    templateRepo.findByGraphIdAndVersion(graphId, version).orElseThrow();
            for (TemplateNode node : templateNodeRepo.findByGraphTemplateId(template.getId())) {
                var def = nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow();
                nodes.add(new SeededNode(
                        graphId + "/" + node.getLabel(),
                        def.getModel(),
                        node.getConfigOverrides(),
                        def.getPromptTemplate()));
            }
        });
        return nodes;
    }

    @Test
    void everyNodeModelIsATierOrUnset() {
        assertThat(latestNodes()).allSatisfy(n -> {
            if (n.model() != null) {
                assertThat(n.model()).as(n.name()).isIn(TIERS);
            }
        });
    }

    @Test
    void everyPerIterationModelIsATier() throws Exception {
        int seen = 0;
        for (SeededNode n : latestNodes()) {
            if (n.config() == null) {
                continue;
            }
            JsonNode config = objectMapper.readTree(n.config());
            for (String key : List.of("model_first_iteration", "model_subsequent_iteration")) {
                if (config.has(key)) {
                    seen++;
                    assertThat(config.get(key).asText())
                            .as("%s %s", n.name(), key)
                            .isIn(TIERS);
                }
            }
        }
        assertThat(seen).as("per-iteration models checked").isPositive();
    }

    @Test
    void noSeededPromptNamesAClaudeModel() {
        assertThat(latestNodes()).allSatisfy(n -> {
            if (n.prompt() != null) {
                assertThat(CLAUDE_MODEL.matcher(n.prompt()).find())
                        .as("%s names a Claude model", n.name())
                        .isFalse();
            }
        });
    }
}
