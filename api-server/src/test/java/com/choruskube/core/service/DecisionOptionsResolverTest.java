package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class DecisionOptionsResolverTest {

    private final DecisionOptionsResolver resolver = new DecisionOptionsResolver();
    private final ObjectMapper mapper = new ObjectMapper();

    private static final UUID AI = UUID.randomUUID();
    private static final UUID SCRIPT = UUID.randomUUID();
    private static final UUID GATE = UUID.randomUUID();
    private static final UUID HUB = UUID.randomUUID();

    private static String node(UUID id, String label, String type, String overrides) {
        return "{\"template_node_id\":\"" + id + "\",\"label\":\"" + label + "\",\"executor_type\":\"" + type + "\""
                + (overrides == null ? "" : ",\"config_overrides\":" + overrides) + "}";
    }

    private static String edge(UUID from, UUID to, String condition, String kind) {
        return "{\"source_node_id\":\"" + from + "\",\"target_node_id\":\"" + to + "\",\"condition\":"
                + (condition == null ? "null" : "\"" + condition + "\"") + ",\"kind\":\"" + kind + "\"}";
    }

    private JsonNode snapshot(String nodes, String edges) throws Exception {
        return mapper.readTree("{\"nodes\":[" + nodes + "],\"edges\":[" + edges + "]}");
    }

    private JsonNode workflow() throws Exception {
        return snapshot(
                String.join(
                        ",",
                        node(AI, "code_review", "ai", null),
                        node(SCRIPT, "test", "script", null),
                        node(GATE, "final_approval", "human", null),
                        node(HUB, "supervisor", "human", "{\"routing_hub\":true}")),
                String.join(
                        ",",
                        edge(AI, SCRIPT, "approved", "forward"),
                        edge(AI, AI, "revised", "send_back"),
                        edge(AI, HUB, "escalate", "escalate"),
                        edge(GATE, AI, "rereview", "send_back"),
                        edge(HUB, AI, "route:code_review", "re_route"),
                        edge(HUB, SCRIPT, "route:test", "re_route"),
                        edge(HUB, GATE, "route:final_approval", "re_route")));
    }

    @Test
    void optionsAreTheOutgoingEdgeConditionsInEdgeOrder() throws Exception {
        assertThat(resolver.resolve(workflow(), AI)).containsExactly("approved", "revised", "escalate");
        assertThat(resolver.resolve(workflow(), HUB))
                .containsExactly("route:code_review", "route:test", "route:final_approval");
        assertThat(resolver.resolve(workflow(), GATE)).containsExactly("rereview");
        assertThat(resolver.resolve(workflow(), SCRIPT)).isEmpty();
    }

    @Test
    void anAgentNodeWithoutAnEscalateEdgeIsNotOfferedEscalate() throws Exception {
        var snapshot = snapshot(node(AI, "code_review", "ai", null), edge(AI, AI, "revised", "send_back"));

        assertThat(resolver.resolve(snapshot, AI)).containsExactly("revised");
    }

    @Test
    void conditionsAreDeduplicatedCaseInsensitivelyAndUnconditionalEdgesAddNothing() throws Exception {
        var snapshot = snapshot(
                String.join(",", node(AI, "a", "ai", null), node(SCRIPT, "b", "script", null)),
                String.join(
                        ",",
                        edge(AI, SCRIPT, "Approved", "forward"),
                        edge(AI, AI, "approved", "send_back"),
                        edge(AI, SCRIPT, null, "forward")));

        assertThat(resolver.resolve(snapshot, AI)).containsExactly("Approved");
    }

    @Test
    void aHumanNodeIsNeverOfferedBlocked() throws Exception {
        UUID end = UUID.randomUUID();
        var snapshot = snapshot(
                String.join(",", node(GATE, "gate", "human", null), node(end, "end", "human", "{\"end\":true}")),
                String.join(",", edge(GATE, end, "approved", "end"), edge(GATE, end, "blocked", "end")));

        assertThat(resolver.resolve(snapshot, GATE)).containsExactly("approved");
    }

    @Test
    void anAgentNodeMayDecideBlocked() throws Exception {
        UUID end = UUID.randomUUID();
        var snapshot = snapshot(
                String.join(",", node(AI, "agent", "ai", null), node(end, "end", "human", "{\"end\":true}")),
                String.join(",", edge(AI, end, "approved", "end"), edge(AI, end, "blocked", "end")));

        assertThat(resolver.resolve(snapshot, AI)).containsExactly("approved", "blocked");
    }

    @Test
    void routeTargetLabelParsesOnlyRoutePrefixedDecisions() {
        assertThat(DecisionOptionsResolver.routeTargetLabel("route:implement")).isEqualTo("implement");
        assertThat(DecisionOptionsResolver.routeTargetLabel("approved")).isNull();
        assertThat(DecisionOptionsResolver.routeTargetLabel(null)).isNull();
    }

    private JsonNode withoutHub() throws Exception {
        return snapshot(node(AI, "code_review", "ai", null), "");
    }

    @Test
    void findRoutingHubReturnsNullWhenAbsent() throws Exception {
        assertThat(resolver.findRoutingHub(withoutHub())).isNull();
        assertThat(resolver.findRoutingHub(workflow()).get("label").asText()).isEqualTo("supervisor");
    }

    @Test
    void isRoutingHubStringTrueWhenRoutingHubDeclared() throws Exception {
        assertThat(DecisionOptionsResolver.isRoutingHub("{\"routing_hub\": true}", mapper))
                .isTrue();
    }

    @Test
    void isRoutingHubStringFalseWhenMissingEmptyOrMalformed() {
        assertThat(DecisionOptionsResolver.isRoutingHub(null, mapper)).isFalse();
        assertThat(DecisionOptionsResolver.isRoutingHub("{}", mapper)).isFalse();
        assertThat(DecisionOptionsResolver.isRoutingHub("{oops", mapper)).isFalse();
    }

    @Test
    void isRoutingHubRejectsTruthyNonBooleanShapes() {
        // Jackson's asBoolean(false) coerces the string "true" and non-zero numbers to true; the
        // orchestrator (a real .(bool) type assertion) and RunDag.tsx (=== true) both reject
        // those shapes, so the Java side must match or a template becomes a hub to one component
        // and not the other two.
        assertThat(DecisionOptionsResolver.isRoutingHub("{\"routing_hub\": \"true\"}", mapper))
                .isFalse();
        assertThat(DecisionOptionsResolver.isRoutingHub("{\"routing_hub\": 1}", mapper))
                .isFalse();
    }

    @Test
    void resolveTreatsStringTrueRoutingHubAsNotAHub() throws Exception {
        // Same coercion rejection, exercised through the snapshot-node path used at decision
        // time (the private isRoutingHub(JsonNode) overload) rather than the entity-side string
        // path above.
        JsonNode snapshot = mapper.readTree("{\"nodes\":["
                + "{\"template_node_id\":\"" + AI + "\",\"label\":\"code_review\",\"executor_type\":\"ai\"},"
                + "{\"template_node_id\":\"" + HUB + "\",\"label\":\"supervisor\",\"executor_type\":\"human\","
                + "\"config_overrides\":{\"routing_hub\":\"true\"}}"
                + "],\"edges\":[]}");

        assertThat(resolver.findRoutingHub(snapshot)).isNull();
    }
}
