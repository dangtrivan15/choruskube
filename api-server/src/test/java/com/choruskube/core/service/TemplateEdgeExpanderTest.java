package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.service.TemplateEdgeExpander.ExpanderNode;
import com.choruskube.core.service.TemplateEdgeExpander.GeneratedEdge;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class TemplateEdgeExpanderTest {

    private static ExpanderNode node(String label, ExecutorType type, boolean supervisor, boolean end) {
        return new ExpanderNode(UUID.randomUUID(), label, type, supervisor, end);
    }

    @Test
    void noSupervisorGeneratesNothing() {
        var nodes = List.of(node("draft", ExecutorType.ai, false, false), node("end", ExecutorType.human, false, true));
        assertThat(TemplateEdgeExpander.expand(nodes)).isEmpty();
    }

    @Test
    void everyAgentNodeEscalatesAndTheSupervisorRoutesToEveryWorkNode() {
        ExpanderNode draft = node("draft", ExecutorType.ai, false, false);
        ExpanderNode review = node("review", ExecutorType.both, false, false);
        ExpanderNode gate = node("gate", ExecutorType.human, false, false);
        ExpanderNode test = node("test", ExecutorType.script, false, false);
        ExpanderNode sup = node("sup", ExecutorType.human, true, false);
        ExpanderNode end = node("end", ExecutorType.human, false, true);

        List<GeneratedEdge> edges = TemplateEdgeExpander.expand(List.of(draft, review, gate, test, sup, end));

        assertThat(edges)
                .containsExactly(
                        new GeneratedEdge(draft.id(), sup.id(), "escalate", EdgeKind.escalate),
                        new GeneratedEdge(review.id(), sup.id(), "escalate", EdgeKind.escalate),
                        new GeneratedEdge(sup.id(), draft.id(), "route:draft", EdgeKind.re_route),
                        new GeneratedEdge(sup.id(), review.id(), "route:review", EdgeKind.re_route),
                        new GeneratedEdge(sup.id(), gate.id(), "route:gate", EdgeKind.re_route),
                        new GeneratedEdge(sup.id(), test.id(), "route:test", EdgeKind.re_route));
    }
}
