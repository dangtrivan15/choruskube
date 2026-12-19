package com.choruskube.core.service;

import com.choruskube.core.model.enums.EdgeKind;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Shared resolver for "what decisions are legal for this node": the conditions of its outgoing
 * edges, in edge order. The Supervisor's {@code escalate} and {@code route:<label>} decisions are
 * the conditions of the {@code escalate} and {@code re_route} edges the template declares, so
 * nothing is implied from the node's role. Every call site that computes decision validity (gate
 * presentation, decision submission, the agent-facing valid-decisions endpoint) delegates here
 * instead of re-deriving the rule inline, so the three can't drift apart.
 */
@Component
public class DecisionOptionsResolver {

    static final String ROUTING_HUB_KEY = "routing_hub";
    static final String END_KEY = "end";

    /** The condition of an {@code escalate} edge, from an agent node to the Supervisor. */
    public static final String ESCALATE_DECISION = "escalate";

    /** Prefix of the Supervisor's routing decisions: {@code route:<target label>}. */
    public static final String ROUTE_PREFIX = "route:";

    /** The decision whose completion must carry a reason: the next pass reads it to know what to change. */
    public static final String REJECTED_DECISION = "rejected";

    private static final String BLOCKED_DECISION = "blocked";

    /**
     * The ordered, case-insensitively de-duplicated conditions of the node's outgoing edges, without
     * {@code blocked} for a human node: a person approves or sends back, never picks {@code blocked}.
     * A run ends as blocked through an agent's report, or when finalizing an approval of a Story run's
     * plan finds a Task of its set waiting outside the Story ({@code GateFinalizeService}, which reads
     * the gate's {@code blocked} edge itself rather than through this).
     *
     * @param snapshot a full graph runtime snapshot as produced by {@code GraphSnapshotBuilder}
     *     (snake_case field names), or {@code null}
     * @param sourceNodeId the template node whose decisions to resolve
     */
    public List<String> resolve(JsonNode snapshot, UUID sourceNodeId) {
        JsonNode nodesArr = snapshot == null ? null : snapshot.get("nodes");
        JsonNode edgesArr = snapshot == null ? null : snapshot.get("edges");
        JsonNode sourceNode = findNode(nodesArr, sourceNodeId);
        boolean human = sourceNode != null
                && "human".equalsIgnoreCase(sourceNode.path("executor_type").asText());

        List<String> options = new ArrayList<>();
        if (edgesArr != null) {
            for (JsonNode edge : edgesArr) {
                if (edge.get("source_node_id").asText().equals(sourceNodeId.toString())
                        && edge.has("condition")
                        && !edge.get("condition").isNull()) {
                    String condition = edge.get("condition").asText();
                    if (human && BLOCKED_DECISION.equalsIgnoreCase(condition)) {
                        continue;
                    }
                    addIfAbsent(options, condition);
                }
            }
        }
        return options;
    }

    /**
     * Whether a snapshot edge is one of the Supervisor's {@code escalate} or {@code re_route} edges. They
     * reach every node, so a predecessor walk over them would make the Supervisor and every agent each
     * other's inputs; the orchestrator's readiness rule leaves them out too.
     */
    public static boolean isSupervisorEdge(JsonNode edge) {
        String kind = edge.path("kind").asText("");
        return EdgeKind.escalate.name().equals(kind) || EdgeKind.re_route.name().equals(kind);
    }

    /** The template's Supervisor node, or {@code null} if it declares none. */
    public JsonNode findRoutingHub(JsonNode snapshot) {
        JsonNode nodesArr = snapshot == null ? null : snapshot.get("nodes");
        if (nodesArr == null) {
            return null;
        }
        for (JsonNode node : nodesArr) {
            if (isRoutingHub(node)) {
                return node;
            }
        }
        return null;
    }

    /**
     * Finds a node's {@code config_overrides} JsonNode within a snapshot's {@code nodes} array, by
     * {@code template_node_id}. Returns {@code null} if the node or its config overrides can't be
     * found.
     */
    public JsonNode findNodeConfigOverrides(JsonNode nodesArr, UUID nodeId) {
        return configOverridesOf(findNode(nodesArr, nodeId));
    }

    /** {@code "route:implement"} → {@code "implement"}; {@code null} for any other decision. */
    public static String routeTargetLabel(String decision) {
        if (decision == null || decision.length() <= ROUTE_PREFIX.length()) {
            return null;
        }
        if (!decision.regionMatches(true, 0, ROUTE_PREFIX, 0, ROUTE_PREFIX.length())) {
            return null;
        }
        return decision.substring(ROUTE_PREFIX.length());
    }

    /**
     * Whether a {@code config_overrides} JSON string declares {@code routing_hub: true} — the
     * Supervisor. Shared with the entity-side callers (graph validation, artifact resolution),
     * which hold a TemplateNode's raw JSON rather than a snapshot node, so the rule is written
     * once. Degrades to {@code false} on missing or malformed JSON.
     *
     * <p>Requires the strict JSON boolean shape ({@code isBoolean() && asBoolean()}), not
     * Jackson's {@code asBoolean(false)} coercion — that coercion also accepts the string
     * {@code "true"} and non-zero numbers, which {@code orchestrator/internal/workflow/graph.go}
     * (a real {@code .(bool)} type assertion) and {@code RunDag.tsx} (a strict {@code === true})
     * both reject. A truthy-but-non-boolean value must not be a hub to one component and not to
     * the other two.
     */
    public static boolean isRoutingHub(String configOverridesJson, ObjectMapper mapper) {
        if (configOverridesJson == null || configOverridesJson.isBlank()) {
            return false;
        }
        try {
            return isStrictlyTrue(mapper.readTree(configOverridesJson).path(ROUTING_HUB_KEY));
        } catch (Exception e) {
            return false;
        }
    }

    /** Whether a {@code config_overrides} JSON string declares {@code end: true}; strict boolean, like {@link #isRoutingHub}. */
    public static boolean isEnd(String configOverridesJson, ObjectMapper mapper) {
        if (configOverridesJson == null || configOverridesJson.isBlank()) {
            return false;
        }
        try {
            return isStrictlyTrue(mapper.readTree(configOverridesJson).path(END_KEY));
        } catch (Exception e) {
            return false;
        }
    }

    private boolean isRoutingHub(JsonNode node) {
        JsonNode overrides = configOverridesOf(node);
        return overrides != null && isStrictlyTrue(overrides.path(ROUTING_HUB_KEY));
    }

    private static boolean isStrictlyTrue(JsonNode value) {
        return value.isBoolean() && value.asBoolean();
    }

    private JsonNode findNode(JsonNode nodesArr, UUID nodeId) {
        if (nodesArr == null) {
            return null;
        }
        for (JsonNode node : nodesArr) {
            if (node.has("template_node_id")
                    && node.get("template_node_id").asText().equals(nodeId.toString())) {
                return node;
            }
        }
        return null;
    }

    private JsonNode configOverridesOf(JsonNode node) {
        if (node == null) {
            return null;
        }
        JsonNode overrides = node.get("config_overrides");
        return (overrides == null || overrides.isNull()) ? null : overrides;
    }

    private void addIfAbsent(List<String> options, String value) {
        if (options.stream().noneMatch(o -> o.equalsIgnoreCase(value))) {
            options.add(value);
        }
    }
}
