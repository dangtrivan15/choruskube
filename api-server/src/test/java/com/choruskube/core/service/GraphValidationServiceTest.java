package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class GraphValidationServiceTest {

    private final NodeDefinitionRepository nodeDefRepo = mock(NodeDefinitionRepository.class);
    private final GraphValidationService service = new GraphValidationService(new ObjectMapper(), nodeDefRepo);

    @Test
    void validLinearGraph() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void noEntrypointDefined() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", false), makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("entrypoint"));
    }

    @Test
    void multipleEntrypoints() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        UUID nodeC = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", true), makeNode(nodeC, "C", false));
        var edges = List.of(makeEdge(nodeA, nodeC, null), makeEdge(nodeB, nodeC, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("Multiple entrypoint"));
    }

    @Test
    void unreachableNode() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        UUID nodeC = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false), makeNode(nodeC, "C", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null), makeEdge(nodeC, nodeC, "retry"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("C") && e.contains("terminal"));
    }

    @Test
    void cycleWithExit() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        UUID nodeC = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false), makeNode(nodeC, "C", false));
        var edges = List.of(
                makeEdge(nodeA, nodeB, null), makeEdge(nodeB, nodeC, "approved"), makeEdge(nodeB, nodeA, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
    }

    @Test
    void pureCycleNoTerminal() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null), makeEdge(nodeB, nodeA, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("terminal"));
    }

    @Test
    void cycleWithTerminalDecisionsIsValid() {
        // Mirrors the Roadmap Provisioner v13 shape: analyzer -> gate,
        // gate --rejected--> analyzer (back-edge), gate has no outgoing "approved" edge —
        // instead config_overrides.terminal_decisions declares "approved" ends the run
        // right there. Without Rule 3 recognizing terminal_decisions, this graph has zero
        // nodes with no outgoing edges and fails "No terminal node found" even though the
        // graph is a legitimate, completable pipeline.
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"]}");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void emptyTerminalDecisionsDoesNotCountAsTerminal() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[]}");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("terminal"));
    }

    @Test
    void unreachableFromEntrypoint() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        UUID nodeC = UUID.randomUUID();

        // A is entrypoint, A→B. C exists but has no incoming edge from A or B.
        // C→B exists, so C can reach terminal B, but C is unreachable from entrypoint A.
        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false), makeNode(nodeC, "C", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("C") && e.contains("not reachable from entrypoint"));
    }

    @Test
    void configOverrides_validTimeoutSeconds() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": 300}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
    }

    @Test
    void configOverrides_zeroTimeoutSecondsIsValid() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": 0}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
    }

    @Test
    void configOverrides_tooLowTimeoutSeconds() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": 30}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("60"));
    }

    @Test
    void configOverrides_tooHighTimeoutSeconds() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": 100000}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("86400"));
    }

    @Test
    void configOverrides_aWeekIsValidOnAHumanNode() {
        var result = validateTimeoutOverride(ExecutorType.human, 604800);
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void configOverrides_overAWeekIsRejectedOnAHumanNode() {
        var result = validateTimeoutOverride(ExecutorType.human, 604801);
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("604800"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"ai", "script", "both"})
    void configOverrides_aWeekIsRejectedOnANodeThatRunsAWorkload(String type) {
        var result = validateTimeoutOverride(ExecutorType.valueOf(type), 604800);
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("86400"));
    }

    @Test
    void configOverrides_aHumanGateOverriddenToAnAgentIsHeldToTheAgentCap() {
        var result =
                validateOverrides(ExecutorType.human, 1800, "{\"executor_type\": \"ai\", \"timeout_seconds\": 604800}");
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("86400"));
    }

    @Test
    void configOverrides_aHumanGatesOwnWeekIsRejectedOnceItIsOverriddenToAScript() {
        var result = validateOverrides(ExecutorType.human, 604800, "{\"executor_type\": \"script\"}");
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("86400"));
    }

    @Test
    void configOverrides_anAgentOverriddenToAHumanGateMayWaitAWeek() {
        var result =
                validateOverrides(ExecutorType.ai, 1800, "{\"executor_type\": \"human\", \"timeout_seconds\": 604800}");
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void configOverrides_anUnknownExecutorTypeIsHeldToTheLowestCap() {
        var result = validateOverrides(
                ExecutorType.human, 1800, "{\"executor_type\": \"Human\", \"timeout_seconds\": 604800}");
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("86400"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"5", "null", "{}", "[\"human\"]"})
    void configOverrides_aNonStringExecutorTypeIsRejected(String value) {
        var result = validateOverrides(
                ExecutorType.human, 1800, "{\"executor_type\": " + value + ", \"timeout_seconds\": 604800}");
        assertThat(result.errors()).anyMatch(e -> e.contains("executor_type must be a string"));
    }

    private ValidationResponse validateTimeoutOverride(ExecutorType type, int timeout) {
        return validateOverrides(type, 1800, "{\"timeout_seconds\": " + timeout + "}");
    }

    private ValidationResponse validateOverrides(ExecutorType type, int definitionTimeout, String overrides) {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        NodeDefinition def = new NodeDefinition();
        def.setId(UUID.randomUUID());
        def.setExecutorType(type);
        def.setTimeoutSeconds(definitionTimeout);
        when(nodeDefRepo.findAllById(any())).thenReturn(List.of(def));

        var a = makeNode(nodeA, "A", true);
        a.setNodeDefinitionId(def.getId());
        a.setConfigOverrides(overrides);
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));
        return service.validate(nodes, edges);
    }

    @Test
    void configOverrides_nonNumericTimeoutSeconds() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": \"not_a_number\"}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("timeout_seconds") && e.contains("number"));
    }

    @Test
    void configOverrides_invalidJson() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("not valid json");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("invalid config_overrides JSON"));
    }

    @Test
    void configOverrides_emptyOrNullSkipped() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{}");
        var b = makeNode(nodeB, "B", false);
        b.setConfigOverrides(null);
        var nodes = List.of(a, b);
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
    }

    @Test
    void routingHubIsExemptFromReachabilityAndTerminalRules() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID hub = UUID.randomUUID();

        var hubNode = makeNode(hub, "supervisor", false);
        hubNode.setConfigOverrides("{\"routing_hub\": true}");
        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false), hubNode);
        var edges = List.of(makeEdge(a, b, null));

        var result = service.validate(nodes, edges);
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
    }

    @Test
    void routingHubMayNotHaveEdges() {
        UUID a = UUID.randomUUID();
        UUID hub = UUID.randomUUID();

        var hubNode = makeNode(hub, "supervisor", false);
        hubNode.setConfigOverrides("{\"routing_hub\": true}");
        var nodes = List.of(makeNode(a, "A", true), hubNode);
        var edges = List.of(makeEdge(a, hub, "escalate"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("supervisor") && e.contains("no edges"));
    }

    @Test
    void atMostOneRoutingHub() {
        UUID a = UUID.randomUUID();
        UUID hub1 = UUID.randomUUID();
        UUID hub2 = UUID.randomUUID();

        var h1 = makeNode(hub1, "sup1", false);
        h1.setConfigOverrides("{\"routing_hub\": true}");
        var h2 = makeNode(hub2, "sup2", false);
        h2.setConfigOverrides("{\"routing_hub\": true}");
        var nodes = List.of(makeNode(a, "A", true), h1, h2);

        var result = service.validate(nodes, List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("at most one"));
    }

    @Test
    void routingHubIsNotCountedAsATerminalNodeForOthers() {
        // A → B → A is a cycle: neither is terminal. If the hub were left in the terminal set,
        // it would be the graph's only terminal and the errors would be about A and B failing to
        // reach it. Excluding it means the graph has no terminal at all, which is the error we
        // assert — so this test distinguishes the fixed behaviour from the unfixed.
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID hub = UUID.randomUUID();

        var hubNode = makeNode(hub, "supervisor", false);
        hubNode.setConfigOverrides("{\"routing_hub\": true}");
        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false), hubNode);
        var edges = List.of(makeEdge(a, b, null), makeEdge(b, a, "loop"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("No terminal node found"));
    }

    @Test
    void edgeConditionEqualToEscalateIsRejected() {
        // graph.go's EvaluateEdges resolves an `escalate` result before any edge inspection, so
        // an edge literally conditioned on "escalate" could never fire — silently shadowed by
        // the routing-hub interpretation instead of erroring.
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false));
        var edges = List.of(makeEdge(a, b, "Escalate"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("A") && e.contains("reserved"));
    }

    @Test
    void edgeConditionPrefixedRouteIsRejected() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false));
        var edges = List.of(makeEdge(a, b, "ROUTE:final_approval"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("A") && e.contains("reserved"));
    }

    @Test
    void ordinaryEdgeConditionsAreUnaffectedByReservedVocabularyRule() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false));
        var edges = List.of(makeEdge(a, b, "approved"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void unknownMaterializeModeIsRejected() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"bogus_mode\"}");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"analyzer\",\"artifacts\":[{\"name\":\"roadmap_candidates.json\"}]}]");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("unknown materialize mode"));
    }

    @Test
    void multipleRoadmapGatesAreRejected() {
        UUID analyzer = UUID.randomUUID();
        UUID gate1 = UUID.randomUUID();
        UUID gate2 = UUID.randomUUID();

        var gateNode1 = makeNode(gate1, "gate1", false);
        gateNode1.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_candidates\"}");
        gateNode1.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"analyzer\",\"artifacts\":[{\"name\":\"roadmap_candidates.json\"}]}]");
        var gateNode2 = makeNode(gate2, "gate2", false);
        gateNode2.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_extension\"}");
        gateNode2.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"analyzer\",\"artifacts\":[{\"name\":\"roadmap_candidates.json\"}]}]");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode1, gateNode2);
        var edges = List.of(makeEdge(analyzer, gate1, null), makeEdge(analyzer, gate2, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("Multiple roadmap gates"));
    }

    @Test
    void roadmapGateWithoutArtifactDeclarationIsRejected() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_candidates\"}");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .anyMatch(e -> e.contains("gate") && e.contains("no roadmap_candidates.json input artifact"));
    }

    @Test
    void roadmapGateDeclaringArtifactIsValid() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_extension\"}");
        gateNode.setRequiredInputArtifacts(
                "[{\"template_node_label\":\"analyzer\",\"artifacts\":[{\"name\":\"summary.md\"},{\"name\":\"roadmap_candidates.json\"}]}]");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void roadmapGateDeclaringArtifactInNewestOfGroupIsValid() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_extension\"}");
        gateNode.setRequiredInputArtifacts("[{\"newest_of\":[\"analyzer\"],\"alias\":\"candidates\","
                + "\"artifacts\":[{\"name\":\"roadmap_candidates.json\"}]}]");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void aSingleGateThatVerifiesAndApprovesOnArrivalIsValid() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":true}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
    }

    @Test
    void verifyPullRequestsMergedMustBeTrue() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":\"yes\"}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .anyMatch(e ->
                        e.contains("gate") && e.contains("verify_pull_requests_merged to something other than true"));
    }

    @Test
    void aGateThatBothMergesAndVerifiesIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"merge_pull_requests\":\"squash\",\"verify_pull_requests_merged\":true}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("either merges or verifies"));
    }

    @Test
    void aVerifyingGateWithoutApprovedDecisionIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"rejected\"],\"verify_pull_requests_merged\":true}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("no 'approved' decision"));
    }

    @Test
    void approveOnArrivalWithoutVerificationIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"approve_on_arrival\":true}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .anyMatch(e ->
                        e.contains("gate") && e.contains("approve_on_arrival without verify_pull_requests_merged"));
    }

    @Test
    void approveOnArrivalMustBeTrue() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":1}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .anyMatch(e -> e.contains("gate") && e.contains("approve_on_arrival to something other than true"));
    }

    @Test
    void approveOnArrivalBesideAMergeIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":true,\"merge_pull_requests\":\"squash\"}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("may only verify"));
    }

    @Test
    void approveOnArrivalBesideARoadmapWriteIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":true,\"materialize\":\"roadmap_extension\"}");

        var result = service.validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("may only verify"));
    }

    @Test
    void unknownMergePullRequestsMethodIsRejected() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"merge_pull_requests\":\"bogus\"}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .anyMatch(e -> e.contains("gate") && e.contains("unknown merge_pull_requests method"));
    }

    @Test
    void mergeGateWithoutApprovedDecisionIsRejected() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"rejected\"],\"merge_pull_requests\":\"squash\"}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("no 'approved' decision"));
    }

    @Test
    void mergeGateWithSquashAndApprovedTerminalDecisionIsValid() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"merge_pull_requests\":\"squash\"}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void mergeGateWithApprovedOnlyAsEdgeConditionIsValid() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();
        UUID done = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"merge_pull_requests\":\"squash\"}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode, makeNode(done, "done", false));
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, done, "approved"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    private static final String RECHECK_ALWAYS =
            "{\"terminal_decisions\":[\"approved\"],\"drift_recheck\":{\"route\":\"rereview\",\"stamp\":\"always\"}}";

    @Test
    void driftRecheckWithRouteEdgeAndApprovedIsValid() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(RECHECK_ALWAYS);
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
    }

    @Test
    void driftRecheckRouteWithoutEdgeIsRejected() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(RECHECK_ALWAYS);
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("drift_recheck route 'rereview'"));
    }

    @Test
    void driftRecheckUnknownStampIsRejected() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"drift_recheck\":{\"route\":\"rereview\",\"stamp\":\"sometimes\"}}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("unknown drift_recheck stamp 'sometimes'"));
    }

    @Test
    void driftRecheckWithoutApprovedIsRejected() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"drift_recheck\":{\"route\":\"rereview\",\"stamp\":\"always\"}}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("declares drift_recheck but has no 'approved' decision"));
    }

    private static final String STORY_RECHECK =
            "{\"terminal_decisions\":[\"approved\"],\"story_version_recheck\":{\"route\":\"rereview\"}}";

    @Test
    void storyVersionRecheck_withRouteEdgeAndApproved_isValid() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(STORY_RECHECK);
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
    }

    @Test
    void storyVersionRecheck_routeMustHaveEdge() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(STORY_RECHECK);
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .contains("Node 'gate' declares story_version_recheck route 'rereview' but has no outgoing "
                        + "'rereview' edge");
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "{\"terminal_decisions\":[\"approved\"],\"story_version_recheck\":{}}",
                "{\"terminal_decisions\":[\"approved\"],\"story_version_recheck\":{\"route\":\"\"}}",
                "{\"terminal_decisions\":[\"approved\"],\"story_version_recheck\":{\"route\":\"  \"}}"
            })
    void storyVersionRecheck_blankRoute_isRejected(String configOverrides) {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides(configOverrides);
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).contains("Node 'gate' declares story_version_recheck without a route");
    }

    @Test
    void storyVersionRecheck_routeMustNotBeApproved() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();
        UUID done = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"story_version_recheck\":{\"route\":\"approved\"}}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode, makeNode(done, "done", false));
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, done, "approved"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .contains("Node 'gate' declares story_version_recheck route 'approved', the decision it re-checks");
    }

    @Test
    void storyVersionRecheck_requiresApprovedDecision() {
        UUID entry = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"story_version_recheck\":{\"route\":\"rereview\"}}");
        var nodes = List.of(makeNode(entry, "entry", true), gateNode);
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview"));

        var result = service.validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .contains("Node 'gate' declares story_version_recheck but has no 'approved' decision");
    }

    private TemplateNode makeNode(UUID id, String label, boolean entrypoint) {
        var node = new TemplateNode();
        node.setId(id);
        node.setLabel(label);
        node.setEntrypoint(entrypoint);
        return node;
    }

    private TemplateEdge makeEdge(UUID sourceId, UUID targetId, String condition) {
        var edge = new TemplateEdge();
        edge.setSourceNodeId(sourceId);
        edge.setTargetNodeId(targetId);
        edge.setCondition(condition);
        return edge;
    }
}
