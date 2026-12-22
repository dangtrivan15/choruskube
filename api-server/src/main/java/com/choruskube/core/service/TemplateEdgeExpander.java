package com.choruskube.core.service;

import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * The edges a template's Supervisor implies: every agent node can escalate to it, and it can route
 * to every node of work. Authors never write them; they are stored so the graph shows them.
 */
public final class TemplateEdgeExpander {

    public record ExpanderNode(UUID id, String label, ExecutorType executorType, boolean supervisor, boolean end) {}

    public record GeneratedEdge(UUID sourceNodeId, UUID targetNodeId, String condition, EdgeKind kind) {}

    private TemplateEdgeExpander() {}

    public static List<GeneratedEdge> expand(List<ExpanderNode> nodes) {
        ExpanderNode supervisor =
                nodes.stream().filter(ExpanderNode::supervisor).findFirst().orElse(null);
        if (supervisor == null) {
            return List.of();
        }
        List<GeneratedEdge> edges = new ArrayList<>();
        for (ExpanderNode node : nodes) {
            if (!node.supervisor()
                    && (node.executorType() == ExecutorType.ai || node.executorType() == ExecutorType.both)) {
                edges.add(new GeneratedEdge(
                        node.id(), supervisor.id(), DecisionOptionsResolver.ESCALATE_DECISION, EdgeKind.escalate));
            }
        }
        for (ExpanderNode node : nodes) {
            if (!node.supervisor() && !node.end()) {
                edges.add(new GeneratedEdge(
                        supervisor.id(),
                        node.id(),
                        DecisionOptionsResolver.ROUTE_PREFIX + node.label(),
                        EdgeKind.re_route));
            }
        }
        return edges;
    }
}
