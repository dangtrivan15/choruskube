package com.choruskube.core.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.choruskube.core.dto.ValidationResponse;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateEdge;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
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

        var result = validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void noEntrypointDefined() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", false), makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("Multiple entrypoint"));
    }

    @Test
    void cycleWithExit() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();
        UUID nodeC = UUID.randomUUID();

        var nodes = List.of(makeNode(nodeA, "A", true), makeNode(nodeB, "B", false), makeNode(nodeC, "C", false));
        var edges = List.of(
                makeEdge(nodeA, nodeB, null),
                makeEdge(nodeB, nodeC, "approved"),
                makeEdge(nodeB, nodeA, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
        assertThat(result.valid()).isTrue();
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
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("cannot reach End"));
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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
        return validate(nodes, edges);
    }

    @Test
    void configOverrides_nonNumericTimeoutSeconds() {
        UUID nodeA = UUID.randomUUID();
        UUID nodeB = UUID.randomUUID();

        var a = makeNode(nodeA, "A", true);
        a.setConfigOverrides("{\"timeout_seconds\": \"not_a_number\"}");
        var nodes = List.of(a, makeNode(nodeB, "B", false));
        var edges = List.of(makeEdge(nodeA, nodeB, null));

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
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

        var result = validate(nodes, List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("at most one"));
    }

    @Test
    void ordinaryEdgeConditionsAreUnaffectedByReservedVocabularyRule() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false));
        var edges = List.of(makeEdge(a, b, "approved"));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("unknown materialize mode"));
    }

    @Test
    void roadmapGateWithoutArtifactDeclarationIsRejected() {
        UUID analyzer = UUID.randomUUID();
        UUID gate = UUID.randomUUID();

        var gateNode = makeNode(gate, "gate", false);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"materialize\":\"roadmap_candidates\"}");
        var nodes = List.of(makeNode(analyzer, "analyzer", true), gateNode);
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(analyzer, gate, null), makeEdge(gate, analyzer, "rejected", EdgeKind.send_back));

        var result = validate(nodes, edges);
        assertThat(result.valid()).isTrue();
        assertThat(result.errors()).isEmpty();
    }

    @Test
    void aSingleGateThatVerifiesAndApprovesOnArrivalIsValid() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":true}");

        var result = validate(List.of(gateNode), List.of());
        assertThat(result.errors()).isEmpty();
        assertThat(result.valid()).isTrue();
    }

    @Test
    void verifyPullRequestsMergedMustBeTrue() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":\"yes\"}");

        var result = validate(List.of(gateNode), List.of());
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

        var result = validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("either merges or verifies"));
    }

    @Test
    void aVerifyingGateWithoutApprovedDecisionIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"rejected\"],\"verify_pull_requests_merged\":true}");

        var result = validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("no 'approved' decision"));
    }

    @Test
    void approveOnArrivalWithoutVerificationIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides("{\"terminal_decisions\":[\"approved\"],\"approve_on_arrival\":true}");

        var result = validate(List.of(gateNode), List.of());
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

        var result = validate(List.of(gateNode), List.of());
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

        var result = validate(List.of(gateNode), List.of());
        assertThat(result.valid()).isFalse();
        assertThat(result.errors()).anyMatch(e -> e.contains("gate") && e.contains("may only verify"));
    }

    @Test
    void approveOnArrivalBesideARoadmapWriteIsRejected() {
        UUID gate = UUID.randomUUID();
        var gateNode = makeNode(gate, "gate", true);
        gateNode.setConfigOverrides(
                "{\"terminal_decisions\":[\"approved\"],\"verify_pull_requests_merged\":true,\"approve_on_arrival\":true,\"materialize\":\"roadmap_extension\"}");

        var result = validate(List.of(gateNode), List.of());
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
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

        var result = validate(nodes, edges);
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
        var edges = List.of(makeEdge(entry, gate, null), makeEdge(gate, entry, "rereview", EdgeKind.send_back));

        var result = validate(nodes, edges);
        assertThat(result.valid()).isFalse();
        assertThat(result.errors())
                .contains("Node 'gate' declares story_version_recheck but has no 'approved' decision");
    }

    @Test
    void anUndeclaredEdgeIsRefusedWithTheExecutorsMessage() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        var undeclared = makeEdge(a, b, null);
        undeclared.setKind(null);
        var other = makeEdge(b, a, "again");
        other.setKind(null);

        var result =
                service.validate(List.of(makeNode(a, "A", true), makeNode(b, "B", false)), List.of(undeclared, other));

        assertThat(result.errors())
                .filteredOn(GraphValidationService.UNDECLARED_KIND::equals)
                .hasSize(1);
    }

    @Test
    void forwardEdgesMustNotFormACycle() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var result = validate(
                List.of(makeNode(a, "a", true), makeNode(b, "b", false)),
                List.of(makeEdge(a, b, null), makeEdge(b, a, null)));

        assertThat(result.errors())
                .contains("Forward edges form a cycle through 'a', 'b'; declare the edge that goes back as send_back");
    }

    @Test
    void aSendBackClosesALoopWithoutACycleError() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID c = UUID.randomUUID();

        var result = validate(
                List.of(makeNode(a, "A", true), makeNode(b, "B", false), makeNode(c, "C", false)),
                List.of(
                        makeEdge(a, b, null),
                        makeEdge(b, c, "approved"),
                        makeEdge(b, a, "rejected", EdgeKind.send_back)));

        assertThat(result.errors()).isEmpty();
    }

    @Test
    void oneDecisionMayNotFireTwoEdges() {
        UUID g = UUID.randomUUID();
        UUID x = UUID.randomUUID();
        UUID y = UUID.randomUUID();

        var result = validate(
                List.of(makeNode(g, "g", true), makeNode(x, "x", false), makeNode(y, "y", false)),
                List.of(makeEdge(g, x, "approved"), makeEdge(g, y, "Approved")));

        assertThat(result.errors()).contains("Node 'g' fires more than one edge on decision 'Approved'");
    }

    @Test
    void aNodeMayNotMixUnconditionalAndConditionalEdges() {
        UUID g = UUID.randomUUID();
        UUID x = UUID.randomUUID();
        UUID y = UUID.randomUUID();

        var result = validate(
                List.of(makeNode(g, "g", true), makeNode(x, "x", false), makeNode(y, "y", false)),
                List.of(makeEdge(g, x, null), makeEdge(g, y, "approved")));

        assertThat(result.errors()).contains("Node 'g' mixes edges with and without a decision");
    }

    @Test
    void anEscalateEdgeDoesNotCountAsMixingConditions() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID hub = UUID.randomUUID();
        var agent = makeNode(a, "A", true);
        agent.setConfigOverrides("{\"executor_type\":\"ai\"}");

        var result = validate(
                List.of(agent, makeNode(b, "B", false), supervisor(hub)),
                List.of(
                        makeEdge(a, b, null),
                        makeEdge(a, hub, "escalate", EdgeKind.escalate),
                        makeEdge(hub, a, "route:A", EdgeKind.re_route)));

        assertThat(result.errors()).isEmpty();
    }

    @Test
    void escalateEdgesRunFromAnAgentNodeToTheSupervisor() {
        UUID human = UUID.randomUUID();
        UUID agent = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID hub = UUID.randomUUID();
        var h = makeNode(human, "H", true);
        h.setConfigOverrides("{\"executor_type\":\"human\"}");
        var ag = makeNode(agent, "Agent", false);
        ag.setConfigOverrides("{\"executor_type\":\"ai\"}");

        var fromHuman = validate(
                List.of(h, makeNode(b, "B", false), supervisor(hub)),
                List.of(makeEdge(human, b, null), makeEdge(human, hub, "escalate", EdgeKind.escalate)));
        var intoNonHub = validate(
                List.of(ag, makeNode(b, "B", false)),
                List.of(makeEdge(agent, b, null), makeEdge(agent, b, "escalate", EdgeKind.escalate)));

        assertThat(fromHuman.errors()).anyMatch(e -> e.contains("Escalate edge from 'H'"));
        assertThat(intoNonHub.errors()).anyMatch(e -> e.contains("Escalate edge from 'Agent' to 'B'"));
    }

    @Test
    void reRouteEdgesRunFromTheSupervisorAndNameTheirTarget() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID hub = UUID.randomUUID();
        UUID end = UUID.randomUUID();
        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false), supervisor(hub), endNode(end));

        var wrongCondition = service.validate(
                nodes,
                List.of(
                        makeEdge(a, b, null),
                        makeEdge(b, end, null, EdgeKind.end),
                        makeEdge(hub, a, "route:B", EdgeKind.re_route)));
        var fromWork = service.validate(
                nodes,
                List.of(
                        makeEdge(a, b, null),
                        makeEdge(b, end, null, EdgeKind.end),
                        makeEdge(b, a, "route:A", EdgeKind.re_route)));
        var intoEnd = service.validate(
                nodes,
                List.of(
                        makeEdge(a, b, null),
                        makeEdge(b, end, null, EdgeKind.end),
                        makeEdge(hub, end, "route:end", EdgeKind.re_route)));

        assertThat(wrongCondition.errors()).anyMatch(e -> e.contains("must carry the decision 'route:A'"));
        assertThat(fromWork.errors()).anyMatch(e -> e.contains("must run from the Supervisor"));
        assertThat(intoEnd.errors()).anyMatch(e -> e.contains("must not lead to 'end'"));
    }

    @Test
    void endEdgesEndAtEndAndEndHasNoOutgoingEdge() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        UUID end = UUID.randomUUID();
        var nodes = List.of(makeNode(a, "A", true), makeNode(b, "B", false), endNode(end));

        var endEdgeElsewhere = service.validate(
                nodes, List.of(makeEdge(a, b, null, EdgeKind.end), makeEdge(b, end, null, EdgeKind.end)));
        var forwardIntoEnd = service.validate(nodes, List.of(makeEdge(a, b, null), makeEdge(b, end, null)));
        var edgeOutOfEnd = service.validate(
                nodes, List.of(makeEdge(a, b, null), makeEdge(b, end, null, EdgeKind.end), makeEdge(end, a, null)));

        assertThat(endEdgeElsewhere.errors()).anyMatch(e -> e.contains("End edge from 'A' must lead to End"));
        assertThat(forwardIntoEnd.errors()).anyMatch(e -> e.contains("Edge from 'B' into End must be an end edge"));
        assertThat(edgeOutOfEnd.errors()).anyMatch(e -> e.contains("End node 'end' must have no outgoing edges"));
    }

    @Test
    void blockedIsAllowedOnlyOnAnEndEdge() {
        UUID g = UUID.randomUUID();
        UUID x = UUID.randomUUID();
        UUID end = UUID.randomUUID();
        var nodes = List.of(makeNode(g, "g", true), makeNode(x, "x", false), endNode(end));

        var onForward =
                service.validate(nodes, List.of(makeEdge(g, x, "blocked"), makeEdge(x, end, null, EdgeKind.end)));
        var onEnd = service.validate(
                nodes,
                List.of(
                        makeEdge(g, x, "approved"),
                        makeEdge(g, end, "blocked", EdgeKind.end),
                        makeEdge(x, end, null, EdgeKind.end)));

        assertThat(onForward.errors()).contains("Decision 'blocked' is reserved for an end edge (node 'g')");
        assertThat(onEnd.errors()).isEmpty();
    }

    @ParameterizedTest
    @ValueSource(strings = {"escalate", "route:x"})
    void escalateAndRouteConditionsBelongToSupervisorEdgesOnly(String condition) {
        UUID g = UUID.randomUUID();
        UUID x = UUID.randomUUID();

        var result =
                validate(List.of(makeNode(g, "g", true), makeNode(x, "x", false)), List.of(makeEdge(g, x, condition)));

        assertThat(result.errors()).anyMatch(e -> e.contains("Decision '" + condition + "' is reserved for"));
    }

    @Test
    void terminalDecisionsAreRefused() {
        UUID g = UUID.randomUUID();
        UUID end = UUID.randomUUID();
        var gate = makeNode(g, "g", true);
        gate.setConfigOverrides("{\"terminal_decisions\":[\"approved\"]}");

        var result = service.validate(List.of(gate, endNode(end)), List.of(makeEdge(g, end, "approved", EdgeKind.end)));

        assertThat(result.errors())
                .contains("Node 'g' declares terminal_decisions; route the decision to End with an end edge");
    }

    @Test
    void everyPathEndsAtEnd() {
        UUID a = UUID.randomUUID();
        UUID x = UUID.randomUUID();
        UUID end = UUID.randomUUID();
        var nodes = List.of(makeNode(a, "a", true), makeNode(x, "x", false), endNode(end));

        var sink = service.validate(nodes, List.of(makeEdge(a, x, null)));
        var cycleThatNeverEnds = service.validate(
                nodes,
                List.of(
                        makeEdge(a, x, null),
                        makeEdge(x, a, "again", EdgeKind.send_back),
                        makeEdge(x, end, "done", EdgeKind.end)));

        assertThat(sink.errors()).contains("Node 'x' has no way out; route it to End with an end edge");
        assertThat(cycleThatNeverEnds.errors()).isEmpty();
    }

    @Test
    void aTemplateWithoutAnEndNodeIsRefused() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var result = service.validate(
                List.of(makeNode(a, "a", true), makeNode(b, "b", false)),
                List.of(makeEdge(a, b, null), makeEdge(b, a, null, EdgeKind.send_back)));

        assertThat(result.errors()).contains("Template has no End node");
    }

    @Test
    void anEndNodeIsNeverTheEntrypointAndThereIsOnlyOne() {
        UUID e1 = UUID.randomUUID();
        UUID e2 = UUID.randomUUID();
        var first = endNode(e1);
        first.setEntrypoint(true);

        var result = service.validate(List.of(first, endNode(e2)), List.of());

        assertThat(result.errors())
                .anyMatch(e -> e.contains("End node 'end' must not be the entrypoint"))
                .anyMatch(e -> e.contains("Multiple End nodes"));
    }

    @Test
    void labelsMayNotDifferOnlyByCase() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();

        var result = validate(
                List.of(makeNode(a, "Review", true), makeNode(b, "review", false)), List.of(makeEdge(a, b, null)));

        assertThat(result.errors())
                .contains(
                        "Labels 'Review' and 'review' differ only by case; route decisions match labels case-insensitively");
    }

    @Test
    void twoRoadmapGatesAreAllowed() {
        UUID analyzer = UUID.randomUUID();
        UUID gate1 = UUID.randomUUID();
        UUID gate2 = UUID.randomUUID();
        String artifacts =
                "[{\"template_node_label\":\"analyzer\",\"artifacts\":[{\"name\":\"roadmap_candidates.json\"}]}]";
        var gateNode1 = makeNode(gate1, "gate1", false);
        gateNode1.setConfigOverrides("{\"materialize\":\"roadmap_candidates\"}");
        gateNode1.setRequiredInputArtifacts(artifacts);
        var gateNode2 = makeNode(gate2, "gate2", false);
        gateNode2.setConfigOverrides("{\"materialize\":\"roadmap_extension\"}");
        gateNode2.setRequiredInputArtifacts(artifacts);

        var result = validate(
                List.of(makeNode(analyzer, "analyzer", true), gateNode1, gateNode2),
                List.of(makeEdge(analyzer, gate1, null), makeEdge(analyzer, gate2, null)));

        assertThat(result.errors()).isEmpty();
    }

    @Test
    void routingHubWithAnEdgeOtherThanReRouteIsRefused() {
        UUID a = UUID.randomUUID();
        UUID hub = UUID.randomUUID();

        var result = validate(List.of(makeNode(a, "A", true), supervisor(hub)), List.of(makeEdge(hub, a, null)));

        assertThat(result.errors()).anyMatch(e -> e.contains("may only have re_route edges out"));
    }

    /**
     * Validates the fixture as a finished template: a decision a node ends the run with
     * ({@code terminal_decisions}) becomes an end edge, and every node left without a way out gets
     * an unconditional end edge to an End node, so each test names only the rule it exercises.
     */
    private ValidationResponse validate(List<TemplateNode> nodes, List<TemplateEdge> edges) {
        UUID endId = UUID.randomUUID();
        List<TemplateNode> allNodes = new java.util.ArrayList<>(nodes);
        List<TemplateEdge> allEdges = new java.util.ArrayList<>(edges);
        allNodes.add(endNode(endId));
        var mapper = new ObjectMapper();
        for (TemplateNode node : nodes) {
            if (node.getConfigOverrides() == null || !node.getConfigOverrides().contains("terminal_decisions")) {
                continue;
            }
            try {
                var overrides =
                        (com.fasterxml.jackson.databind.node.ObjectNode) mapper.readTree(node.getConfigOverrides());
                for (var decision : overrides.remove("terminal_decisions")) {
                    allEdges.add(makeEdge(node.getId(), endId, decision.asText(), EdgeKind.end));
                }
                node.setConfigOverrides(mapper.writeValueAsString(overrides));
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }
        for (TemplateNode node : nodes) {
            boolean hub = node.getConfigOverrides() != null
                    && node.getConfigOverrides().contains("routing_hub");
            boolean wayOut = allEdges.stream()
                    .anyMatch(e -> e.getSourceNodeId().equals(node.getId())
                            && e.getKind() != EdgeKind.escalate
                            && e.getKind() != EdgeKind.re_route);
            if (!hub && !wayOut) {
                allEdges.add(makeEdge(node.getId(), endId, null, EdgeKind.end));
            }
        }
        return service.validate(allNodes, allEdges);
    }

    private TemplateNode makeNode(UUID id, String label, boolean entrypoint) {
        var node = new TemplateNode();
        node.setId(id);
        node.setLabel(label);
        node.setEntrypoint(entrypoint);
        return node;
    }

    private TemplateNode supervisor(UUID id) {
        var node = makeNode(id, "supervisor", false);
        node.setConfigOverrides("{\"routing_hub\": true}");
        return node;
    }

    private TemplateNode endNode(UUID id) {
        var node = makeNode(id, "end", false);
        node.setConfigOverrides("{\"end\": true}");
        return node;
    }

    private TemplateEdge makeEdge(UUID sourceId, UUID targetId, String condition) {
        return makeEdge(sourceId, targetId, condition, EdgeKind.forward);
    }

    private TemplateEdge makeEdge(UUID sourceId, UUID targetId, String condition, EdgeKind kind) {
        var edge = new TemplateEdge();
        edge.setSourceNodeId(sourceId);
        edge.setTargetNodeId(targetId);
        edge.setCondition(condition);
        edge.setKind(kind);
        return edge;
    }
}
