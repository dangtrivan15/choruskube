package com.choruskube.core.config;

import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.StoryRunConfig;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * The Story Run graph, shared by {@link BaseStoryRunSeeder} and the e2e mock copy so the graph
 * the e2e suite exercises cannot drift from the one users run.
 */
public final class StoryRunGraph {

    public static final String PLAN = "plan";
    public static final String APPROVE_PLAN = "approve_plan";
    public static final String BUILD = "build";
    public static final String REVIEW = "review";
    public static final String TEST = "test";
    public static final String FINAL_APPROVAL = "final_approval";
    public static final String SUPERVISOR = "supervisor";
    public static final String END = "end";

    public static final String READY = "ready";
    public static final String APPROVED = "approved";
    public static final String REDRAFT = "redraft";
    public static final String BLOCKED = "blocked";
    public static final String BUILT = "built";
    public static final String REPLAN = "replan";
    public static final String REVISED = "revised";
    public static final String PASSED = "passed";
    public static final String FAILED = "failed";
    public static final String REREVIEW = "rereview";

    /** The labels an extra config may name; End is the writer's own and takes none. */
    private static final Set<String> LABELS =
            Set.of(PLAN, APPROVE_PLAN, BUILD, REVIEW, TEST, FINAL_APPROVAL, SUPERVISOR);

    private static final String PLAN_OUTPUTS = "{\"files\":["
            + "{\"name\":\"plan.md\",\"required\":true,\"description\":\"The Story's approach and its Tasks in build order, for the human who approves it\"},"
            + "{\"name\":\"story_tasks.json\",\"required\":true,\"description\":\"The existing Tasks the plan keeps, and those it drops with each one's reason\"},"
            + "{\"name\":\"roadmap_candidates.json\",\"required\":false,\"description\":\"New Tasks and other roadmap changes for Approve Plan (only when something is proposed)\"},"
            + "{\"name\":\"maps.json\",\"required\":false,\"description\":\"Each repo's architecture map before and after the plan, with a note per change (only when the plan changes a repo's map)\"}]}";

    private static final String BUILD_OUTPUTS = "{\"files\":["
            + "{\"name\":\"summary.md\",\"required\":true,\"description\":\"Per repo, what changed and each Task with its commit\"},"
            + "{\"name\":\"roadmap_candidates.json\",\"required\":false,\"description\":\"Proposed roadmap extension for Final Approval (only when work outside the Story is proposed)\"}]}";

    private static final String REVIEW_OUTPUTS = "{\"files\":["
            + "{\"name\":\"review.md\",\"required\":true,\"description\":\"Review findings per repo, including Reasoning for fixes\"},"
            + "{\"name\":\"roadmap_candidates.json\",\"required\":false,\"description\":\"Reviewed roadmap proposal for Final Approval (only when one exists)\"}]}";

    private static final String PLAN_CONFIG =
            "{\"loop_group\": \"story-plan\", \"effort\": \"xhigh\", \"repo_sessions\": \"true\"}";

    private static final String APPROVE_PLAN_CONFIG = "{\"loop_group\": \"story-plan\", "
            + "\"materialize\": \"roadmap_extension\", "
            + "\"" + StoryRunConfig.TASK_SET_KEY + "\": \"" + StoryRunConfig.SEED + "\"}";

    private static final String BUILD_CONFIG = "{\"loop_group\": \"story-build\", \"needs_branch\": \"true\", "
            + "\"needs_pr\": \"true\", \"effort\": \"high\", \"repo_sessions\": \"true\", \"max_turns\": \"400\", "
            + "\"" + StoryRunConfig.TASK_CHECK_KEY + "\": true, "
            + "\"" + StoryRunConfig.MAX_PARALLEL_TASKS_KEY + "\": 3}";

    private static final String REVIEW_CONFIG = "{\"loop_group\": \"story-build\", \"needs_branch\": \"true\", "
            + "\"needs_pr\": \"true\", "
            + "\"model_first_iteration\": \"" + ModelTiers.DEEP + "\", "
            + "\"effort_first_iteration\": \"xhigh\", "
            + "\"model_subsequent_iteration\": \"" + ModelTiers.FAST + "\", "
            + "\"effort_subsequent_iteration\": \"high\", "
            + "\"repo_sessions\": \"true\"}";

    private static final String TEST_CONFIG = "{\"loop_group\": \"story-build\", \"needs_branch\": \"true\", "
            + "\"command\": \"run-all-tests\", "
            + "\"" + StoryRunConfig.COMMIT_CHECK_KEY + "\": true}";

    private static final String FINAL_APPROVAL_CONFIG = "{\"loop_group\": \"story-build\", "
            + "\"materialize\": \"roadmap_extension\", "
            + "\"merge_pull_requests\": \"squash\", "
            + "\"drift_recheck\": {\"route\": \"rereview\", \"stamp\": \"always\"}}";

    private static final String SUPERVISOR_CONFIG = "{\"routing_hub\": true}";

    // The self-references resolve to the previous iteration's outputs, which is how a re-plan
    // builds on the plan it replaces instead of starting over.
    private static final String PLAN_INPUTS = "["
            + "{\"template_node_label\":\"" + PLAN + "\",\"artifacts\":["
            + "{\"name\":\"plan.md\",\"description\":\"Prior iteration's plan (only present if iteration > 1)\",\"required\":false},"
            + "{\"name\":\"story_tasks.json\",\"description\":\"Prior iteration's kept and dropped Tasks (only present if iteration > 1)\",\"required\":false},"
            + "{\"name\":\"maps.json\",\"description\":\"Prior iteration's architecture maps (only present if it wrote any)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + BUILD + "\",\"artifacts\":["
            + "{\"name\":\"summary.md\",\"description\":\"What Build did and, after a replan, why it asked for a new plan (only present once Build has run)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + REVIEW + "\",\"artifacts\":["
            + "{\"name\":\"review.md\",\"description\":\"Review's findings and, after a replan, why it asked for a new plan (only present once Review has run)\",\"required\":false}]}]";

    private static final String APPROVE_PLAN_INPUTS = "["
            + "{\"template_node_label\":\"" + PLAN + "\",\"artifacts\":["
            + "{\"name\":\"plan.md\",\"description\":\"The plan to approve\",\"required\":true},"
            + "{\"name\":\"story_tasks.json\",\"description\":\"The existing Tasks the plan keeps and drops; approval deletes the dropped ones\",\"required\":true},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Proposed new Tasks and roadmap changes (optional)\",\"required\":false},"
            + "{\"name\":\"maps.json\",\"description\":\"The architecture maps the approver walks (optional)\",\"required\":false}]}]";

    private static final String BUILD_INPUTS = "["
            + "{\"template_node_label\":\"" + PLAN + "\",\"artifacts\":["
            + "{\"name\":\"plan.md\",\"description\":\"The approved plan\",\"required\":true},"
            + "{\"name\":\"story_tasks.json\",\"description\":\"The existing Tasks the approved plan keeps and drops\",\"required\":true},"
            + "{\"name\":\"maps.json\",\"description\":\"The map change to apply on each repo's story branch (optional)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + BUILD + "\",\"artifacts\":["
            + "{\"name\":\"summary.md\",\"description\":\"Prior pass's summary (only present if iteration > 1)\",\"required\":false},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Prior pass's roadmap proposal (only present if one was proposed)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + REVIEW + "\",\"artifacts\":["
            + "{\"name\":\"review.md\",\"description\":\"Why Review sent the Story back (only present once Review has run)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + TEST + "\",\"artifacts\":["
            + "{\"name\":\"test_report.md\",\"description\":\"The failure Test sent back (only present once Test has run)\",\"required\":false},"
            + "{\"name\":\"test_output.txt\",\"description\":\"Test's raw output (only present once Test has run)\",\"required\":false}]}]";

    // Build's proposal is read so Review can rebuild and re-install it; Final Approval takes
    // whichever of the two copies was written last.
    private static final String REVIEW_INPUTS = "["
            + "{\"template_node_label\":\"" + PLAN + "\",\"artifacts\":["
            + "{\"name\":\"plan.md\",\"description\":\"The approved plan\",\"required\":true}]},"
            + "{\"template_node_label\":\"" + BUILD + "\",\"artifacts\":["
            + "{\"name\":\"summary.md\",\"description\":\"What Build did, per repo and per Task\",\"required\":true},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Build's latest roadmap proposal (only present if one was proposed)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + REVIEW + "\",\"artifacts\":["
            + "{\"name\":\"review.md\",\"description\":\"Prior iteration's review notes including Reasoning for fixes (only present if iteration > 1)\",\"required\":false},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Prior iteration's roadmap proposal (only present if one was installed)\",\"required\":false}]}]";

    private static final String FINAL_APPROVAL_INPUTS = "["
            + "{\"template_node_label\":\"" + BUILD + "\",\"artifacts\":["
            + "{\"name\":\"summary.md\",\"description\":\"What Build delivered, per repo and per Task\",\"required\":true},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Proposed roadmap extension (optional)\",\"required\":false}]},"
            + "{\"template_node_label\":\"" + REVIEW + "\",\"artifacts\":["
            + "{\"name\":\"review.md\",\"description\":\"Review findings for the whole Story\",\"required\":true},"
            + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Reviewed roadmap proposal (optional; the newer of this and Build's copy is used)\",\"required\":false}]}]";

    private StoryRunGraph() {}

    /** Each extra config replaces that label's top-level keys of the same name; nested objects are replaced whole. */
    public static void seed(TemplateWriter w, GraphTemplate t, Map<String, String> extraConfigByLabel) {
        Set<String> unknown = new TreeSet<>(extraConfigByLabel.keySet());
        unknown.removeAll(LABELS);
        if (!unknown.isEmpty()) {
            throw new IllegalArgumentException("Story Run has no node labelled " + unknown);
        }

        NodeDefinition planDef = w.nodeDef(
                "Plan Story", ExecutorType.ai, StoryRunPrompts.PLAN_PROMPT, 3600, ModelTiers.DEEP, PLAN_OUTPUTS);
        NodeDefinition approvePlanDef =
                w.nodeDef("Approve Plan", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds(), null, null);
        NodeDefinition buildDef = w.nodeDef(
                "Build Story", ExecutorType.ai, StoryRunPrompts.BUILD_PROMPT, 43200, ModelTiers.FAST, BUILD_OUTPUTS);
        NodeDefinition reviewDef =
                w.nodeDef("Review Story", ExecutorType.ai, StoryRunPrompts.REVIEW_PROMPT, 10800, null, REVIEW_OUTPUTS);
        NodeDefinition testDef = w.nodeDef("Test Story", ExecutorType.script, null, 7200, null, null);
        NodeDefinition finalApprovalDef = w.nodeDef(
                "Final Approval", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds(), null, null);
        NodeDefinition supervisorDef =
                w.nodeDef("Supervisor", ExecutorType.human, null, ExecutorType.human.maxTimeoutSeconds(), null, null);

        TemplateNode plan = w.node(t, planDef, PLAN, true, config(PLAN, PLAN_CONFIG, extraConfigByLabel), PLAN_INPUTS);
        TemplateNode approvePlan = w.node(
                t,
                approvePlanDef,
                APPROVE_PLAN,
                false,
                config(APPROVE_PLAN, APPROVE_PLAN_CONFIG, extraConfigByLabel),
                APPROVE_PLAN_INPUTS);
        TemplateNode build =
                w.node(t, buildDef, BUILD, false, config(BUILD, BUILD_CONFIG, extraConfigByLabel), BUILD_INPUTS);
        TemplateNode review =
                w.node(t, reviewDef, REVIEW, false, config(REVIEW, REVIEW_CONFIG, extraConfigByLabel), REVIEW_INPUTS);
        TemplateNode test = w.node(t, testDef, TEST, false, config(TEST, TEST_CONFIG, extraConfigByLabel), null);
        TemplateNode finalApproval = w.node(
                t,
                finalApprovalDef,
                FINAL_APPROVAL,
                false,
                config(FINAL_APPROVAL, FINAL_APPROVAL_CONFIG, extraConfigByLabel),
                FINAL_APPROVAL_INPUTS);
        w.node(t, supervisorDef, SUPERVISOR, false, config(SUPERVISOR, SUPERVISOR_CONFIG, extraConfigByLabel), null);

        TemplateNode end = w.end(t);

        w.edge(t, plan, approvePlan, READY, EdgeKind.forward);
        w.edge(t, approvePlan, build, APPROVED, EdgeKind.forward);
        w.edge(t, approvePlan, plan, REDRAFT, EdgeKind.send_back);
        w.edge(t, approvePlan, end, BLOCKED, EdgeKind.end);
        w.edge(t, build, review, BUILT, EdgeKind.forward);
        w.edge(t, build, plan, REPLAN, EdgeKind.send_back);
        w.edge(t, build, end, BLOCKED, EdgeKind.end);
        w.edge(t, review, test, APPROVED, EdgeKind.forward);
        w.edge(t, review, review, REVISED, EdgeKind.send_back);
        w.edge(t, review, plan, REPLAN, EdgeKind.send_back);
        w.edge(t, test, finalApproval, PASSED, EdgeKind.forward);
        w.edge(t, test, build, FAILED, EdgeKind.send_back);
        w.edge(t, finalApproval, end, APPROVED, EdgeKind.end);
        w.edge(t, finalApproval, review, REREVIEW, EdgeKind.send_back);
    }

    private static String config(String label, String base, Map<String, String> extraConfigByLabel) {
        return TemplateWriter.mergeConfig(base, extraConfigByLabel.get(label));
    }
}
