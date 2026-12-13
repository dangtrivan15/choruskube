package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class TemplateWriterTest {

    private static final ObjectMapper JSON = new ObjectMapper();

    @Test
    void mergeConfigWithoutExtraReturnsTheBaseUnchanged() {
        String base = "{\"loop_group\": \"impl-review\", \"needs_branch\": \"true\"}";
        assertThat(TemplateWriter.mergeConfig(base, null)).isSameAs(base);
    }

    @Test
    void mergeConfigKeepsBaseKeysAndLetsExtraWin() throws Exception {
        String merged = TemplateWriter.mergeConfig(
                "{\"loop_group\": \"impl-review\", \"effort\": \"high\"}",
                "{\"effort\": \"xhigh\", \"story_version_recheck\": {\"route\": \"rereview\"}}");
        assertThat(JSON.readTree(merged))
                .isEqualTo(JSON.readTree("{\"loop_group\": \"impl-review\", \"effort\": \"xhigh\", "
                        + "\"story_version_recheck\": {\"route\": \"rereview\"}}"));
    }

    @Test
    void mergeConfigReplacesANestedObjectWhole() throws Exception {
        JsonNode merged = JSON.readTree(TemplateWriter.mergeConfig(
                "{\"drift_recheck\": {\"route\": \"rereview\", \"stamp\": \"always\"}}",
                "{\"drift_recheck\": {\"route\": \"redraft\"}}"));
        assertThat(merged.get("drift_recheck")).isEqualTo(JSON.readTree("{\"route\": \"redraft\"}"));
    }

    @Test
    void mergeConfigRejectsAnythingButJsonObjects() {
        assertThatThrownBy(() -> TemplateWriter.mergeConfig("[]", "{}"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Not a JSON object");
        assertThatThrownBy(() -> TemplateWriter.mergeConfig("{}", "{not json"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Not valid JSON");
    }

    private static GraphTemplate named(InMemoryGraph graph) {
        graph.template.setGraphId("demo");
        graph.template.setVersion(3);
        return graph.template;
    }

    @Test
    void endIsOneNodePerTemplateOnTheSharedEndDefinition() throws Exception {
        InMemoryGraph graph = new InMemoryGraph();
        GraphTemplate t = named(graph);
        GraphTemplate other = new GraphTemplate();
        other.setId(java.util.UUID.randomUUID());

        TemplateNode end = graph.writer.end(t);
        TemplateNode otherEnd = graph.writer.end(other);

        assertThat(end.getLabel()).isEqualTo("end");
        assertThat(JSON.readTree(end.getConfigOverrides())).isEqualTo(JSON.readTree("{\"end\": true}"));
        assertThat(end.isEntrypoint()).isFalse();
        assertThat(otherEnd.getGraphTemplateId()).isEqualTo(other.getId());
        assertThat(otherEnd.getNodeDefinitionId()).isEqualTo(end.getNodeDefinitionId());
        assertThat(graph.definitions()).hasSize(1);
        assertThat(graph.definitions().get(0).getName()).isEqualTo("End");
    }

    @Test
    void aSecondEndForTheSameTemplateIsTheFirstNode() {
        InMemoryGraph graph = new InMemoryGraph();
        GraphTemplate t = named(graph);

        TemplateNode first = graph.writer.end(t);
        TemplateNode second = graph.writer.end(t);

        assertThat(second).isSameAs(first);
        assertThat(graph.nodes()).filteredOn(n -> "end".equals(n.getLabel())).hasSize(1);
    }

    @Test
    void finishWritesTheSupervisorsEdgesAndRefusesAnInvalidTemplate() {
        InMemoryGraph graph = new InMemoryGraph();
        GraphTemplate t = named(graph);
        NodeDefinition agent = graph.writer.nodeDef("Agent", ExecutorType.ai, "p", 600, null, null);
        NodeDefinition human = graph.writer.nodeDef("Gate", ExecutorType.human, null, 600, null, null);
        TemplateNode work = graph.writer.node(t, agent, "work", true, "{}", null);
        TemplateNode supervisor = graph.writer.node(t, human, "supervisor", false, "{\"routing_hub\": true}", null);
        graph.writer.edge(t, work, graph.writer.end(t), null, EdgeKind.end);

        graph.writer.finish();

        assertThat(graph.edges())
                .extracting(
                        e -> e.getSourceNodeId().equals(work.getId()) ? "work" : "supervisor",
                        TemplateEdge::getCondition,
                        TemplateEdge::getKind)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("work", null, EdgeKind.end),
                        org.assertj.core.groups.Tuple.tuple("work", "escalate", EdgeKind.escalate),
                        org.assertj.core.groups.Tuple.tuple("supervisor", "route:work", EdgeKind.re_route));
        assertThat(supervisor.getId()).isNotNull();

        InMemoryGraph invalid = new InMemoryGraph();
        GraphTemplate bad = named(invalid);
        NodeDefinition def = invalid.writer.nodeDef("Agent", ExecutorType.ai, "p", 600, null, null);
        invalid.writer.node(bad, def, "orphan", false, "{}", null);
        assertThatThrownBy(invalid.writer::finish)
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Seeded template demo v3 is invalid")
                .hasMessageContaining("No entrypoint");
    }

    @Test
    void finishNamesANodeWhoseDefinitionTheWriterDidNotCreate() {
        InMemoryGraph graph = new InMemoryGraph();
        GraphTemplate t = named(graph);
        NodeDefinition foreign = new NodeDefinition();
        foreign.setId(java.util.UUID.randomUUID());
        foreign.setExecutorType(ExecutorType.ai);
        TemplateNode stranger = graph.writer.node(t, foreign, "stranger", true, "{}", null);
        graph.writer.edge(t, stranger, graph.writer.end(t), null, EdgeKind.end);

        assertThatThrownBy(graph.writer::finish)
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("'stranger'");
    }
}
