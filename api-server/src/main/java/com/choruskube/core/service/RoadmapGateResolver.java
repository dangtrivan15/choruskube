package com.choruskube.core.service;

import com.choruskube.core.exception.NotFoundException;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.WorkflowRun;
import com.choruskube.core.model.enums.RoadmapMaterializeMode;
import com.choruskube.core.repository.NodeExecutionRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.repository.WorkflowRunRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;

/**
 * Discovers whether a run's workflow declares a roadmap gate — a node whose {@code
 * config_overrides} carries a known {@link RoadmapMaterializeMode} — and, if so, which node and
 * mode. The write refusal asks of the whole run; the validate route asks of the nearest gate
 * forward of the node that installs the proposal.
 */
@Service
public class RoadmapGateResolver {

    /** A roadmap gate: the template node that declares {@code materialize}, its label, and its mode. */
    public record RoadmapGate(UUID templateNodeId, String label, RoadmapMaterializeMode mode) {}

    private final WorkflowRunRepository runRepo;
    private final TemplateNodeRepository templateNodeRepo;
    private final NodeExecutionRepository execRepo;
    private final GraphSnapshotBuilder snapshotBuilder;
    private final ObjectMapper objectMapper;

    public RoadmapGateResolver(
            WorkflowRunRepository runRepo,
            TemplateNodeRepository templateNodeRepo,
            NodeExecutionRepository execRepo,
            GraphSnapshotBuilder snapshotBuilder,
            ObjectMapper objectMapper) {
        this.runRepo = runRepo;
        this.templateNodeRepo = templateNodeRepo;
        this.execRepo = execRepo;
        this.snapshotBuilder = snapshotBuilder;
        this.objectMapper = objectMapper;
    }

    /** The gate nearest forward of the node execution's template node, within the run's snapshot. */
    public Optional<RoadmapGate> forExecution(UUID runId, UUID nodeExecId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        UUID installingNodeId = execRepo.findById(nodeExecId)
                .orElseThrow(() -> new NotFoundException("Node execution not found: " + nodeExecId))
                .getTemplateNodeId();
        try {
            return forNode(objectMapper.readTree(snapshotBuilder.buildSnapshotForRun(run)), installingNodeId);
        } catch (com.fasterxml.jackson.core.JsonProcessingException e) {
            throw new IllegalStateException("Run snapshot is not valid JSON", e);
        }
    }

    /**
     * Breadth-first over the snapshot's {@code forward} edges from the installing node, which is
     * looked at first; the first gate by distance wins and ties go to snapshot node order.
     */
    public Optional<RoadmapGate> forNode(JsonNode snapshot, UUID installingNodeId) {
        Map<String, JsonNode> nodesById = new HashMap<>();
        List<String> order = new ArrayList<>();
        for (JsonNode node : snapshot.path("nodes")) {
            String id = node.path("template_node_id").asText();
            nodesById.put(id, node);
            order.add(id);
        }
        Map<String, List<String>> forward = new HashMap<>();
        for (JsonNode edge : snapshot.path("edges")) {
            if ("forward".equals(edge.path("kind").asText())) {
                forward.computeIfAbsent(edge.path("source_node_id").asText(), k -> new ArrayList<>())
                        .add(edge.path("target_node_id").asText());
            }
        }
        Set<String> seen = new HashSet<>();
        List<String> level = List.of(installingNodeId.toString());
        seen.add(installingNodeId.toString());
        while (!level.isEmpty()) {
            for (String id : level) {
                JsonNode node = nodesById.get(id);
                Optional<RoadmapMaterializeMode> mode = node == null
                        ? Optional.empty()
                        : RoadmapMaterializeMode.fromConfigOverrides(node.get("config_overrides"));
                if (mode.isPresent()) {
                    return Optional.of(new RoadmapGate(
                            UUID.fromString(id), node.path("label").asText(), mode.get()));
                }
            }
            Set<String> next = new HashSet<>();
            for (String id : level) {
                for (String target : forward.getOrDefault(id, List.of())) {
                    if (seen.add(target)) {
                        next.add(target);
                    }
                }
            }
            level = order.stream().filter(next::contains).toList();
        }
        return Optional.empty();
    }

    public Optional<RoadmapGate> forRun(UUID runId) {
        WorkflowRun run =
                runRepo.findById(runId).orElseThrow(() -> new NotFoundException("Workflow run not found: " + runId));
        for (TemplateNode node : templateNodeRepo.findByGraphTemplateId(run.getGraphTemplateId())) {
            Optional<RoadmapMaterializeMode> mode = parseMode(node);
            if (mode.isPresent()) {
                return Optional.of(new RoadmapGate(node.getId(), node.getLabel(), mode.get()));
            }
        }
        return Optional.empty();
    }

    private Optional<RoadmapMaterializeMode> parseMode(TemplateNode node) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr == null || overridesStr.isBlank()) {
            return Optional.empty();
        }
        try {
            JsonNode overrides = objectMapper.readTree(overridesStr);
            return RoadmapMaterializeMode.fromConfigOverrides(overrides);
        } catch (Exception e) {
            return Optional.empty();
        }
    }
}
