package com.choruskube.core.service;

import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.model.DriftRecheckConfig;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.PullRequestVerificationConfig;
import com.choruskube.core.model.StoryVersionRecheckConfig;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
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

    private final ObjectMapper objectMapper;
    private final NodeDefinitionRepository nodeDefRepo;

    public GraphValidationService(ObjectMapper objectMapper, NodeDefinitionRepository nodeDefRepo) {
        this.objectMapper = objectMapper;
        this.nodeDefRepo = nodeDefRepo;
    }

    public ValidationResponse validate(List<TemplateNode> nodes, List<TemplateEdge> edges) {
        List<String> errors = new ArrayList<>();

        if (nodes.isEmpty()) {
            errors.add("Graph has no nodes");
            return new ValidationResponse(false, errors);
        }

        Set<UUID> nodeIds = new HashSet<>();
        Map<UUID, String> nodeLabels = new HashMap<>();
        Map<UUID, List<UUID>> outgoing = new HashMap<>();

        for (TemplateNode node : nodes) {
            nodeIds.add(node.getId());
            nodeLabels.put(node.getId(), node.getLabel());
            outgoing.put(node.getId(), new ArrayList<>());
        }
        for (TemplateEdge edge : edges) {
            outgoing.get(edge.getSourceNodeId()).add(edge.getTargetNodeId());
        }

        // A routing_hub (the Supervisor) is reachable via the implicit `escalate` decision from
        // every AI node rather than by an edge, so it is exempt from the edge-based reachability
        // and terminal rules below.
        Set<UUID> routingHubs = new HashSet<>();
        for (TemplateNode node : nodes) {
            if (DecisionOptionsResolver.isRoutingHub(node.getConfigOverrides(), objectMapper)) {
                routingHubs.add(node.getId());
            }
        }
        if (routingHubs.size() > 1) {
            String names = routingHubs.stream()
                    .map(nodeLabels::get)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            errors.add("Multiple routing_hub nodes defined (" + names + "); at most one is allowed");
        }
        for (TemplateEdge edge : edges) {
            if (routingHubs.contains(edge.getSourceNodeId()) || routingHubs.contains(edge.getTargetNodeId())) {
                UUID hubId =
                        routingHubs.contains(edge.getSourceNodeId()) ? edge.getSourceNodeId() : edge.getTargetNodeId();
                errors.add("Node '" + nodeLabels.get(hubId) + "' is a routing_hub and must have no edges");
            }
        }

        // A roadmap gate is a node whose config declares `materialize`. RunService materializes
        // whatever artifact this template names, so an unknown mode or a missing artifact
        // declaration would silently never resolve a document, and more than one such node in a
        // graph makes "the run's roadmap gate" ambiguous for the write-refusal and validate-route
        // lookups that key off it.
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
        if (roadmapGates.size() > 1) {
            String names = roadmapGates.stream()
                    .map(TemplateNode::getLabel)
                    .reduce((a, b) -> a + ", " + b)
                    .orElse("");
            errors.add("Multiple roadmap gates defined (" + names + "); at most one node may declare materialize");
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

        if (entrypoints.size() == 1) {
            Set<UUID> reachable = findReachableFrom(entrypoints.get(0).getId(), outgoing);
            for (UUID nodeId : nodeIds) {
                if (routingHubs.contains(nodeId)) continue;
                if (!reachable.contains(nodeId)) {
                    errors.add("Node '" + nodeLabels.get(nodeId) + "' is not reachable from entrypoint");
                }
            }
        }

        // Rule 3: Terminal node check. A node counts as terminal if it has no outgoing
        // edges, OR if it declares a non-empty config_overrides.terminal_decisions:
        // that decision ends the run right there with no edge to follow,
        // so the node doesn't need a zero-outgoing-edge shape to legitimately terminate
        // a run — e.g. the Roadmap Provisioner's human gate, whose only other edge is a
        // "rejected" back-edge to the analyzer.
        Set<UUID> terminalNodes = new HashSet<>();
        for (TemplateNode node : nodes) {
            UUID id = node.getId();
            if (routingHubs.contains(id)) continue;
            if (outgoing.get(id).isEmpty() || hasTerminalDecisions(node)) {
                terminalNodes.add(id);
            }
        }

        if (terminalNodes.isEmpty() && !nodeIds.isEmpty()) {
            errors.add("No terminal node found (all nodes have outgoing edges)");
        } else {
            for (UUID nodeId : nodeIds) {
                if (routingHubs.contains(nodeId)) continue;
                if (!canReachTerminal(nodeId, outgoing, terminalNodes)) {
                    errors.add("Node '" + nodeLabels.get(nodeId) + "' cannot reach any terminal node");
                }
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

        Map<UUID, NodeDefinition> definitions = definitionsOf(nodes);
        for (TemplateNode node : nodes) {
            validateConfigOverrides(node, definitions.get(node.getNodeDefinitionId()), errors);
        }

        // Rule 5: Edge conditions must not collide with the Supervisor's reserved decision
        // vocabulary. orchestrator/internal/workflow/graph.go's EvaluateEdges resolves an
        // `escalate` result and, for the hub's own completions, a `route:<label>` result before
        // it ever inspects the completed node's outgoing edges. An edge condition written as
        // either literal would therefore never fire — it is silently shadowed by the
        // routing-hub interpretation rather than erroring, which makes the authoring mistake
        // invisible until the run takes the wrong branch. Rejecting it here at authoring time
        // surfaces the mistake immediately instead.
        for (TemplateEdge edge : edges) {
            String condition = edge.getCondition();
            if (condition == null) {
                continue;
            }
            boolean isEscalate = DecisionOptionsResolver.ESCALATE_DECISION.equalsIgnoreCase(condition);
            boolean isRoutePrefixed = condition.regionMatches(
                    true, 0, DecisionOptionsResolver.ROUTE_PREFIX, 0, DecisionOptionsResolver.ROUTE_PREFIX.length());
            if (isEscalate || isRoutePrefixed) {
                errors.add("Edge condition '" + condition + "' from node '" + nodeLabels.get(edge.getSourceNodeId())
                        + "' is reserved for the Supervisor ('" + DecisionOptionsResolver.ESCALATE_DECISION + "' or '"
                        + DecisionOptionsResolver.ROUTE_PREFIX + "*') and can never fire as an edge condition");
            }
        }

        return new ValidationResponse(errors.isEmpty(), errors);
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

    /**
     * Whether {@code approved} is reachable as a decision from this node — either declared in its
     * {@code terminal_decisions} array, or as an outgoing edge's condition — compared
     * case-insensitively, matching how {@code DecisionOptionsResolver} resolves valid decisions at
     * signal time.
     */
    private boolean declaresApprovedDecision(TemplateNode node, List<TemplateEdge> edges) {
        String overridesStr = node.getConfigOverrides();
        if (overridesStr != null && !overridesStr.isBlank()) {
            try {
                JsonNode overrides = objectMapper.readTree(overridesStr);
                JsonNode terminalDecisions = overrides.get("terminal_decisions");
                if (terminalDecisions != null && terminalDecisions.isArray()) {
                    for (JsonNode decision : terminalDecisions) {
                        if ("approved".equalsIgnoreCase(decision.asText(""))) {
                            return true;
                        }
                    }
                }
            } catch (Exception e) {
                // Malformed config_overrides JSON is already surfaced by validateConfigOverrides.
            }
        }
        for (TemplateEdge edge : edges) {
            if (edge.getSourceNodeId().equals(node.getId()) && "approved".equalsIgnoreCase(edge.getCondition())) {
                return true;
            }
        }
        return false;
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

    private boolean canReachTerminal(UUID start, Map<UUID, List<UUID>> outgoing, Set<UUID> terminalNodes) {
        if (terminalNodes.contains(start)) {
            return true;
        }
        Set<UUID> visited = new HashSet<>();
        Queue<UUID> queue = new LinkedList<>();
        queue.add(start);
        visited.add(start);

        while (!queue.isEmpty()) {
            UUID current = queue.poll();
            for (UUID next : outgoing.getOrDefault(current, List.of())) {
                if (terminalNodes.contains(next)) {
                    return true;
                }
                if (visited.add(next)) {
                    queue.add(next);
                }
            }
        }
        return false;
    }
}
