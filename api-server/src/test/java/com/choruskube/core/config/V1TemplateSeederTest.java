package com.choruskube.core.config;

import static org.assertj.core.api.Assertions.*;

import com.choruskube.core.SharedContextTest;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

class V1TemplateSeederTest extends SharedContextTest {

    @Autowired
    private BaseFeatureDevSeeder seeder;

    @Autowired
    private GraphTemplateRepository templateRepo;

    @Autowired
    private NodeDefinitionRepository nodeDefRepo;

    @Autowired
    private TemplateNodeRepository templateNodeRepo;

    @Autowired
    private TemplateEdgeRepository edgeRepo;

    @Test
    void seedsTemplateOnFirstRun() {
        // The seeder runs automatically on startup (ApplicationRunner)
        var template = templateRepo.findByGraphIdAndVersion(
                GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION);
        assertThat(template).isPresent();
        assertThat(templateNodeRepo.findByGraphTemplateId(template.get().getId()))
                .hasSize(9);
        assertThat(edgeRepo.findByGraphTemplateId(template.get().getId())).hasSize(24);
    }

    @Test
    void idempotentSecondRun() throws Exception {
        // Run seeder again — the version short-circuit MUST prevent a second seed,
        // otherwise we would also leak a duplicate set of NodeDefinition rows
        // (created fresh per version, no longer reused by name).
        seeder.run(null);
        assertThat(templateRepo.findByGraphIdAndVersion(
                        GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION))
                .isPresent();
        var templates = templateRepo.findAll().stream()
                .filter(t -> "Feature Development".equals(t.getName()))
                .toList();
        assertThat(templates).hasSize(1);
        // Exactly one set of NodeDefinitions for the current version — no duplicates
        // from the re-seed attempt.
        assertThat(featureDevNodeDefsNamed("Implement")).isEqualTo(1);
    }

    /**
     * Rows with this name, minus those another template's nodes use: Task Delivery reuses Feature
     * Development's node names. A row no template uses still counts, so a leaked re-seed is caught.
     */
    private long featureDevNodeDefsNamed(String name) {
        Set<UUID> featureDevTemplateIds = templateRepo.findAllByGraphId(GraphIds.FEATURE_DEVELOPMENT).stream()
                .map(GraphTemplate::getId)
                .collect(Collectors.toSet());
        Set<UUID> usedByOtherTemplates = templateNodeRepo.findAll().stream()
                .filter(tn -> !featureDevTemplateIds.contains(tn.getGraphTemplateId()))
                .map(TemplateNode::getNodeDefinitionId)
                .collect(Collectors.toSet());
        return nodeDefRepo.findAll().stream()
                .filter(nd -> name.equals(nd.getName()) && !usedByOtherTemplates.contains(nd.getId()))
                .count();
    }

    @Test
    void templateHasCorrectInputSchema() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        assertThat(template.getInputSchema()).contains("feature_request");
        assertThat(template.getInputSchema()).doesNotContain("repo_url");
        assertThat(template.getInputSchema()).doesNotContain("test_command");
        assertThat(template.getInputSchema()).doesNotContain("agent_image");
    }

    @Test
    void featureRequestFieldUsesTextareaType() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        assertThat(template.getInputSchema()).contains("\"type\": \"textarea\"");
    }

    @Test
    void nodeDefinitionsAreCreated() {
        // NodeDefinition rows are scoped per template version. In a fresh test DB
        // only the current version has been seeded, so there is exactly one row
        // per name. In databases that have been upgraded across versions, the
        // count would be N — one set per seeded version, each pinned by its own
        // TemplateNode references.
        assertThat(featureDevNodeDefsNamed("Draft Spec & Plan")).isEqualTo(1);
        assertThat(featureDevNodeDefsNamed("Spec Review")).isEqualTo(1);
        // v35 retires the dedicated Push & Create PR node — Implement and
        // Code Review now own PR creation/refresh themselves.
        assertThat(nodeDefRepo.findAll().stream()
                        .filter(nd -> "Push & Create PR".equals(nd.getName()))
                        .count())
                .as("v35 must not seed a Push & Create PR NodeDefinition")
                .isZero();
    }

    @Test
    void implementAndCodeReviewCarryNeedsPrConfigOverride() {
        // v35: PR creation/refresh moves into Implement and Code Review, gated
        // by needs_pr the same way needs_branch already gates branch provisioning.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var implement = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        assertThat(implement.getConfigOverrides()).contains("\"needs_pr\": \"true\"");
        assertThat(codeReview.getConfigOverrides()).contains("\"needs_pr\": \"true\"");
    }

    @Test
    void entrypointIsSetCorrectly() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var entrypoints = nodes.stream().filter(n -> n.isEntrypoint()).toList();
        assertThat(entrypoints).hasSize(1);
        assertThat(entrypoints.get(0).getLabel()).isEqualTo("draft_spec_and_plan");
    }

    @Test
    void buildRunningNodesGetABuildSizedTimeout() {
        // code_review runs the same cold `npm ci` + typecheck + lint pass as implement,
        // so it needs implement's budget rather than the 1800s schema default — on the
        // default it dies on StartToClose once the diff under review grows.
        assertThat(timeoutSecondsFor("code_review")).isEqualTo(10800);
        assertThat(timeoutSecondsFor("code_review")).isEqualTo(timeoutSecondsFor("implement"));
    }

    @Test
    void draftSpecAndPlanHasHeadroomForAuditShapedRequests() {
        // A "check and correct X across the app" request makes the drafter run the audit
        // itself to write a file-level plan; typical drafts finish in ~20 minutes, but
        // those die on StartToClose at 1800s.
        assertThat(timeoutSecondsFor("draft_spec_and_plan")).isEqualTo(3600);
    }

    private int timeoutSecondsFor(String label) {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var node = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> label.equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        return nodeDefRepo.findById(node.getNodeDefinitionId()).orElseThrow().getTimeoutSeconds();
    }

    @Test
    void specReviewHasOnlyApprovedAndRevisedEdges() {
        // v37: the three need_human_decision:* suffix variants are gone. spec_review now
        // escalates out-of-band via `escalate` to the edgeless Supervisor instead of an edge.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var specReview = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e ->
                        e.getKind() != EdgeKind.escalate && e.getSourceNodeId().equals(specReview.getId()))
                .toList();
        assertThat(outgoing).hasSize(2);

        var approveSpecAndPlan = nodes.stream()
                .filter(n -> "approve_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        // approved → approve gate
        assertThat(outgoing.stream()
                        .filter(e -> "approved".equals(e.getCondition())
                                && e.getTargetNodeId().equals(approveSpecAndPlan.getId()))
                        .count())
                .isEqualTo(1);
        // revised self-loops back to spec_review
        assertThat(outgoing.stream()
                        .filter(e -> "revised".equals(e.getCondition())
                                && e.getTargetNodeId().equals(specReview.getId()))
                        .count())
                .isEqualTo(1);
    }

    @Test
    void approveSpecAndPlanSplitsIntoRereviewAndRedraft() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var approve = nodes.stream()
                .filter(n -> "approve_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var specReview = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var draft = nodes.stream()
                .filter(n -> "draft_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e -> e.getSourceNodeId().equals(approve.getId()))
                .toList();
        // approved → implement, rereview → spec_review, redraft → draft
        assertThat(outgoing).hasSize(3);
        assertThat(outgoing.stream()
                        .filter(e -> "rereview".equals(e.getCondition())
                                && e.getTargetNodeId().equals(specReview.getId()))
                        .count())
                .isEqualTo(1);
        assertThat(outgoing.stream()
                        .filter(e -> "redraft".equals(e.getCondition())
                                && e.getTargetNodeId().equals(draft.getId()))
                        .count())
                .isEqualTo(1);
    }

    @Test
    void codeReviewApprovedGoesToTest() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var test = nodes.stream()
                .filter(n -> "test".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        // v24: code_review approved routes to Test (the single deterministic test
        // gate, now placed AFTER Code Review so any commits Code Review pushed
        // during its self-loop are tested before reaching Final Approval).
        assertThat(edges.stream()
                        .filter(e -> e.getSourceNodeId().equals(codeReview.getId())
                                && "approved".equals(e.getCondition())
                                && e.getTargetNodeId().equals(test.getId()))
                        .count())
                .isEqualTo(1);
    }

    @Test
    void codeReviewHasOnlyApprovedAndRevisedEdges() {
        // v37: the Review Escalation node and its two need_human_decision:* edges are gone.
        // Code Review now escalates out-of-band via `escalate` to the edgeless Supervisor
        // instead of routing to a dedicated human gate.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var test = nodes.stream()
                .filter(n -> "test".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e ->
                        e.getKind() != EdgeKind.escalate && e.getSourceNodeId().equals(codeReview.getId()))
                .toList();
        assertThat(outgoing).hasSize(2);
        // revised self-loops back to code_review
        assertThat(outgoing.stream()
                        .filter(e -> "revised".equals(e.getCondition())
                                && e.getTargetNodeId().equals(codeReview.getId()))
                        .count())
                .isEqualTo(1);
        // approved → test
        assertThat(outgoing.stream()
                        .filter(e -> "approved".equals(e.getCondition())
                                && e.getTargetNodeId().equals(test.getId()))
                        .count())
                .isEqualTo(1);
    }

    @Test
    void v37DeclaresExactlyOneHumanRoutingHub() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var hubs = nodes.stream()
                .filter(n ->
                        n.getConfigOverrides() != null && n.getConfigOverrides().contains("\"routing_hub\""))
                .toList();

        assertThat(hubs).singleElement().satisfies(hub -> {
            assertThat(hub.getLabel()).isEqualTo("supervisor");
            var def = nodeDefRepo.findById(hub.getNodeDefinitionId()).orElseThrow();
            // Not enforced by GraphValidationService (it sees no NodeDefinition) — asserted here.
            assertThat(def.getExecutorType()).isEqualTo(ExecutorType.human);
        });
    }

    @Test
    void supervisorHasOnlyItsGeneratedEdges() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());
        var labels = nodes.stream().collect(Collectors.toMap(TemplateNode::getId, TemplateNode::getLabel));
        var hubId = nodes.stream()
                .filter(n -> n.getLabel().equals("supervisor"))
                .findFirst()
                .orElseThrow()
                .getId();

        var escalates =
                edges.stream().filter(e -> e.getTargetNodeId().equals(hubId)).toList();
        assertThat(escalates).allSatisfy(e -> {
            assertThat(e.getKind()).isEqualTo(EdgeKind.escalate);
            assertThat(e.getCondition()).isEqualTo("escalate");
        });
        assertThat(escalates.stream().map(e -> labels.get(e.getSourceNodeId())))
                .containsExactlyInAnyOrder("draft_spec_and_plan", "spec_review", "implement", "code_review");

        var routes =
                edges.stream().filter(e -> e.getSourceNodeId().equals(hubId)).toList();
        assertThat(routes).allSatisfy(e -> assertThat(e.getKind()).isEqualTo(EdgeKind.re_route));
        assertThat(routes.stream().map(e -> labels.get(e.getTargetNodeId())))
                .containsExactlyInAnyOrder(
                        "draft_spec_and_plan",
                        "spec_review",
                        "approve_spec_and_plan",
                        "implement",
                        "test",
                        "code_review",
                        "final_approval");
        assertThat(routes)
                .allSatisfy(e -> assertThat(e.getCondition()).isEqualTo("route:" + labels.get(e.getTargetNodeId())));
    }

    @Test
    void everyEdgeDeclaresAKind() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        assertThat(edgeRepo.findByGraphTemplateId(template.getId()))
                .allSatisfy(e -> assertThat(e.getKind()).isNotNull());
    }

    @Test
    void v37HasNoNeedHumanDecisionEdgesLeft() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        assertThat(edges)
                .noneMatch(e -> e.getCondition() != null && e.getCondition().startsWith("need_human_decision"));
    }

    @Test
    void testPassedRoutesToFinalApprovalAndFailedRoutesToImplement() {
        // v24 invariant: the single Test gate, placed downstream of Code Review,
        // routes passed → Final Approval and failed → Implement. The failed edge
        // is unchanged from v23 (only its meaning shifts: in v24 it can fire on
        // either Implement-introduced OR Code-Review-introduced breakage).
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var test = nodes.stream()
                .filter(n -> "test".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implement = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e -> e.getSourceNodeId().equals(test.getId()))
                .toList();
        assertThat(outgoing).as("Test has exactly two outgoing edges in v24").hasSize(2);

        assertThat(outgoing.stream()
                        .filter(e -> "passed".equals(e.getCondition())
                                && e.getTargetNodeId().equals(finalApproval.getId()))
                        .count())
                .as("test --passed--> final_approval")
                .isEqualTo(1);

        assertThat(outgoing.stream()
                        .filter(e -> "failed".equals(e.getCondition())
                                && e.getTargetNodeId().equals(implement.getId()))
                        .count())
                .as("test --failed--> implement")
                .isEqualTo(1);
    }

    @Test
    void v24HasNoTestBypassNode() {
        // v24 removes Test Bypass entirely. If real infra-only test failures
        // become a recurring pattern, a bypass can be added in a later version.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        assertThat(nodes.stream()
                        .filter(n -> "test_bypass".equals(n.getLabel()))
                        .count())
                .as("v24 must not seed a test_bypass TemplateNode")
                .isZero();
    }

    @Test
    void finalApprovalRereviewsOrEndsTheRun() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var end = nodes.stream()
                .filter(n -> "end".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e -> e.getSourceNodeId().equals(finalApproval.getId()))
                .toList();
        assertThat(outgoing).hasSize(2);
        assertThat(outgoing).anySatisfy(e -> {
            assertThat(e.getCondition()).isEqualTo("rereview");
            assertThat(e.getTargetNodeId()).isEqualTo(codeReview.getId());
            assertThat(e.getKind()).isEqualTo(EdgeKind.send_back);
        });
        assertThat(outgoing).anySatisfy(e -> {
            assertThat(e.getCondition()).isEqualTo("approved");
            assertThat(e.getTargetNodeId()).isEqualTo(end.getId());
            assertThat(e.getKind()).isEqualTo(EdgeKind.end);
        });
        assertThat(finalApproval.getConfigOverrides()).doesNotContain("terminal_decisions");
    }

    @Test
    void specReviewLoopGroupIsSpecReview() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var specReview = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        assertThat(specReview.getConfigOverrides()).contains("\"loop_group\": \"spec-review\"");
    }

    @Test
    void implementNodeHasSingleUnconditionalEdgeToCodeReview() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var edges = edgeRepo.findByGraphTemplateId(template.getId());

        var implement = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var outgoing = edges.stream()
                .filter(e ->
                        e.getKind() != EdgeKind.escalate && e.getSourceNodeId().equals(implement.getId()))
                .toList();
        // v24: Implement has exactly one unconditional outbound edge → Code Review.
        // The api-server auto-sets decision="no_decision" for completed nodes
        // without conditional edges (InternalRunService.java:130-135), so the
        // Implement agent does NOT need to call report-result.
        assertThat(outgoing).hasSize(1);
        var only = outgoing.get(0);
        assertThat(only.getTargetNodeId()).isEqualTo(codeReview.getId());
        assertThat(only.getCondition())
                .as("implement → code_review must be unconditional")
                .isNull();
    }

    @Test
    void latestSeededVersionMatchesCurrentVersion() {
        // TaskService.start() resolves the Feature Dev template via
        // findFirstByGraphIdOrderByVersionDesc, so the highest-versioned seeded
        // row IS the default new runs use.
        var latest = templateRepo
                .findFirstByGraphIdOrderByVersionDesc(GraphIds.FEATURE_DEVELOPMENT)
                .orElseThrow();
        assertThat(latest.getVersion()).isEqualTo(BaseFeatureDevSeeder.CURRENT_VERSION);
        assertThat(latest.getInputSchema()).contains("\"type\": \"software_project_id\"");
    }

    @Test
    void usesSoftwareProjectIdInputType() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        assertThat(template.getInputSchema()).contains("\"name\": \"software_project_id\"");
        assertThat(template.getInputSchema()).contains("\"type\": \"software_project_id\"");
        assertThat(template.getInputSchema()).doesNotContain("\"type\": \"git_repo_list\"");
    }

    @Test
    void testNodeIsScriptExecutorRunningRunAllTests() {
        // The Test node is a deterministic script gate that invokes run-all-tests
        // (which iterates each repo's test_command from /workspace/config.json).
        // It must NOT regress to an AI executor — that change in v16/v17 silently
        // no-op'd when test_command was missing from the agent's config.json.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var testNode = nodes.stream()
                .filter(n -> "test".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        var testNodeDef = nodeDefRepo.findById(testNode.getNodeDefinitionId()).orElseThrow();

        assertThat(testNodeDef.getExecutorType().name()).isEqualTo("script");
        assertThat(testNodeDef.getPromptTemplate()).isNull();
        assertThat(testNode.getConfigOverrides()).contains("\"command\": \"run-all-tests\"");
    }

    @Test
    void specDraftPromptDeclaresEightSectionStructure() {
        // The drafting prompt must enumerate the eight Part 1 sections + Part 2
        // by title so the agent produces the expected, human-reviewable structure
        // (Context / Approach / Architecture / Technical Decisions / Caveats /
        // Expected Changed Files / Testing Strategy / Manual Operations).
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var draftNode = nodes.stream()
                .filter(n -> "draft_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var draftDef = nodeDefRepo.findById(draftNode.getNodeDefinitionId()).orElseThrow();

        assertThat(draftDef.getPromptTemplate())
                .contains("## 1. Context")
                .contains("## 2. Approach")
                .contains("## 3. Architecture")
                .contains("## 4. Technical Decisions")
                .contains("## 5. Caveats")
                .contains("## 6. Expected Changed Files")
                .contains("## 7. Testing Strategy")
                .contains("## 8. Manual Operations")
                .contains("Part 2: Implementation Plan")
                .as("The runtime sequence diagram lives inside Architecture, not in its own section")
                .contains("### 3.x Runtime Flow")
                .contains("sequenceDiagram")
                .doesNotContain("Flow Diagrams")
                .as("Diagram fence guidance must be present so the artifact viewer can render mermaid")
                .contains("```mermaid");
    }

    @Test
    void specReviewPromptHasFormatConformanceCheck() {
        // Spec Review must explicitly enforce the new Part 1 structure, including
        // cross-repo Architecture (not per-repo), per-repo Expected Changed Files,
        // mermaid-fenced diagrams, and Caveat blocks with Disposition tags.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var specReviewNode = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var specReviewDef =
                nodeDefRepo.findById(specReviewNode.getNodeDefinitionId()).orElseThrow();

        assertThat(specReviewDef.getPromptTemplate())
                .contains("Format conformance")
                .contains("Caveat hygiene")
                .contains("Decision soundness")
                .contains("Before and after");
    }

    @Test
    void implementPromptDistinguishesPart1AndPart2() {
        // Implement must understand Part 1 is context (read first) and Part 2 is
        // the actionable plan (execute step by step).
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var implementNode = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();

        assertThat(implementDef.getPromptTemplate())
                .contains("Part 1 (Specification")
                .contains("Part 2 (Implementation Plan)")
                .contains("EXECUTE Part 2 step by step");
    }

    @Test
    void implementPromptSurfacesManualOperationsAndCaveats() {
        // v35: PR creation moved from the retired Push & Create PR node
        // into Implement itself, so Implement's own "Opening and updating pull
        // requests" section must carry the same PR-body content rules that node used
        // to own — copy Manual Operations into PR bodies, list Caveats, and
        // flag any unresolved "Needs human decision" caveats.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var implementNode = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();

        assertThat(implementDef.getPromptTemplate().replaceAll("\\s+", " "))
                .as("Implement must have access to the spec content to build PR bodies from it")
                .contains("{input.draft_spec_and_plan.result}")
                .as("PR body must surface operator actions and open decisions under one clearly-labelled heading")
                .contains("## You must")
                .as("PR body must surface Caveats")
                .contains("<details><summary>Known limitations (N)</summary>")
                .as("PR body must conditionally surface any unresolved 'Needs human decision' caveats")
                .contains("for each Caveat still tagged \"Needs human decision\": restate the open question")
                .contains("merging implies accepting the default behavior");
    }

    @Test
    void implementPromptEnforcesRepositoryVisibilityIsolation() {
        // v35 regression guard, carried over from the retired Push & Create PR node's
        // own v26 guard: PR text must never be written before a repo's visibility is
        // resolved, unknown visibility must fail safe to PUBLIC (never to private), and
        // a PUBLIC repo's PR may only link/name other PUBLIC repos' PRs — an empty
        // companion section is omitted, never narrated with a "none" note that would
        // itself disclose that companions were withheld.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var implementNode = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var prompt = nodeDefRepo
                .findById(implementNode.getNodeDefinitionId())
                .orElseThrow()
                .getPromptTemplate();

        assertThat(prompt)
                .as("the agent cannot filter by visibility it never resolved")
                .contains("gh repo view <owner/repo> --json visibility")
                .as("visibility must be resolved before any PR text is written")
                .contains("Resolve the repo's visibility FIRST")
                // Asserted as separate fragments: the prompt is a Java text block, so the
                // sentence wraps and no single-line literal spans it.
                .as("unknown visibility must fail safe to public, never to private")
                .contains("if the command fails or the answer is unclear")
                .contains("(fail-safe)");

        assertThat(prompt)
                .as("a public PR may only link other public PRs — a URL alone discloses a private repo")
                .contains("list ONLY the other PRs opened this pass")
                .as("an empty companion section must be omitted, not narrated — a 'none'"
                        + " note discloses that companions were withheld")
                .contains("Do NOT write \"none\"")
                .as("Manual Operations must be scoped and generalized for a public repo, not copied verbatim")
                .contains("include ONLY the operations, decisions and Caveats that apply");
    }

    @Test
    void codeReviewPromptKeepsPullRequestsCurrentAndOnlyLinksOneDirectionally() {
        // v35: Code Review refreshes PRs Implement (or an earlier
        // Code Review pass) already opened, and opens a fallback PR itself for a repo
        // nobody has touched yet — but must NOT edit an already-open sibling PR to add
        // a backlink to a new one it just opened.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var codeReviewNode = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var prompt = nodeDefRepo
                .findById(codeReviewNode.getNodeDefinitionId())
                .orElseThrow()
                .getPromptTemplate();

        assertThat(prompt)
                .as(
                        "Code Review must build the known-PRs set from both Implement's and its own prior pass's pr_urls.txt")
                .contains("Build the known-PRs set first")
                .as("Code Review must re-run register-pr to refresh an already-known PR after pushing to it")
                .contains("re-run `register-pr` to refresh ChorusKube's own")
                .as(
                        "the one-directional-only rule must be explicit so a fresh PR is never backlinked from an older one")
                .contains("One-directional only")
                .contains("do NOT `gh pr edit` the earlier,");
    }

    @Test
    void implementPromptHasNoRoutingDecisionBlock() {
        // v24 inverts v23's regression guard: in v24, Implement has a single
        // unconditional outbound edge to Code Review, so the prompt must NOT
        // ask the agent to call report-result with `test` or `request_test_bypass`.
        // The api-server auto-sets decision="no_decision" for unconditional exits.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var implementNode = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();
        var prompt = implementDef.getPromptTemplate();

        assertThat(prompt)
                .as("v24 Implement prompt must NOT ask for the legacy routing decisions")
                .doesNotContain("report-result test")
                .doesNotContain("report-result request_test_bypass")
                .doesNotContain("## Routing Decision");
        // v35: the dedicated Push & Create PR node is retired — Implement now owns PR
        // creation itself (in the later "Opening and updating pull requests" section), but
        // the original v16/v23 guardrail this regression-guards is preserved unchanged: the
        // per-repo implementation work must still never call `gh pr create` itself.
        assertThat(prompt)
                .as("v35 Implement prompt must still forbid PR creation during per-repo implementation")
                .contains("Do NOT run `gh pr create`");
    }

    @Test
    void reviewNodeDefinitionPromptsHaveWhenToEscalateSectionAndNoNeedHumanDecisionVocabulary() {
        // Regression guard, updated for v37: escalation moved from graph edges
        // (need_human_decision:*) to the Supervisor's out-of-band `escalate` decision. Both
        // self-iterating review prompts must still check {review_history} for conflicts before
        // finalizing, but the trigger for escalating is now a short "When to escalate" section,
        // not a need_human_decision:* decision-tree branch or a routable edge condition. Neither
        // prompt should reference that retired vocabulary, nor the older retired cap/epoch one.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var specReviewNode = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var specReviewPrompt = nodeDefRepo
                .findById(specReviewNode.getNodeDefinitionId())
                .orElseThrow()
                .getPromptTemplate();

        var codeReviewNode = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReviewPrompt = nodeDefRepo
                .findById(codeReviewNode.getNodeDefinitionId())
                .orElseThrow()
                .getPromptTemplate();

        assertThat(specReviewPrompt)
                .contains("## Review History & Conflict Check")
                .contains("## When to escalate")
                .contains("review_conflict")
                .doesNotContain("need_human_decision")
                .doesNotContain("iteration_in_epoch");

        assertThat(codeReviewPrompt)
                .contains("## Review History & Conflict Check")
                .contains("## When to escalate")
                .contains("review_conflict")
                .doesNotContain("need_human_decision")
                .doesNotContain("iteration_in_epoch");
    }

    @Test
    void currentVersionIsSeeded() {
        // Rolling version tripwire: rewrite it and bump the literal whenever CURRENT_VERSION
        // changes, so a template edit that forgets the bump cannot ship silently.
        assertThat(BaseFeatureDevSeeder.CURRENT_VERSION).isEqualTo(59);
        assertThat(templateRepo.findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, 59))
                .isPresent();
        for (String gate : List.of("approve_spec_and_plan", "final_approval", "supervisor")) {
            assertThat(timeoutSecondsFor(gate)).as(gate).isEqualTo(604800);
        }
    }

    @Test
    void approvalGatesDeclareDriftRecheck() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var approveSpec = nodes.stream()
                .filter(n -> "approve_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        assertThat(approveSpec.getConfigOverrides())
                .contains("\"loop_group\"")
                .contains("\"drift_recheck\": {\"route\": \"rereview\", \"stamp\": \"always\"}");
        assertThat(finalApproval.getConfigOverrides())
                .contains("\"loop_group\"")
                .contains("\"merge_pull_requests\": \"squash\"")
                .contains("\"drift_recheck\": {\"route\": \"rereview\", \"stamp\": \"always\"}");
    }

    @Test
    void finalApprovalDeclaresMergePullRequestsSquash() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var finalApproval = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        assertThat(finalApproval.getConfigOverrides()).contains("\"merge_pull_requests\": \"squash\"");
    }

    @Test
    void implementPromptNoLongerTellsAgentsAHumanMerges() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var implementNode = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();
        var prompt = implementDef.getPromptTemplate();

        assertThat(prompt)
                .contains("approving Final Approval merges every")
                .contains("registered PR, so a PR you do not register is never merged.")
                .doesNotContain("a human will review and merge");
    }

    @Test
    void finalApprovalDeclaresRoadmapExtensionMaterializeAndOptionalProposalInput() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var finalApproval = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        // jsonb round-trips through Postgres's own canonical formatting (a space after each colon),
        // not the literal bytes the seeder wrote — assertions match that shape.
        assertThat(finalApproval.getConfigOverrides()).contains("\"materialize\": \"roadmap_extension\"");
        assertThat(finalApproval.getRequiredInputArtifacts())
                .contains("\"template_node_label\": \"implement\"")
                .contains("\"roadmap_candidates.json\"")
                .contains("\"required\": false");
    }

    @Test
    void implementDeclaresOptionalRoadmapOutputAndOptionalSelfInput() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var implementNode = templateNodeRepo.findByGraphTemplateId(template.getId()).stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();

        assertThat(implementDef.getOutputSpec())
                .contains("\"roadmap_candidates.json\"")
                .contains("\"required\": false");
        assertThat(implementNode.getRequiredInputArtifacts())
                .contains("\"template_node_label\": \"implement\"")
                .contains("\"roadmap_candidates.json\"");
    }

    private static boolean declares(String requiredInputArtifacts, String label, String artifact) throws Exception {
        for (JsonNode group : new ObjectMapper().readTree(requiredInputArtifacts)) {
            if (!label.equals(group.path("template_node_label").asText())) {
                continue;
            }
            for (JsonNode a : group.path("artifacts")) {
                if (artifact.equals(a.path("name").asText())) {
                    return true;
                }
            }
        }
        return false;
    }

    @Test
    void codeReviewReadsImplementsProposalAndFinalApprovalReadsBothCopies() throws Exception {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());
        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var finalApproval = nodes.stream()
                .filter(n -> "final_approval".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReviewDef =
                nodeDefRepo.findById(codeReview.getNodeDefinitionId()).orElseThrow();

        assertThat(codeReviewDef.getOutputSpec()).contains("\"roadmap_candidates.json\"");
        assertThat(declares(codeReview.getRequiredInputArtifacts(), "implement", "roadmap_candidates.json"))
                .isTrue();
        // Both producers are declared, so the gate can take whichever wrote last.
        assertThat(declares(finalApproval.getRequiredInputArtifacts(), "implement", "roadmap_candidates.json"))
                .isTrue();
        assertThat(declares(finalApproval.getRequiredInputArtifacts(), "code_review", "roadmap_candidates.json"))
                .isTrue();
    }

    @Test
    void nodeAndEdgeCountsAtV59() {
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        assertThat(templateNodeRepo.findByGraphTemplateId(template.getId())).hasSize(9);
        var edges = edgeRepo.findByGraphTemplateId(template.getId());
        assertThat(edges).hasSize(24).allSatisfy(e -> assertThat(e.getKind()).isNotNull());
        assertThat(edges.stream().filter(e -> e.getKind() == EdgeKind.escalate)).hasSize(4);
        assertThat(edges.stream().filter(e -> e.getKind() == EdgeKind.re_route)).hasSize(7);
        assertThat(edges.stream().filter(e -> e.getKind() == EdgeKind.end)).hasSize(1);
        assertThat(edges.stream().filter(e -> e.getKind() == EdgeKind.send_back))
                .hasSize(6);
        assertThat(edges.stream().filter(e -> e.getKind() == EdgeKind.forward)).hasSize(6);
    }

    @Test
    void draftSpecAndPlanAndImplementCarryStaticModelAndExpectedEffort() {
        // Draft Spec & Plan: static deep-tier model, xhigh effort (research node). Implement:
        // static fast-tier model, downshifted to "high" effort from the pre-v36 "xhigh".
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var draftNode = nodes.stream()
                .filter(n -> "draft_spec_and_plan".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var draftDef = nodeDefRepo.findById(draftNode.getNodeDefinitionId()).orElseThrow();
        assertThat(draftDef.getModel()).isEqualTo(ModelTiers.DEEP);
        assertThat(draftNode.getConfigOverrides()).contains("\"effort\": \"xhigh\"");

        var implementNode = nodes.stream()
                .filter(n -> "implement".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var implementDef =
                nodeDefRepo.findById(implementNode.getNodeDefinitionId()).orElseThrow();
        assertThat(implementDef.getModel()).isEqualTo(ModelTiers.FAST);
        assertThat(implementNode.getConfigOverrides())
                .contains("\"effort\": \"high\"")
                .doesNotContain("\"effort\": \"xhigh\"");
    }

    @Test
    void specReviewAndCodeReviewCarryIterationAwareModelEffortKeys() {
        // spec_review/code_review no longer carry a static flat `effort` —
        // both iteration bands are declared via the four new config_overrides keys, read
        // by the orchestrator's dag_executor.go keyed on tracker.reviewPass.
        var template = templateRepo
                .findByGraphIdAndVersion(GraphIds.FEATURE_DEVELOPMENT, BaseFeatureDevSeeder.CURRENT_VERSION)
                .orElseThrow();
        var nodes = templateNodeRepo.findByGraphTemplateId(template.getId());

        var specReview = nodes.stream()
                .filter(n -> "spec_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();
        var codeReview = nodes.stream()
                .filter(n -> "code_review".equals(n.getLabel()))
                .findFirst()
                .orElseThrow();

        for (var node : List.of(specReview, codeReview)) {
            assertThat(node.getConfigOverrides())
                    .as("%s config_overrides", node.getLabel())
                    .contains("\"model_first_iteration\": \"" + ModelTiers.DEEP + "\"")
                    .contains("\"effort_first_iteration\": \"xhigh\"")
                    .contains("\"model_subsequent_iteration\": \"" + ModelTiers.FAST + "\"")
                    .contains("\"effort_subsequent_iteration\": \"high\"");
        }
        // Neither node declares a static flat `effort` key anymore — the iteration-aware
        // keys fully replace it (the "remove any static effort key" instruction).
        assertThat(specReview.getConfigOverrides()).doesNotContain("\"effort\":");
        assertThat(codeReview.getConfigOverrides()).doesNotContain("\"effort\":");
    }
}
