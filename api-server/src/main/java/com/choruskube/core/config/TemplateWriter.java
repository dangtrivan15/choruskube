package com.choruskube.core.config;

import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.service.DecisionOptionsResolver;
import com.choruskube.core.service.GraphValidationService;
import com.choruskube.core.service.TemplateEdgeExpander;
import com.choruskube.core.service.TemplateEdgeExpander.ExpanderNode;
import com.choruskube.core.service.TemplateEdgeExpander.GeneratedEdge;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.annotation.Nullable;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

public final class TemplateWriter {

    private static final ObjectMapper JSON = new ObjectMapper();

    private static final String END_DEFINITION = "End";
    private static final String END_LABEL = "end";

    private final GraphTemplateRepository templateRepo;
    private final NodeDefinitionRepository nodeDefRepo;
    private final TemplateNodeRepository templateNodeRepo;
    private final TemplateEdgeRepository edgeRepo;

    /** What this writer wrote, per template, so {@link #finish()} can complete and check each one. */
    private final Map<UUID, Written> written = new LinkedHashMap<>();

    private final Map<UUID, NodeDefinition> definitions = new HashMap<>();

    private record Written(GraphTemplate template, List<TemplateNode> nodes, List<TemplateEdge> edges) {}

    public TemplateWriter(
            GraphTemplateRepository templateRepo,
            NodeDefinitionRepository nodeDefRepo,
            TemplateNodeRepository templateNodeRepo,
            TemplateEdgeRepository edgeRepo) {
        this.templateRepo = templateRepo;
        this.nodeDefRepo = nodeDefRepo;
        this.templateNodeRepo = templateNodeRepo;
        this.edgeRepo = edgeRepo;
    }

    public GraphTemplate template(GraphTemplate template) {
        return templateRepo.save(template);
    }

    public NodeDefinition nodeDef(
            String name, ExecutorType type, String prompt, int timeoutSeconds, String model, String outputSpec) {
        NodeDefinition nd = new NodeDefinition();
        nd.setName(name);
        nd.setExecutorType(type);
        nd.setPromptTemplate(prompt);
        nd.setTimeoutSeconds(timeoutSeconds);
        nd.setModel(model);
        nd.setSkills("[]");
        nd.setInputSpec("{}");
        nd.setOutputSpec(outputSpec == null ? "{}" : outputSpec);
        nd.setSecrets("[]");
        nd = nodeDefRepo.save(nd);
        definitions.put(nd.getId(), nd);
        return nd;
    }

    public TemplateNode node(
            GraphTemplate t,
            NodeDefinition nd,
            String label,
            boolean entrypoint,
            String configOverrides,
            String requiredInputArtifacts) {
        TemplateNode tn = new TemplateNode();
        tn.setGraphTemplateId(t.getId());
        tn.setNodeDefinitionId(nd.getId());
        tn.setLabel(label);
        tn.setEntrypoint(entrypoint);
        tn.setConfigOverrides(configOverrides);
        tn.setRequiredInputArtifacts(requiredInputArtifacts);
        tn = templateNodeRepo.save(tn);
        writtenFor(t).nodes().add(tn);
        return tn;
    }

    /** The template's one End node: a run that reaches it is finished. */
    public TemplateNode end(GraphTemplate t) {
        for (TemplateNode existing : writtenFor(t).nodes()) {
            if (END_LABEL.equals(existing.getLabel())) {
                return existing;
            }
        }
        NodeDefinition def = nodeDefRepo
                .findFirstByNameAndExecutorTypeOrderByIdAsc(END_DEFINITION, ExecutorType.human)
                .orElseGet(() -> nodeDef(
                        END_DEFINITION, ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds(), null, null));
        definitions.put(def.getId(), def);
        return node(t, def, END_LABEL, false, "{\"end\": true}", null);
    }

    public TemplateEdge edge(
            GraphTemplate t, TemplateNode from, TemplateNode to, @Nullable String condition, EdgeKind kind) {
        TemplateEdge te = new TemplateEdge();
        te.setKind(kind);
        te.setGraphTemplateId(t.getId());
        te.setSourceNodeId(from.getId());
        te.setTargetNodeId(to.getId());
        te.setCondition(condition);
        te = edgeRepo.save(te);
        writtenFor(t).edges().add(te);
        return te;
    }

    /**
     * Stores the edges each written template's Supervisor implies, then refuses a template that
     * fails validation; call once after every template is written.
     */
    public void finish() {
        List<Written> templates = new ArrayList<>(written.values());
        written.clear();
        for (Written w : templates) {
            List<ExpanderNode> expanderNodes = new ArrayList<>();
            for (TemplateNode n : w.nodes()) {
                NodeDefinition def = definitions.get(n.getNodeDefinitionId());
                expanderNodes.add(new ExpanderNode(
                        n.getId(),
                        n.getLabel(),
                        effectiveType(n, def),
                        DecisionOptionsResolver.isRoutingHub(n.getConfigOverrides(), JSON),
                        DecisionOptionsResolver.isEnd(n.getConfigOverrides(), JSON)));
            }
            for (GeneratedEdge g : TemplateEdgeExpander.expand(expanderNodes)) {
                TemplateEdge te = new TemplateEdge();
                te.setGraphTemplateId(w.template().getId());
                te.setSourceNodeId(g.sourceNodeId());
                te.setTargetNodeId(g.targetNodeId());
                te.setCondition(g.condition());
                te.setKind(g.kind());
                w.edges().add(edgeRepo.save(te));
            }
            ValidationResponse result =
                    new GraphValidationService(JSON, nodeDefRepo).validate(w.nodes(), w.edges(), definitions);
            if (!result.valid()) {
                throw new IllegalStateException(
                        "Seeded template " + w.template().getGraphId() + " v"
                                + w.template().getVersion() + " is invalid: " + result.errors());
            }
        }
    }

    private Written writtenFor(GraphTemplate t) {
        return written.computeIfAbsent(t.getId(), id -> new Written(t, new ArrayList<>(), new ArrayList<>()));
    }

    private static ExecutorType effectiveType(TemplateNode n, @Nullable NodeDefinition def) {
        if (def == null) {
            throw new IllegalStateException("Node '" + n.getLabel()
                    + "' uses a node definition this writer did not create; create it with nodeDef()");
        }
        try {
            JsonNode override = JSON.readTree(n.getConfigOverrides() == null ? "{}" : n.getConfigOverrides())
                    .path("executor_type");
            if (override.isTextual()) {
                return ExecutorType.valueOf(override.asText());
            }
        } catch (JsonProcessingException | IllegalArgumentException e) {
            // An unreadable override is reported by validation; fall back to the definition's type.
        }
        return def.getExecutorType();
    }

    /** Shallow: a nested object in {@code extraJson} replaces the base's whole one, not merged into it. */
    public static String mergeConfig(String baseJson, String extraJson) {
        if (extraJson == null) {
            return baseJson;
        }
        ObjectNode merged = asObject(baseJson);
        merged.setAll(asObject(extraJson));
        return merged.toString();
    }

    private static ObjectNode asObject(String json) {
        JsonNode node;
        try {
            node = JSON.readTree(json);
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("Not valid JSON: " + json, e);
        }
        if (!(node instanceof ObjectNode object)) {
            throw new IllegalArgumentException("Not a JSON object: " + json);
        }
        return object;
    }
}
