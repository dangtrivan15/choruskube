package com.choruskube.core.service;

import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.model.DriftRecheckConfig;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.PullRequestVerificationConfig;
import com.choruskube.core.model.StoryVersionRecheckConfig;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.model.enums.PullRequestMergeMethod;
import com.choruskube.core.model.enums.RoadmapMaterializeMode;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import org.springframework.stereotype.Service;

@Service
public class GraphValidationService {

    /** Also the orchestrator's refusal text for a snapshot with undeclared edges; keep the two identical. */
    public static final String UNDECLARED_KIND =
            "template version has edges without a declared kind; re-seed or re-save the template";

    private final ObjectMapper objectMapper;
    private final NodeDefinitionRepository nodeDefRepo;

    public GraphValidationService(ObjectMapper objectMapper, NodeDefinitionRepository nodeDefRepo) {
        this.objectMapper = objectMapper;
        this.nodeDefRepo = nodeDefRepo;
    }

    public ValidationResponse validate(List<TemplateNode> nodes, List<TemplateEdge> edges) {
        return validate(nodes, edges, definitionsOf(nodes));
    }

    public ValidationResponse validate(
            List<TemplateNode> nodes, List<TemplateEdge> edges, Map<UUID, NodeDefinition> definitions) {
        List<String> errors = new ArrayList<>();

        if (nodes.isEmpty()) {
            errors.add("Graph has no nodes");
            return new ValidationResponse(false, errors);
        }

        // A template from before edge kinds also breaks every rule that replaced its old shape; only
        // re-seeding or re-saving it helps, so that is all the refusal says.
        if (edges.stream().anyMatch(e -> e.getKind() == null)) {
            return new ValidationResponse(false, List.of(UNDECLARED_KIND));
        }

        Map<UUID, String> nodeLabels = new HashMap<>();
        Map<UUID, TemplateNode> nodesById = new HashMap<>();

        for (TemplateNode node : nodes) {
            nodeLabels.put(node.getId(), node.getLabel());
            nodesById.put(node.getId(), node);
        }

        // The orchestrator matches `route:<label>` decisions case-insensitively.
        Map<String, String> labelsByLowerCase = new LinkedHashMap<>();
        for (TemplateNode node : nodes) {
            if (node.getLabel() == null) continue;
            String previous = labelsByLowerCase.putIfAbsent(node.getLabel().toLowerCase(Locale.ROOT), node.getLabel());
            if (previous != null) {
                errors.add("Labels '" + previous + "' and '" + node.getLabel()
                        + "' differ only by case; route decisions match labels case-insensitively");
            }
        }

        // The Supervisor is reached by `escalate` edges and leaves by `re_route` edges, so it is
        // exempt from the walks over the work edges below.
        Set<UUID> routingHubs = new HashSet<>();
        Set<UUID> ends = new HashSet<>();
        for (TemplateNode node : nodes) {
            if (DecisionOptionsResolver.isRoutingHub(node.getConfigOverrides(), objectMapper)) {
                routingHubs.add(node.getId());
            }
            if (DecisionOptionsResolver.isEnd(node.getConfigOverrides(), objectMapper)) {
                ends.add(node.getId());
            }
        }
        if (routingHubs.size() > 1) {
            String names = routingHubs.stream()
                    .map(nodeLabels::get)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            errors.add("Multiple routing_hub nodes defined (" + names + "); at most one is allowed");
        }
        if (ends.size() > 1) {
            String names = ends.stream()
                    .map(nodeLabels::get)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            errors.add("Multiple End nodes defined (" + names + "); at most one is allowed");
        }

        // A roadmap gate is a node whose config declares `materialize`. RunService materializes
        // whatever artifact this template names, so an unknown mode or a missing artifact
        // declaration would silently never resolve a document.
        List<TemplateNode> roadmapGates = new ArrayList<>();
        for (TemplateNode node : nodes) {
            Optional<String> materializeValue = readMaterializeValue(node);
            if (materializeValue.isEmpty()) {
                continue;
            }
            if (RoadmapMaterializeMode.fromConfigValue(materializeValue.get()).isEmpty()) {
                errors.add("Node '" + node.getLabel() + "' has unknown materialize mode '" + materializeValue.get()
                        + "' (expected roadmap_candidates or roadmap_extension)");
                continue;
            }
            roadmapGates.add(node);
        }
        for (TemplateNode node : roadmapGates) {
            if (!declaresRoadmapCandidatesArtifact(node)) {
                errors.add("Node '" + node.getLabel()
                        + "' declares materialize but no roadmap_candidates.json input artifact");
            }
        }

        List<TemplateNode> entrypoints =
                nodes.stream().filter(TemplateNode::isEntrypoint).toList();
        if (entrypoints.isEmpty()) {
            errors.add("No entrypoint node defined (exactly one node must have entrypoint=true)");
        } else if (entrypoints.size() > 1) {
            String names = entrypoints.stream()
                    .map(TemplateNode::getLabel)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            errors.add("Multiple entrypoint nodes defined (" + names + "); exactly one is allowed");
        }

        validateEdgeKinds(nodes, edges, definitions, nodeLabels, nodesById, routingHubs, ends, errors);
        validateWorkGraph(nodes, edges, entrypoints, nodeLabels, routingHubs, ends, errors);

        for (TemplateNode node : nodes) {
            if (hasTerminalDecisions(node)) {
                errors.add("Node '" + node.getLabel()
                        + "' declares terminal_decisions; route the decision to End with an end edge");
            }
        }

        // A merge-configured gate (config_overrides.merge_pull_requests) only fires its merge on
        // the `approved` decision — see PullRequestMergeMethod — so a node that declares the key
        // but can never produce that decision would silently never merge anything.
        for (TemplateNode node : nodes) {
            Optional<String> mergeValue = readConfigStringValue(node, PullRequestMergeMethod.CONFIG_KEY);
            if (mergeValue.isEmpty()) {
                continue;
            }
            if (PullRequestMergeMethod.fromConfigValue(mergeValue.get()).isEmpty()) {
                errors.add("Node '" + node.getLabel() + "' has unknown merge_pull_requests method '" + mergeValue.get()
                        + "' (expected merge, squash or rebase)");
            } else if (!declaresApprovedDecision(node, edges)) {
                errors.add("Node '" + node.getLabel() + "' declares merge_pull_requests but has no 'approved' "
                        + "decision");
            }
        }

        for (TemplateNode node : nodes) {
            validatePullRequestVerification(node, edges, errors);
        }

        // A stale approval is held by firing `route`; a route the gate cannot fire would leave the
        // approval neither applied nor held.
        for (TemplateNode node : nodes) {
            JsonNode recheck = readConfigNode(node, DriftRecheckConfig.CONFIG_KEY);
            if (recheck == null) {
                continue;
            }
            String route = recheck.path("route").asText("");
            String stamp = recheck.path("stamp").asText("");
            if (route.isBlank()) {
                errors.add("Node '" + node.getLabel() + "' declares drift_recheck without a route");
            } else if (!hasOutgoingCondition(node, edges, route)) {
                errors.add("Node '" + node.getLabel() + "' declares drift_recheck route '" + route
                        + "' but has no outgoing '" + route + "' edge");
            }
            if (DriftRecheckConfig.StampMode.fromValue(stamp).isEmpty()) {
                errors.add("Node '" + node.getLabel() + "' has unknown drift_recheck stamp '" + stamp
                        + "' (expected always or if_unchanged)");
            }
            if (!declaresApprovedDecision(node, edges)) {
                errors.add("Node '" + node.getLabel() + "' declares drift_recheck but has no 'approved' decision");
            }
        }

        // A Story spec that moved turns the approval into `route`; a route the gate cannot fire
        // would leave the approval neither applied nor rerouted.
        for (TemplateNode node : nodes) {
            JsonNode recheck = readConfigNode(node, StoryVersionRecheckConfig.CONFIG_KEY);
            if (recheck == null) {
                continue;
            }
            String route = recheck.path("route").asText("");
            if (route.isBlank()) {
                errors.add("Node '" + node.getLabel() + "' declares story_version_recheck without a route");
            } else if ("approved".equalsIgnoreCase(route)) {
                errors.add("Node '" + node.getLabel() + "' declares story_version_recheck route '" + route
                        + "', the decision it re-checks");
            } else if (!hasOutgoingCondition(node, edges, route)) {
                errors.add("Node '" + node.getLabel() + "' declares story_version_recheck route '" + route
                        + "' but has no outgoing '" + route + "' edge");
            }
            if (!declaresApprovedDecision(node, edges)) {
                errors.add(
                        "Node '" + node.getLabel() + "' declares story_version_recheck but has no 'approved' decision");
            }
        }

        for (TemplateNode node : nodes) {
            validateConfigOverrides(node, definitions.get(node.getNodeDefinitionId()), errors);
        }

        return new ValidationResponse(errors.isEmpty(), errors);
    }

    private static boolean isWorkEdge(TemplateEdge e) {
        return e.getKind() == EdgeKind.forward || e.getKind() == EdgeKind.send_back || e.getKind() == EdgeKind.end;
    }

    /** What each kind may connect, and which decisions only one kind may carry. */
    private void validateEdgeKinds(
            List<TemplateNode> nodes,
            List<TemplateEdge> edges,
            Map<UUID, NodeDefinition> definitions,
            Map<UUID, String> labels,
            Map<UUID, TemplateNode> nodesById,
            Set<UUID> hubs,
            Set<UUID> ends,
            List<String> errors) {
        for (TemplateNode node : nodes) {
            if (ends.contains(node.getId()) && node.isEntrypoint()) {
                errors.add("End node '" + node.getLabel() + "' must not be the entrypoint");
            }
        }
        for (TemplateEdge e : edges) {
            UUID src = e.getSourceNodeId();
            UUID tgt = e.getTargetNodeId();
            String from = labels.get(src);
            String to = labels.get(tgt);
            EdgeKind kind = e.getKind();
            String condition = e.getCondition();

            if (ends.contains(src)) {
                errors.add("End node '" + from + "' must have no outgoing edges");
            }
            if (ends.contains(tgt) && kind != EdgeKind.end) {
                errors.add("Edge from '" + from + "' into End must be an end edge, not " + kind);
            }
            if (kind == EdgeKind.end && !ends.contains(tgt)) {
                errors.add("End edge from '" + from + "' must lead to End, not '" + to + "'");
            }
            if (hubs.contains(tgt) && kind != EdgeKind.escalate) {
                errors.add("Only escalate edges may enter the Supervisor '" + to + "' (edge from '" + from + "')");
            }
            if (hubs.contains(src) && kind != EdgeKind.re_route) {
                errors.add("The Supervisor '" + from + "' may only have re_route edges out");
            }
            if (kind == EdgeKind.escalate) {
                String type = effectiveExecutorType(nodesById.get(src), definitions);
                if (!ExecutorType.launchesAgent(type) || !hubs.contains(tgt)) {
                    errors.add("Escalate edge from '" + from + "' to '" + to
                            + "' must run from an agent node to the Supervisor");
                }
            }
            if (kind == EdgeKind.re_route) {
                if (!hubs.contains(src)) {
                    errors.add("Re_route edge from '" + from + "' must run from the Supervisor");
                }
                if (hubs.contains(tgt) || ends.contains(tgt)) {
                    errors.add("Re_route edge from '" + from + "' must not lead to '" + to + "'");
                } else if (condition == null
                        || !condition.equalsIgnoreCase(DecisionOptionsResolver.ROUTE_PREFIX + to)) {
                    errors.add("Re_route edge from '" + from + "' to '" + to + "' must carry the decision 'route:" + to
                            + "'");
                }
            }
            if (condition != null) {
                if ("blocked".equalsIgnoreCase(condition) && kind != EdgeKind.end) {
                    errors.add("Decision 'blocked' is reserved for an end edge (node '" + from + "')");
                }
                if (DecisionOptionsResolver.ESCALATE_DECISION.equalsIgnoreCase(condition)
                        && kind != EdgeKind.escalate) {
                    errors.add("Decision 'escalate' is reserved for an escalate edge (node '" + from + "')");
                }
                if (DecisionOptionsResolver.routeTargetLabel(condition) != null && kind != EdgeKind.re_route) {
                    errors.add("Decision '" + condition + "' is reserved for a re_route edge (node '" + from + "')");
                }
            }
        }

        Map<UUID, List<TemplateEdge>> bySource = new LinkedHashMap<>();
        for (TemplateEdge e : edges) {
            bySource.computeIfAbsent(e.getSourceNodeId(), k -> new ArrayList<>())
                    .add(e);
        }
        for (Map.Entry<UUID, List<TemplateEdge>> entry : bySource.entrySet()) {
            String label = labels.get(entry.getKey());
            Set<String> seen = new HashSet<>();
            Set<String> reported = new HashSet<>();
            boolean conditional = false;
            boolean unconditional = false;
            for (TemplateEdge e : entry.getValue()) {
                if (e.getKind() == EdgeKind.escalate || e.getKind() == EdgeKind.re_route) {
                    continue;
                }
                if (e.getCondition() == null) {
                    unconditional = true;
                    continue;
                }
                conditional = true;
                String key = e.getCondition().toLowerCase(Locale.ROOT);
                if (!seen.add(key) && reported.add(key)) {
                    errors.add("Node '" + label + "' fires more than one edge on decision '" + e.getCondition() + "'");
                }
            }
            if (conditional && unconditional) {
                errors.add("Node '" + label + "' mixes edges with and without a decision");
            }
        }
    }

    private String effectiveExecutorType(TemplateNode node, Map<UUID, NodeDefinition> definitions) {
        if (node == null) {
            return null;
        }
        JsonNode type = null;
        if (node.getConfigOverrides() != null && !node.getConfigOverrides().isBlank()) {
            try {
                type = objectMapper.readTree(node.getConfigOverrides()).path("executor_type");
            } catch (Exception e) {
                // malformed JSON is already reported by validateConfigOverrides
            }
        }
        if (type != null && type.isTextual()) {
            return type.asText();
        }
        NodeDefinition definition = definitions.get(node.getNodeDefinitionId());
        return definition == null ? null : definition.getExecutorType().name();
    }

    /** Forward edges are acyclic, every node has a way out, is reached, and reaches End. */
    private void validateWorkGraph(
            List<TemplateNode> nodes,
            List<TemplateEdge> edges,
            List<TemplateNode> entrypoints,
            Map<UUID, String> labels,
            Set<UUID> hubs,
            Set<UUID> ends,
            List<String> errors) {
        Map<UUID, List<UUID>> forward = new HashMap<>();
        Map<UUID, List<UUID>> work = new HashMap<>();
        Map<UUID, List<UUID>> workReversed = new HashMap<>();
        for (TemplateNode node : nodes) {
            forward.put(node.getId(), new ArrayList<>());
            work.put(node.getId(), new ArrayList<>());
            workReversed.put(node.getId(), new ArrayList<>());
        }
        for (TemplateEdge e : edges) {
            if (e.getKind() == EdgeKind.forward) {
                forward.get(e.getSourceNodeId()).add(e.getTargetNodeId());
            }
            if (isWorkEdge(e)) {
                work.get(e.getSourceNodeId()).add(e.getTargetNodeId());
                workReversed.get(e.getTargetNodeId()).add(e.getSourceNodeId());
            }
        }

        for (List<UUID> component : cyclicComponents(nodes, forward)) {
            String names = component.stream()
                    .map(labels::get)
                    .reduce((a, b) -> a + "', '" + b)
                    .orElse("");
            errors.add("Forward edges form a cycle through '" + names + "'; declare the edge that goes back as"
                    + " send_back");
        }

        for (TemplateNode node : nodes) {
            UUID id = node.getId();
            if (hubs.contains(id) || ends.contains(id)) continue;
            if (work.get(id).isEmpty()) {
                errors.add("Node '" + node.getLabel() + "' has no way out; route it to End with an end edge");
            }
        }

        if (entrypoints.size() == 1) {
            Set<UUID> reachable = findReachableFrom(entrypoints.get(0).getId(), work);
            for (TemplateNode node : nodes) {
                if (hubs.contains(node.getId())) continue;
                if (!reachable.contains(node.getId())) {
                    errors.add("Node '" + node.getLabel() + "' is not reachable from entrypoint");
                }
            }
        }

        if (ends.isEmpty()) {
            errors.add("Template has no End node");
            return;
        }
        Set<UUID> reachesEnd = new HashSet<>();
        for (UUID end : ends) {
            reachesEnd.addAll(findReachableFrom(end, workReversed));
        }
        for (TemplateNode node : nodes) {
            if (hubs.contains(node.getId())) continue;
            if (!reachesEnd.contains(node.getId())) {
                errors.add("Node '" + node.getLabel() + "' cannot reach End");
            }
        }
    }

    /** Strongly connected components of more than one node, or one with a self-loop, in node order. */
    private List<List<UUID>> cyclicComponents(List<TemplateNode> nodes, Map<UUID, List<UUID>> adjacency) {
        Map<UUID, Set<UUID>> reach = new HashMap<>();
        for (TemplateNode node : nodes) {
            reach.put(node.getId(), findReachableFrom(node.getId(), adjacency));
        }
        List<List<UUID>> components = new ArrayList<>();
        Set<UUID> assigned = new HashSet<>();
        for (TemplateNode node : nodes) {
            UUID id = node.getId();
            if (assigned.contains(id)) continue;
            List<UUID> component = new ArrayList<>();
            for (TemplateNode other : nodes) {
                UUID otherId = other.getId();
                if (reach.get(id).contains(otherId) && reach.get(otherId).contains(id)) {
                    component.add(otherId);
                }
            }
            boolean selfLoop = adjacency.get(id).contains(id);
            if (component.size() > 1 || selfLoop) {
                components.add(component);
            }
            assigned.addAll(component);
        }
        return components;
    }

    /**
     * Whether a node's config_overrides declares a non-empty {@code terminal_decisions} array.
     * Degrades to {@code false} on missing/malformed config_overrides — Rule 4
     * ({@link #validateConfigOverrides}) is the one responsible for surfacing malformed JSON as
     * a validation error, not this check.
     */
    private boolean hasTerminalDecisions(TemplateNode node) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr == null || overridesStr.isBlank()) {
            return false;
        }
        try {
            JsonNode overrides = objectMapper.readTree(overridesStr);
            JsonNode terminalDecisions = overrides.get("terminal_decisions");
            return terminalDecisions != null && terminalDecisions.isArray() && !terminalDecisions.isEmpty();
        } catch (Exception e) {
            return false;
        }
    }

    private Map<UUID, NodeDefinition> definitionsOf(List<TemplateNode> nodes) {
        Set<UUID> ids = new HashSet<>();
        for (TemplateNode node : nodes) {
            if (node.getNodeDefinitionId() != null) {
                ids.add(node.getNodeDefinitionId());
            }
        }
        Map<UUID, NodeDefinition> definitions = new HashMap<>();
        for (NodeDefinition nd : nodeDefRepo.findAllById(ids)) {
            definitions.put(nd.getId(), nd);
        }
        return definitions;
    }

    private void validateConfigOverrides(TemplateNode node, NodeDefinition definition, List<String> errors) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr == null || overridesStr.isBlank() || "{}".equals(overridesStr.trim())) {
            return;
        }
        try {
            JsonNode overrides = objectMapper.readTree(overridesStr);
            JsonNode timeoutNode = overrides.get("timeout_seconds");
            if (timeoutNode != null && !timeoutNode.isNumber()) {
                errors.add("Node '" + node.getLabel() + "': config_overrides.timeout_seconds must be a number");
                return;
            }
            // The snapshot lays overrides over the definition, so an executor_type override that
            // turns a human gate into a workload would otherwise keep the human node's week.
            JsonNode typeNode = overrides.path("executor_type");
            // A launch reads a non-string type as its text, so "5" would run as an agent.
            if (!typeNode.isMissingNode() && !typeNode.isTextual()) {
                errors.add("Node '" + node.getLabel() + "': config_overrides.executor_type must be a string");
                return;
            }
            String type = typeNode.isTextual()
                    ? typeNode.asText()
                    : definition != null ? definition.getExecutorType().name() : null;
            int timeout =
                    timeoutNode != null ? timeoutNode.asInt() : definition != null ? definition.getTimeoutSeconds() : 0;
            int max = ExecutorType.maxTimeoutSeconds(type);
            if (timeout != 0 && (timeout < 60 || timeout > max)) {
                errors.add("Node '" + node.getLabel() + "': timeout_seconds " + timeout
                        + " must be 0 or between 60 and " + max + " for a node of executor type '" + type + "'");
            }
        } catch (Exception e) {
            errors.add("Node '" + node.getLabel() + "': invalid config_overrides JSON");
        }
    }

    /**
     * The raw string value of a node's {@code config_overrides.materialize}, or empty if the node
     * has no such key (not a roadmap gate at all) or its config JSON is malformed (already reported
     * by {@link #validateConfigOverrides}).
     */
    private Optional<String> readMaterializeValue(TemplateNode node) {
        return readConfigStringValue(node, RoadmapMaterializeMode.CONFIG_KEY);
    }

    /**
     * The raw string value of a node's {@code config_overrides.<key>}, or empty if the node has no
     * such key or its config JSON is malformed (already reported by {@link
     * #validateConfigOverrides}).
     */
    private Optional<String> readConfigStringValue(TemplateNode node, String key) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr == null || overridesStr.isBlank()) {
            return Optional.empty();
        }
        try {
            JsonNode overrides = objectMapper.readTree(overridesStr);
            if (overrides.has(key)) {
                return Optional.of(overrides.get(key).asText(""));
            }
        } catch (Exception e) {
            // Malformed config_overrides JSON is already surfaced by validateConfigOverrides.
        }
        return Optional.empty();
    }

    private JsonNode readConfigNode(TemplateNode node, String key) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr == null || overridesStr.isBlank()) {
            return null;
        }
        try {
            JsonNode value = objectMapper.readTree(overridesStr).get(key);
            return value == null || value.isNull() ? null : value;
        } catch (Exception e) {
            return null; // malformed JSON is already reported by validateConfigOverrides
        }
    }

    private boolean hasOutgoingCondition(TemplateNode node, List<TemplateEdge> edges, String condition) {
        return edges.stream()
                .anyMatch(
                        e -> e.getSourceNodeId().equals(node.getId()) && condition.equalsIgnoreCase(e.getCondition()));
    }

    /**
     * A self-approving gate is safe only because it can do nothing but confirm merges that already
     * happened, so {@code approve_on_arrival} is refused beside anything that merges, writes a
     * roadmap, or re-checks a branch.
     */
    private void validatePullRequestVerification(TemplateNode node, List<TemplateEdge> edges, List<String> errors) {
        JsonNode verify = readConfigNode(node, PullRequestVerificationConfig.VERIFY_KEY);
        JsonNode onArrival = readConfigNode(node, PullRequestVerificationConfig.APPROVE_ON_ARRIVAL_KEY);
        String label = "Node '" + node.getLabel() + "'";
        if (verify != null) {
            if (!verify.isBoolean() || !verify.booleanValue()) {
                errors.add(label + " sets verify_pull_requests_merged to something other than true");
            } else if (readConfigNode(node, PullRequestMergeMethod.CONFIG_KEY) != null) {
                errors.add(label + " declares both merge_pull_requests and verify_pull_requests_merged;"
                        + " a gate either merges or verifies");
            } else if (!declaresApprovedDecision(node, edges)) {
                errors.add(label + " declares verify_pull_requests_merged but has no 'approved' decision");
            }
        }
        if (onArrival == null) {
            return;
        }
        if (!onArrival.isBoolean() || !onArrival.booleanValue()) {
            errors.add(label + " sets approve_on_arrival to something other than true");
        } else if (verify == null) {
            errors.add(label + " declares approve_on_arrival without verify_pull_requests_merged");
        } else if (readConfigNode(node, PullRequestMergeMethod.CONFIG_KEY) != null
                || readConfigNode(node, RoadmapMaterializeMode.CONFIG_KEY) != null
                || readConfigNode(node, DriftRecheckConfig.CONFIG_KEY) != null) {
            errors.add(label + " declares approve_on_arrival beside merge_pull_requests, materialize or"
                    + " drift_recheck; a gate that approves itself may only verify");
        }
    }

    /** Whether the node has an outgoing edge conditioned {@code approved}, compared case-insensitively. */
    private boolean declaresApprovedDecision(TemplateNode node, List<TemplateEdge> edges) {
        return hasOutgoingCondition(node, edges, "approved");
    }

    /**
     * Whether the node's {@code requiredInputArtifacts} JSON declares an artifact literally named
     * {@code roadmap_candidates.json} in any of its groups — parsed, not substring-matched, so a
     * group whose description happens to mention the filename doesn't count.
     */
    private boolean declaresRoadmapCandidatesArtifact(TemplateNode node) {
        String raw = node.getRequiredInputArtifacts();
        if (raw == null || raw.isBlank()) {
            return false;
        }
        try {
            JsonNode groups = objectMapper.readTree(raw);
            if (!groups.isArray()) {
                return false;
            }
            for (JsonNode group : groups) {
                JsonNode artifacts = group.get("artifacts");
                if (artifacts == null || !artifacts.isArray()) {
                    continue;
                }
                for (JsonNode artifact : artifacts) {
                    JsonNode name = artifact.get("name");
                    if (name != null && "roadmap_candidates.json".equals(name.asText())) {
                        return true;
                    }
                }
            }
        } catch (Exception e) {
            return false;
        }
        return false;
    }

    private Set<UUID> findReachableFrom(UUID start, Map<UUID, List<UUID>> outgoing) {
        Set<UUID> visited = new HashSet<>();
        Queue<UUID> queue = new LinkedList<>();
        queue.add(start);
        visited.add(start);

        while (!queue.isEmpty()) {
            UUID current = queue.poll();
            for (UUID next : outgoing.getOrDefault(current, List.of())) {
                if (visited.add(next)) {
                    queue.add(next);
                }
            }
        }
        return visited;
    }
}
