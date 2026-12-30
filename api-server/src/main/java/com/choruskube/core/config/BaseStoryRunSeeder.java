package com.choruskube.core.config;

import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

@Component
@Order(2)
public class BaseStoryRunSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(BaseStoryRunSeeder.class);

    static final String GRAPH_ID = GraphIds.STORY_RUN;

    // A stored version is never re-seeded: a change to StoryRunGraph, StoryRunPrompts or the
    // schema below reaches a database only with a bump here, so without one, existing databases
    // silently keep the old template while fresh ones get the new.
    // v2: the plan opens with the spec's first screen (a before/after diagram with numbered fixes),
    // Context and Approach draw the mechanism, and each story PR body opens with the plan's diagram.
    // v3: Plan may hand Approve Plan and Build its repos' architecture maps as maps.json.
    // v4: Plan writes the maps with the archcanvas CLI and plan-maps, and Build applies their change.
    static final int VERSION = 4;

    static final String TEMPLATE_NAME = "Story Run";

    public static final String INPUT_SCHEMA = """
            [
              {"name":"software_project_id","label":"Software Project","type":"software_project_id","required":true},
              {"name":"story_request","label":"Story Request","type":"textarea","required":true},
              {"name":"story_id","label":"Story ID","type":"textarea","required":true},
              {"name":"epic_id","label":"Epic ID","type":"textarea","required":true}
            ]
            """;

    private final GraphTemplateRepository templateRepo;
    private final TemplateWriter writer;
    private final ObjectMapper objectMapper;

    public BaseStoryRunSeeder(
            GraphTemplateRepository templateRepo,
            NodeDefinitionRepository nodeDefRepo,
            TemplateNodeRepository templateNodeRepo,
            TemplateEdgeRepository edgeRepo,
            ObjectMapper objectMapper) {
        this.templateRepo = templateRepo;
        this.writer = new TemplateWriter(templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo);
        this.objectMapper = objectMapper;
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) throws Exception {
        var existing = templateRepo.findByGraphIdAndVersion(GRAPH_ID, VERSION);
        if (existing.isPresent()) {
            var stored = objectMapper.readValue(existing.get().getInputSchema(), new TypeReference<Object>() {});
            var expected = objectMapper.readValue(INPUT_SCHEMA, new TypeReference<Object>() {});
            if (!stored.equals(expected)) {
                throw new IllegalStateException("BaseStoryRunSeeder: inputSchema has diverged for graphId='"
                        + GRAPH_ID + "' version=" + VERSION
                        + ". Update the version or reconcile the schema.");
            }
            log.info("BaseStoryRunSeeder: template graphId='{}' v{} already exists — skipping seed", GRAPH_ID, VERSION);
            return;
        }

        log.info("BaseStoryRunSeeder: seeding template graphId='{}' v{}", GRAPH_ID, VERSION);
        GraphTemplate template = new GraphTemplate();
        template.setGraphId(GRAPH_ID);
        template.setVersion(VERSION);
        template.setName(TEMPLATE_NAME);
        template.setDescription("Delivers a whole Story in one run: plans its Tasks, has a human approve the plan"
                + " and the Tasks it creates and drops, builds every Task into one story branch per repo, then"
                + " reviews and tests the whole change before a human merges it.");
        template.setInputSchema(INPUT_SCHEMA);
        template.setPromptInputKey("story_request");
        template.setSystem(true);
        template = writer.template(template);

        StoryRunGraph.seed(writer, template, Map.of());
        writer.finish();
    }
}
