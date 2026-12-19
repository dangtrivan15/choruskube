package com.choruskube.core.config.e2e;

import com.choruskube.core.config.BaseStoryDesignSeeder;
import com.choruskube.core.config.BaseStoryRunSeeder;
import com.choruskube.core.config.BaseTaskDeliverySeeder;
import com.choruskube.core.config.StoryDesignGraph;
import com.choruskube.core.config.StoryRunGraph;
import com.choruskube.core.config.TaskDeliveryGraph;
import com.choruskube.core.config.TemplateWriter;
import com.choruskube.core.dto.RepoGroupRequest;
import com.choruskube.core.model.GitRepo;
import com.choruskube.core.model.GraphTemplate;
import com.choruskube.core.model.NodeDefinition;
import com.choruskube.core.model.TemplateNode;
import com.choruskube.core.model.enums.EdgeKind;
import com.choruskube.core.model.enums.ExecutorType;
import com.choruskube.core.repository.GitRepoRepository;
import com.choruskube.core.repository.GraphTemplateRepository;
import com.choruskube.core.repository.NodeDefinitionRepository;
import com.choruskube.core.repository.TemplateEdgeRepository;
import com.choruskube.core.repository.TemplateNodeRepository;
import com.choruskube.core.service.RepoGroupService;
import com.choruskube.core.util.RepoNameUtil;
import java.util.Map;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.context.annotation.Profile;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

/**
 * Seeds mock node definitions and E2E test graph templates when the "e2e" profile is active.
 *
 * <p>This replaces the shell-based {@code e2e/setup-test-data.sh} template provisioning that
 * previously called the now-removed mutation endpoints on GraphTemplateController.
 *
 * <p>Templates seeded: linear pipeline, parallel fan-out, human gate, conditional routing,
 * retry loop. Each uses mock node definitions with configurable commands.
 *
 * <p>Every agent node runs the mock agent as a script node, so E2E launches no real Claude Code;
 * the one exception is the AI node of e2e-claude-via-worker.
 */
@Component
@Profile("e2e")
@Order(10)
public class E2eTestDataSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(E2eTestDataSeeder.class);

    private static final String GRAPH_ID_LINEAR = "e2e-linear-pipeline";
    private static final String GRAPH_ID_PARALLEL = "e2e-parallel-fanout";
    private static final String GRAPH_ID_GATE = "e2e-human-gate";
    private static final String GRAPH_ID_CONDITIONAL = "e2e-conditional-routing";
    private static final String GRAPH_ID_RETRY = "e2e-retry-loop";
    private static final String GRAPH_ID_MULTI_REPO = "e2e-multi-repo-pipeline";
    private static final String GRAPH_ID_DIND = "e2e-dind-isolation";
    private static final String GRAPH_ID_CLAUDE_VIA_WORKER = "e2e-claude-via-worker";
    private static final String GRAPH_ID_QUOTA_PARK = "e2e-quota-park";
    // failure_pipeline: a single entrypoint node that deterministically exits 1, so the
    // run + node both reach "failed" — exercises failure-status rendering (failure-handling.spec.ts).
    private static final String GRAPH_ID_FAILURE = "e2e-failure-pipeline";
    // spec_and_plan_gate: a v23 spec gate whose outgoing edges (approved/rereview/redraft)
    // drive the three-button decision UI (human-gates.spec.ts v23 case).
    private static final String GRAPH_ID_SPEC_GATE = "e2e-spec-and-plan-gate";
    // review_conflict_gate: exercises self-detected review-conflict escalation (script node
    // self-escalates via need_human_decision:review_conflict after a fixed number of
    // iterations) and human escalation gate with rereview back-edge
    // (self-detected-review-conflict feature).
    private static final String GRAPH_ID_REVIEW_CONFLICT_GATE = "e2e-review-conflict-gate";
    // roadmap_candidate_gate: mirrors BaseRoadmapProvisionerSeeder's production shape
    // (analyzer -> materializing human gate whose approval ends the run) using a script node
    // in place of the real AI analyzer, so roadmap-candidate-gate.spec.ts can exercise the
    // structured candidate-breakdown gate without a live Claude call.
    private static final String GRAPH_ID_ROADMAP_CANDIDATE_GATE = "e2e-roadmap-candidate-gate";
    // many_artifacts: single-node template whose entrypoint writes 40 small output files
    // via mock-agent.sh's "many_artifacts" scenario, for artifact-viewer-layout.spec.ts's
    // "content pane collapses when a node has many files" regression coverage.
    private static final String GRAPH_ID_MANY_ARTIFACTS = "e2e-many-artifacts";
    // supervisor_node: a single script entrypoint plus a human node declaring
    // config_overrides.routing_hub — the Supervisor. No AI node escalates to it, so this template's
    // own run never dispatches it; supervisor-node.spec.ts asserts the DAG renders it (pending,
    // laid out beside the flow, its edges drawn once it is selected) from the graph snapshot alone,
    // before it has ever run.
    private static final String GRAPH_ID_SUPERVISOR = "e2e-supervisor-node";
    // check_prs_gate: a multi-repo template whose entrypoint runs mock-agent.sh's
    // "check_prs_gate" scenario (Part 2's E2E coverage note) — one repo is left unchanged but
    // pushed at parity with its default branch (branch_adds_commits's `ahead == 0` exemption),
    // the other gets a marker commit + a registered PR — then a human gate stands in for Final
    // Approval, so pull-request-links-multi-repo.spec.ts can drive an approved multi-repo run
    // end to end and assert the UI shows a PR link only for the changed repo.
    private static final String GRAPH_ID_CHECK_PRS_GATE = "e2e-check-prs-gate";
    // roadmap_imperative_links: single-node template whose entrypoint runs mock-agent.sh's
    // "roadmap_imperative_links" scenario — the imperative-agent counterpart to
    // GRAPH_ID_ROADMAP_CANDIDATE_GATE above: create-task --priority,
    // create-dependency, and create-milestone (plus update-proposal --milestone-id) called
    // live against the API server, giving the "E2E (imperative)" case in the roadmap
    // dependencies/priorities/milestones feature's testing strategy a template to start a
    // run against — no template exercised that write surface before this one.
    private static final String GRAPH_ID_ROADMAP_IMPERATIVE_LINKS = "e2e-roadmap-imperative-links";
    // roadmap_extension_gate: mirrors Feature Development's v43 Final Approval roadmap
    // configuration (materialize: roadmap_extension) with a mock producer in place of Implement,
    // so roadmap-extension-gate.spec.ts can drive the anchor/extension/new-Epic flows without a
    // live Claude call. The anchor Epic is a run input (anchor_epic_id), not guessed by the mock,
    // so parallel workers never collide over which Epic a given run extends.
    private static final String GRAPH_ID_ROADMAP_EXTENSION_GATE = "e2e-roadmap-extension-gate";
    // merge_on_approval / merge_on_approval_blocked: mirror Feature Development v45's Final
    // Approval merge_pull_requests: squash configuration, driven through a mock PR-registering
    // producer instead of real agent work, so merge-on-final-approval.spec.ts can drive the
    // happy/idempotent and refused merge paths end to end against the WireMock PR stubs without a
    // live Claude call. "blocked" registers the fixture PR number WireMock always refuses (7405);
    // the happy-path template registers 7001, which WireMock always merges for mock-repo.
    private static final String GRAPH_ID_MERGE_ON_APPROVAL = "e2e-merge-on-approval";
    private static final String GRAPH_ID_MERGE_ON_APPROVAL_BLOCKED = "e2e-merge-on-approval-blocked";

    // drift_recheck: a stale approval is held, re-checked and re-applied — drift-recheck-at-approval.spec.ts.
    private static final String GRAPH_ID_DRIFT_RECHECK = "e2e-drift-recheck";

    // Warm agent pods (agent-session.spec.ts): every agent node runs mock-agent.sh's session_probe.
    private static final String GRAPH_ID_SESSION_REUSE = "e2e-session-reuse";
    private static final String GRAPH_ID_SESSION_PARALLEL = "e2e-session-parallel";
    private static final String GRAPH_ID_SESSION_IDLE = "e2e-session-idle";
    private static final String GRAPH_ID_SESSION_UNEVEN = "e2e-session-uneven";
    private static final String GRAPH_ID_BLOCKED_END = "e2e-blocked-end";
    private static final String GRAPH_ID_SUPERVISOR_ROUTE = "e2e-supervisor-route";
    private static final String GRAPH_ID_SUPERVISOR_WITHDRAWN = "e2e-supervisor-withdrawn";
    private static final String GRAPH_ID_SESSION_HOLD = "e2e-session-hold";

    // run() early-returns when a template at the current VERSION already exists, so an edit
    // without a bump is a no-op against any environment whose database survived the
    // previous boot.
    static final int VERSION = 18;

    private static final String E2E_REPO_URL = "https://github.com/e2e-test/mock-repo";
    private static final String E2E_SECONDARY_REPO_URL = "https://github.com/e2e-test/mock-frontend";
    private static final String E2E_CLAUDE_REPO_URL = "https://github.com/e2e-test/claude-repo";
    private static final String E2E_DIND_REPO_URL = "https://github.com/e2e-test/dind-repo";

    private final GraphTemplateRepository templateRepo;
    private final NodeDefinitionRepository nodeDefRepo;
    private final GitRepoRepository gitRepoRepo;
    private final RepoGroupService repoGroupService;
    private final TemplateWriter writer;

    @Value("${E2E_AGENT_IMAGE}")
    private String agentImage;

    @Value("${E2E_MOCK_SCRIPT_PATH:/workspace/repo/scripts/mock-agent.sh}")
    private String mockScriptPath;

    public E2eTestDataSeeder(
            GraphTemplateRepository templateRepo,
            NodeDefinitionRepository nodeDefRepo,
            TemplateNodeRepository templateNodeRepo,
            TemplateEdgeRepository edgeRepo,
            GitRepoRepository gitRepoRepo,
            RepoGroupService repoGroupService) {
        this.templateRepo = templateRepo;
        this.nodeDefRepo = nodeDefRepo;
        this.gitRepoRepo = gitRepoRepo;
        this.repoGroupService = repoGroupService;
        this.writer = new TemplateWriter(templateRepo, nodeDefRepo, templateNodeRepo, edgeRepo);
    }

    @Override
    @Transactional
    public void run(ApplicationArguments args) {
        if (templateRepo.findByGraphIdAndVersion(GRAPH_ID_LINEAR, VERSION).isPresent()) {
            log.info("E2eTestDataSeeder: E2E templates already exist — skipping seed");
            return;
        }

        log.info("E2eTestDataSeeder: seeding E2E test data (agentImage={}, mockScript={})", agentImage, mockScriptPath);

        // Create mock git repos for proposal / run tests (both seeded up-front so
        // downstream seed steps — e.g. the demo RepoGroup — can reference them).
        seedGitRepo();
        seedSecondaryGitRepo();

        // Seed a 2-repo SoftwareProject (RepoGroup) referencing both repos above,
        // so E2E flows can exercise the SoftwareProject hierarchy dispatch path.
        seedDemoRepoGroup();

        // Create shared mock node definitions
        NodeDefinition mockSuccess = createNodeDef("mock-success", ExecutorType.script, null, 300);
        NodeDefinition mockFailure = createNodeDef("mock-failure", ExecutorType.script, null, 300);
        NodeDefinition mockTimeout = createNodeDef("mock-timeout", ExecutorType.script, null, 120);
        NodeDefinition mockSlow = createNodeDef("mock-slow", ExecutorType.script, null, 600);
        NodeDefinition mockFlaky = createNodeDef("mock-flaky", ExecutorType.script, null, 300);
        NodeDefinition mockGate = createNodeDef("mock-gate", ExecutorType.human, null, 1800);

        seedClaudeViaWorker();
        seedQuotaPark();
        seedSessionTemplates(mockGate);
        seedLinearPipeline(mockSuccess);
        seedParallelFanout(mockSuccess, mockSlow);
        seedHumanGate(mockSuccess, mockGate);
        seedConditionalRouting(mockSuccess);
        seedRetryLoop(mockSuccess, mockFlaky);
        // A script node cannot fail at the status level — its exit code becomes a routing
        // decision (see entrypoint.sh). To drive a REAL failed node we use a node that hangs
        // and is killed by its node timeout: the executor activity times out, the node reaches
        // status "failed" with an errorMessage, and the run parks in awaiting_retry. 60s is the
        // floor allowed by the chk_timeout_seconds constraint (V14: 0 or 60..86400).
        NodeDefinition mockHang = createNodeDef("mock-hang", ExecutorType.script, null, 60);
        seedFailurePipeline(mockHang);
        seedSpecAndPlanGate(mockSuccess, mockGate);

        // Multi-repo template (uses repos seeded above)
        seedMultiRepoPipeline(mockSuccess, mockGate);

        // DinD isolation template (uses a dedicated git repo with enableDocker=true)
        seedDindGitRepo();
        NodeDefinition mockDindIsolation = createNodeDef("mock-dind-isolation", ExecutorType.script, null, 120);
        NodeDefinition mockDindNetwork = createNodeDef("mock-dind-network", ExecutorType.script, null, 120);
        seedDindIsolationTemplate(mockDindIsolation, mockDindNetwork);

        // Self-escalating review + human gate template: script node deterministically
        // submits "revised" for a fixed number of iterations, then self-escalates via
        // need_human_decision:review_conflict, routing to the human gate. Using
        // ExecutorType.script avoids launching real Claude pods in E2E while still
        // exercising the self-detected-conflict escalation path end-to-end.
        NodeDefinition mockAiSelfEscalating = createNodeDef("mock-ai-self-escalating", ExecutorType.script, null, 1800);
        seedReviewConflictHumanGateTemplate(mockAiSelfEscalating, mockGate, mockSuccess);

        seedRoadmapCandidateGate(mockSuccess, mockGate);

        seedRoadmapExtensionGate(mockSuccess, mockGate);

        seedMergeOnApprovalGates(mockSuccess, mockGate);
        seedDriftRecheckGate(mockSuccess, mockGate);

        seedManyArtifacts(mockSuccess);

        seedSupervisorTemplate(mockSuccess, mockGate);

        seedCheckPrsGateTemplate(mockSuccess, mockGate);

        seedBlockedEnd();
        seedSupervisorRoute(mockSuccess, mockGate);
        seedSupervisorWithdrawn(mockSuccess, mockGate);

        seedRoadmapImperativeLinks(mockSuccess);

        seedStoryDesignCopy();
        seedTaskDeliveryCopy();
        seedStoryRunCopy();

        writer.finish();

        log.info("E2eTestDataSeeder: seeded 4 git repos, 1 repo group, and 32 E2E templates");
    }

    private void seedDemoRepoGroup() {
        // The group is part of the run-once seed (gated by the LINEAR template check at run() entry),
        // so don't add a per-name idempotency guard here.
        UUID r1 = gitRepoRepo
                .findByUrl(E2E_REPO_URL)
                .orElseThrow(() -> new IllegalStateException("seedGitRepo() must run before seedDemoRepoGroup()"))
                .getId();
        UUID r2 = gitRepoRepo
                .findByUrl(E2E_SECONDARY_REPO_URL)
                .orElseThrow(
                        () -> new IllegalStateException("seedSecondaryGitRepo() must run before seedDemoRepoGroup()"))
                .getId();
        repoGroupService.createInternal(new RepoGroupRequest(
                "demo-stack",
                agentImage,
                "Demo two-repo project for E2E SoftwareProject hierarchy coverage",
                java.util.List.of(r1, r2),
                false,
                null,
                null,
                null,
                null));
    }

    private void seedGitRepo() {
        if (gitRepoRepo.findByUrl(E2E_REPO_URL).isPresent()) return;
        GitRepo repo = new GitRepo();
        repo.setUrl(E2E_REPO_URL);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(E2E_REPO_URL));
        repo.setDefaultBranch("main");
        repo.setSecrets("[]");
        gitRepoRepo.save(repo);
    }

    private void seedSecondaryGitRepo() {
        if (gitRepoRepo.findByUrl(E2E_SECONDARY_REPO_URL).isPresent()) return;
        GitRepo repo = new GitRepo();
        repo.setUrl(E2E_SECONDARY_REPO_URL);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(E2E_SECONDARY_REPO_URL));
        repo.setDefaultBranch("main");
        repo.setSecrets("[]");
        gitRepoRepo.save(repo);
    }

    private void seedDindGitRepo() {
        if (gitRepoRepo.findByUrl(E2E_DIND_REPO_URL).isPresent()) return;
        GitRepo repo = new GitRepo();
        repo.setUrl(E2E_DIND_REPO_URL);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(E2E_DIND_REPO_URL));
        repo.setDefaultBranch("main");
        repo.setSecrets("[]");
        repo.setEnableDocker(true);
        gitRepoRepo.save(repo);
    }

    // --- DinD Isolation Pipeline: dind-isolation-step -> dind-network-step ---

    private void seedDindIsolationTemplate(NodeDefinition mockDindIsolation, NodeDefinition mockDindNetwork) {
        String inputSchema =
                "[{\"name\":\"git_repo_id\",\"label\":\"Git Repository\",\"type\":\"git_repo_id\",\"required\":true}]";

        GraphTemplate t = new GraphTemplate();
        t.setGraphId(GRAPH_ID_DIND);
        t.setVersion(VERSION);
        t.setName("e2e-dind-isolation");
        t.setDescription(
                "E2E test: DinD isolation verification — checks docker ps isolation and API server reachability");
        t.setInputSchema(inputSchema);
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode isolationStep =
                createNode(t, mockDindIsolation, "dind-isolation-step", true, cmd("dind_isolation"));
        TemplateNode networkStep =
                createNode(t, mockDindNetwork, "dind-network-step", false, cmd("dind_network_connectivity"));

        createEdge(t, isolationStep, networkStep, null);
        endAfter(t, networkStep);
    }

    // --- Multi-Repo Pipeline: spec -> review -> fan_out -> [impl_repo_1 || impl_repo_2] -> code_review -> create_prs
    // ---

    private void seedMultiRepoPipeline(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        String inputSchema =
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true},"
                        + "{\"name\":\"feature_request\",\"label\":\"Feature Description\",\"type\":\"textarea\",\"required\":true,\"default\":\"Test multi-repo feature\"}]";

        GraphTemplate t = new GraphTemplate();
        t.setGraphId(GRAPH_ID_MULTI_REPO);
        t.setVersion(VERSION);
        t.setName("e2e-multi-repo-pipeline");
        t.setDescription("E2E test: multi-repo pipeline with parallel implementation and PR creation");
        t.setInputSchema(inputSchema);
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode specNode = createNode(t, mockSuccess, "spec_node", true, cmd("success --artifact spec-done"));
        TemplateNode reviewGate = createNode(
                t,
                mockGate,
                "review_gate",
                false,
                "{}",
                "[{\"template_node_label\":\"spec_node\",\"artifacts\":[{\"name\":\"spec-done\",\"description\":\"Mock spec artifact\"}]}]");
        TemplateNode fanOut = createNode(t, mockSuccess, "fan_out", false, cmd("success --artifact fan-out-done"));
        TemplateNode implRepo1 = createNode(
                t,
                mockSuccess,
                "implement_repo_1",
                false,
                "{\"command\": \""
                        + mockScriptPath
                        + " success --artifact impl-repo1-done\", \"needs_branch\": \"true\"}");
        TemplateNode implRepo2 = createNode(
                t,
                mockSuccess,
                "implement_repo_2",
                false,
                "{\"command\": \""
                        + mockScriptPath
                        + " success --artifact impl-repo2-done\", \"needs_branch\": \"true\"}");
        TemplateNode codeReview = createNode(
                t,
                mockGate,
                "code_review",
                false,
                "{}",
                "[{\"template_node_label\":\"implement_repo_1\",\"artifacts\":[{\"name\":\"impl-repo1-done\",\"description\":\"Mock repo-1 implementation artifact\"}]},{\"template_node_label\":\"implement_repo_2\",\"artifacts\":[{\"name\":\"impl-repo2-done\",\"description\":\"Mock repo-2 implementation artifact\"}]}]");
        TemplateNode createPrs = createNode(t, mockSuccess, "create_prs", false, cmd("multi_repo_pr"));

        // Edges — fan-out to parallel implementation, fan-in to review
        createEdge(t, specNode, reviewGate, null);
        createEdge(t, reviewGate, fanOut, "approved");
        createEdge(t, fanOut, implRepo1, null);
        createEdge(t, fanOut, implRepo2, null);
        createSendBack(t, reviewGate, specNode, "rejected");
        createEdge(t, implRepo1, codeReview, null); // fan-in
        createEdge(t, implRepo2, codeReview, null); // fan-in
        createEdge(t, codeReview, createPrs, "approved");
        createSendBack(t, codeReview, fanOut, "rejected");
        endAfter(t, createPrs);
    }

    // --- Claude via Worker: one real ExecutorType.ai node (real Claude Code, no mock agent) ---

    private void seedClaudeViaWorker() {
        NodeDefinition ai = createNodeDef(
                "claude-via-worker", ExecutorType.ai, "Reply with exactly: E2E_CLAUDE_VIA_WORKER_OK", 300);
        GraphTemplate t = createTemplate(
                GRAPH_ID_CLAUDE_VIA_WORKER,
                "e2e-claude-via-worker",
                "E2E test: a real Claude Code call goes through the Worker's model proxy");
        t.setSystem(true);
        t.setInputSchema(
                "[{\"name\":\"git_repo_id\",\"label\":\"Git Repository\",\"type\":\"git_repo_id\",\"required\":true}]");
        writer.template(t);
        endAfter(t, createNode(t, ai, "ask_claude", true, "{\"max_turns\": 1}"));
        seedClaudeRepo();
    }

    // The e2e default runtime is the mock; this project is how the one real-Claude run opts in.
    private void seedClaudeRepo() {
        if (gitRepoRepo.findByUrl(E2E_CLAUDE_REPO_URL).isPresent()) return;
        GitRepo repo = new GitRepo();
        repo.setUrl(E2E_CLAUDE_REPO_URL);
        repo.setName(RepoNameUtil.deriveOwnerRepoName(E2E_CLAUDE_REPO_URL));
        repo.setDefaultBranch("main");
        repo.setSecrets("[]");
        repo.setRuntime("claude-code");
        gitRepoRepo.save(repo);
    }

    // --- Quota park: one AI node on the mock runtime that parks on quota, then resumes ---

    private void seedQuotaPark() {
        NodeDefinition ai = createNodeDef("quota-park", ExecutorType.ai, "mock-runtime: quota_park", 300);
        GraphTemplate t = createTemplate(
                GRAPH_ID_QUOTA_PARK,
                "e2e-quota-park",
                "E2E test: the mock runtime reports quota exhausted, the node parks, then resumes");
        t.setSystem(true);
        writer.template(t);
        endAfter(t, createNode(t, ai, "park_then_resume", true, "{}"));
    }

    // --- Warm agent pods: each probe reports the traces earlier nodes left, then leaves its own ---

    private void seedSessionTemplates(NodeDefinition mockGate) {
        NodeDefinition probe =
                createNodeDef("session-probe", ExecutorType.ai, "mock-runtime: session_probe {node.label}", 300);
        String projectInput =
                "{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true}";

        GraphTemplate reuse = createSessionTemplate(
                GRAPH_ID_SESSION_REUSE,
                "E2E test: two sequential agent nodes; the second runs on the first's warm pod",
                "[" + projectInput + "]");
        TemplateNode reuseSecond = createNode(reuse, probe, "second", false, "{}");
        createEdge(reuse, createNode(reuse, probe, "first", true, "{}"), reuseSecond, null);
        endAfter(reuse, reuseSecond);

        // A run's hold keeps both branches busy, so cancel-ends-every-pod finds them running.
        GraphTemplate parallel = createSessionTemplate(
                GRAPH_ID_SESSION_PARALLEL,
                "E2E test: two parallel agent nodes, one on the pod the node before them left, one on a new pod,"
                        + " then a join on one of their pods",
                "[" + projectInput + "," + holdInput("hold") + "]");
        String holding = mockAgentNode("session_probe {node.label} --hold {run.hold}");
        TemplateNode start = createNode(parallel, probe, "start", true, "{}");
        TemplateNode left = createNode(parallel, probe, "left", false, holding);
        TemplateNode right = createNode(parallel, probe, "right", false, holding);
        TemplateNode join = createNode(parallel, probe, "join", false, "{}");
        createEdge(parallel, start, left, null);
        createEdge(parallel, start, right, null);
        createEdge(parallel, left, join, null);
        createEdge(parallel, right, join, null);
        endAfter(parallel, join);

        // long_head holds past short's finish, so join is pending while long_tail is not activated yet.
        GraphTemplate uneven = createSessionTemplate(
                GRAPH_ID_SESSION_UNEVEN,
                "E2E test: a join whose second branch is one node longer and slower than its first",
                "[" + projectInput + "]");
        TemplateNode unevenStart = createNode(uneven, probe, "start", true, "{}");
        TemplateNode shortBranch = createNode(uneven, probe, "short", false, "{}");
        TemplateNode longHead =
                createNode(uneven, probe, "long_head", false, mockAgentNode("session_probe {node.label} --hold 15"));
        TemplateNode longTail = createNode(uneven, probe, "long_tail", false, "{}");
        TemplateNode unevenJoin = createNode(uneven, probe, "join", false, "{}");
        createEdge(uneven, unevenStart, shortBranch, null);
        createEdge(uneven, unevenStart, longHead, null);
        createEdge(uneven, shortBranch, unevenJoin, null);
        createEdge(uneven, longHead, longTail, null);
        createEdge(uneven, longTail, unevenJoin, null);
        endAfter(uneven, unevenJoin);

        // The probe's pod idles while the run waits at the gate, until its idle limit ends it.
        GraphTemplate idle = createSessionTemplate(
                GRAPH_ID_SESSION_IDLE,
                "E2E test: an agent node, then a human gate its warm pod idles behind",
                "[" + projectInput + "]");
        TemplateNode idleHold = createNode(idle, mockGate, "hold", false, "{}");
        createEdge(idle, createNode(idle, probe, "probe", true, "{}"), idleHold, null);
        endAfter(idle, idleHold);

        // second always runs on the pod first left; each holds as its run input says, so a spec can act
        // while either one is busy and then release it.
        GraphTemplate hold = createSessionTemplate(
                GRAPH_ID_SESSION_HOLD,
                "E2E test: two sequential agent nodes on one warm pod, each held as its run input says",
                "[" + projectInput + "," + holdInput("first_hold") + "," + holdInput("second_hold") + "]");
        TemplateNode holdSecond = createNode(
                hold, probe, "second", false, mockAgentNode("session_probe {node.label} --hold {run.second_hold}"));
        createEdge(
                hold,
                createNode(
                        hold,
                        probe,
                        "first",
                        true,
                        mockAgentNode("session_probe {node.label} --hold {run.first_hold}")),
                holdSecond,
                null);
        endAfter(hold, holdSecond);
    }

    /** Whole seconds, or "release": the probe then holds until a spec releases it through its pod. */
    private static String holdInput(String name) {
        return "{\"name\":\"" + name + "\",\"label\":\"" + name + "\",\"type\":\"text\",\"required\":false,"
                + "\"default\":\"0\"}";
    }

    private GraphTemplate createSessionTemplate(String graphId, String description, String inputSchema) {
        GraphTemplate t = createTemplate(graphId, graphId, description);
        t.setInputSchema(inputSchema);
        t.setSystem(true);
        return writer.template(t);
    }

    // --- Linear Pipeline: step_1 -> step_2 -> step_3 ---

    private void seedLinearPipeline(NodeDefinition mockSuccess) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_LINEAR,
                "e2e-linear-pipeline",
                "E2E test: three sequential mock-success nodes; step_2 asserts step_1's artifact "
                        + "was materialised under /workspace/in");

        TemplateNode step1 = createNode(t, mockSuccess, "step_1", true, cmd("success --artifact step-1-done"));
        // step_2 declares step_1's output and asserts it landed on disk. Without this, the whole
        // required_input_artifacts path — manifest resolution, config.json plumbing, the
        // entrypoint's download loop — runs as a no-op in E2E and can regress unnoticed.
        TemplateNode step2 = createNode(
                t,
                mockSuccess,
                "step_2",
                false,
                cmd("success --artifact step-2-done --expect-input step_1/step-1-done"),
                "[{\"template_node_label\":\"step_1\",\"artifacts\":[{\"name\":\"step-1-done\","
                        + "\"description\":\"step_1's output artifact\",\"required\":true}]}]");
        TemplateNode step3 = createNode(t, mockSuccess, "step_3", false, cmd("success --artifact step-3-done"));

        createEdge(t, step1, step2, null);
        createEdge(t, step2, step3, null);
        endAfter(t, step3);
    }

    // --- Parallel Fan-out: start -> {branch_a, branch_b, branch_c} -> merge ---

    private void seedParallelFanout(NodeDefinition mockSuccess, NodeDefinition mockSlow) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_PARALLEL, "e2e-parallel-fanout", "E2E test: fan-out to 3 branches then fan-in merge");

        TemplateNode start = createNode(t, mockSuccess, "start", true, cmd("success --artifact start-done"));
        TemplateNode branchA = createNode(t, mockSuccess, "branch_a", false, cmd("success --artifact branch-a-done"));
        // status-colors.spec.ts holds branch_b at "running" for its whole test timeout; a delay shorter than
        // that timeout lets branch_b complete between its reads.
        TemplateNode branchB =
                createNode(t, mockSlow, "branch_b", false, cmd("slow --delay 120 --artifact branch-b-done"));
        TemplateNode branchC = createNode(t, mockSuccess, "branch_c", false, cmd("success --artifact branch-c-done"));
        TemplateNode merge = createNode(t, mockSuccess, "merge", false, cmd("success --artifact merge-done"));

        createEdge(t, start, branchA, null);
        createEdge(t, start, branchB, null);
        createEdge(t, start, branchC, null);
        createEdge(t, branchA, merge, null);
        createEdge(t, branchB, merge, null);
        createEdge(t, branchC, merge, null);
        endAfter(t, merge);
    }

    // --- Human Gate: draft -> review_gate --(approved)--> publish / --(rejected)--> revise ---

    private void seedHumanGate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t =
                createTemplate(GRAPH_ID_GATE, "e2e-human-gate", "E2E test: human gate with approved/rejected routing");

        TemplateNode draft = createNode(t, mockSuccess, "draft", true, cmd("success --artifact draft-output"));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "review_gate",
                false,
                "{}",
                "[{\"template_node_label\":\"draft\",\"artifacts\":[{\"name\":\"draft-output\",\"description\":\"Mock draft artifact\"}]}]");
        TemplateNode publish = createNode(t, mockSuccess, "publish", false, cmd("success --artifact published"));
        TemplateNode revise = createNode(t, mockSuccess, "revise", false, cmd("success --artifact revision-needed"));

        createEdge(t, draft, gate, null);
        createEdge(t, gate, publish, "approved");
        createEdge(t, gate, revise, "rejected");
        endAfter(t, publish, revise);
    }

    // --- Conditional Routing: analyze -> router --(passed)--> deploy / --(failed)--> fix ---

    private void seedConditionalRouting(NodeDefinition mockSuccess) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_CONDITIONAL,
                "e2e-conditional-routing",
                "E2E test: script auto-decision conditional routing (passed/failed)");

        TemplateNode analyze = createNode(t, mockSuccess, "analyze", true, cmd("success --artifact analysis-done"));
        TemplateNode router = createNode(t, mockSuccess, "router", false, cmd("success --artifact router-passed"));
        TemplateNode deploy = createNode(t, mockSuccess, "deploy", false, cmd("success --artifact deployed"));
        TemplateNode fix = createNode(t, mockSuccess, "fix", false, cmd("success --artifact fix-applied"));

        createEdge(t, analyze, router, null);
        createEdge(t, router, deploy, "passed");
        createEdge(t, router, fix, "failed");
        endAfter(t, deploy, fix);
    }

    // --- Retry Loop: start -> flaky_task --(passed)--> done / --(failed)--> flaky_task ---

    private void seedRetryLoop(NodeDefinition mockSuccess, NodeDefinition mockFlaky) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_RETRY, "e2e-retry-loop", "E2E test: retry loop with flaky task that succeeds on 3rd attempt");

        TemplateNode start = createNode(t, mockSuccess, "start", true, cmd("success --artifact start-done"));
        TemplateNode flaky = createNode(t, mockFlaky, "flaky_task", false, cmd("flaky --succeed-after 3"));
        TemplateNode done = createNode(t, mockSuccess, "done", false, cmd("success --artifact all-done"));

        createEdge(t, start, flaky, null);
        createSendBack(t, flaky, flaky, "failed");
        createEdge(t, flaky, done, "passed");
        endAfter(t, done);
    }

    // --- Failure Pipeline: a single entrypoint node that hangs until its node timeout ---
    //
    // The node runs `mock-agent.sh timeout` (sleeps forever). Its node timeout is 60s, so the
    // executor activity times out, the orchestrator marks the node "failed" (with an
    // errorMessage), and the run parks in "awaiting_retry" (dag_executor offers a 7-day retry
    // window on any failed node). Deterministic: MaximumAttempts is 1, so no retries fire.

    private void seedFailurePipeline(NodeDefinition mockHang) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_FAILURE,
                "e2e-failure-pipeline",
                "E2E test: entrypoint node hangs and is killed by its 60s node timeout — node status "
                        + "'failed', run parks in awaiting_retry");

        endAfter(t, createNode(t, mockHang, "failing_step", true, cmd("timeout")));
    }

    // --- Spec-and-Plan Gate (v23): draft -> approve_spec_and_plan
    //       --(approved)--> implement
    //       --(rereview)--> draft (back-edge)
    //       --(redraft)--> draft  (back-edge)
    //
    // The three outgoing edge conditions are what PendingGateService surfaces as
    // decisionOptions, which makes the approvals UI render Approve / Re-review / Redraft
    // (and NO Reject) — the v23 spec-gate contract under test.

    private void seedSpecAndPlanGate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_SPEC_GATE,
                "e2e-spec-and-plan-gate",
                "E2E test: v23 spec-and-plan gate with approved/rereview/redraft decisions");

        TemplateNode draft =
                createNode(t, mockSuccess, "draft_spec_and_plan", true, cmd("success --artifact spec-and-plan"));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "approve_spec_and_plan",
                false,
                "{}",
                "[{\"template_node_label\":\"draft_spec_and_plan\",\"artifacts\":[{\"name\":\"spec-and-plan\",\"description\":\"Mock spec-and-plan artifact\"}]}]");
        TemplateNode implement = createNode(t, mockSuccess, "implement", false, cmd("success --artifact implemented"));

        createEdge(t, draft, gate, null);
        createEdge(t, gate, implement, "approved");
        createSendBack(t, gate, draft, "rereview");
        createSendBack(t, gate, draft, "redraft");
        endAfter(t, implement);
    }

    // --- Review Conflict + Human Gate: ai_review --(revised)--> ai_review (self-loop)
    //                                --(approved)--> done
    //                                --(need_human_decision:review_conflict)--> human_gate
    //                       human_gate --(rereview)--> ai_review
    //                                  --(approved)--> done

    private void seedReviewConflictHumanGateTemplate(
            NodeDefinition mockAiSelfEscalating, NodeDefinition mockGate, NodeDefinition mockSuccess) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_REVIEW_CONFLICT_GATE,
                "e2e-review-conflict-gate",
                "E2E test: self-detected review-conflict escalation with human escalation gate and rereview back-edge");

        // gate_approve --decision revised --escalate-after 3 --escalate-decision
        // need_human_decision:review_conflict submits "revised" for the first 2 iterations,
        // then self-escalates to need_human_decision:review_conflict on the 3rd — the key
        // behavior under test (the reviewer, not the API server, decides to escalate).
        TemplateNode aiReview = createNode(
                t,
                mockAiSelfEscalating,
                "ai_review",
                true,
                cmd(
                        "gate_approve --decision revised --escalate-after 3 --escalate-decision need_human_decision:review_conflict"));
        TemplateNode humanGate = createNode(t, mockGate, "human_gate", false, "{}");
        TemplateNode done = createNode(t, mockSuccess, "done", false, cmd("success --artifact conflict-gate-done"));

        // AI node edges: self-loop on revised, approve out, escalate to human gate
        createSendBack(t, aiReview, aiReview, "revised");
        createEdge(t, aiReview, done, "approved");
        createEdge(t, aiReview, humanGate, "need_human_decision:review_conflict");

        // Human gate edges: rereview sends back to AI, approve exits
        createSendBack(t, humanGate, aiReview, "rereview");
        createEdge(t, humanGate, done, "approved");
        endAfter(t, done);
    }

    // --- Roadmap Candidate Gate: draft_candidates -> review_candidates
    //       --(approved)--> end
    //       --(rejected)--> draft_candidates (send_back)
    //
    // Mirrors BaseRoadmapProvisionerSeeder's "roadmap_analyzer" / "roadmap_human_gate" shape, with
    // mock-agent.sh's "roadmap_candidates" scenario as the analyzer: the gate declares the same two
    // input artifacts and "materialize": "roadmap_candidates", so approving it materializes the
    // breakdown as a Roadmap Provisioner approval does, then follows its end edge.

    private void seedRoadmapCandidateGate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_ROADMAP_CANDIDATE_GATE,
                "e2e-roadmap-candidate-gate",
                "E2E test: structured Roadmap Provisioner candidate-breakdown gate whose approval materializes and ends the run");

        TemplateNode analyzer = createNode(t, mockSuccess, "draft_candidates", true, cmd("roadmap_candidates"));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "review_candidates",
                false,
                "{\"materialize\":\"roadmap_candidates\"}",
                "[{\"template_node_label\":\"draft_candidates\",\"artifacts\":[{\"name\":\"roadmap_analysis.md\",\"description\":\"Mock roadmap analysis\"},"
                        + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Structured candidate Epic/Story/Task breakdown\"}]}]");

        createEdge(t, analyzer, gate, null);
        createSendBack(t, gate, analyzer, "rejected");
        createEdgeToEnd(t, gate, "approved");
    }

    // --- Roadmap Extension Gate: mirrors Feature Development v45's Final Approval ---
    //
    // The mock "draft_extension" node stands in for Implement: it runs mock-agent.sh's
    // "roadmap_extension" scenario, which anchors {run.anchor_epic_id} and optionally adds a
    // wholly new top-level Epic when {run.include_new_epic} is "true". "final_approval" mirrors
    // production's materialize: roadmap_extension config exactly, plus merge_pull_requests: squash
    // with zero PR rows registered, so the no-PR path (no credential, no GitHub call, approval
    // still succeeds) is exercised on the same gate shape production uses, alongside the real
    // gate-approval path (validation, anchor-aware materialization, GitHub issue linkage).
    //
    // Must declare software_project_id (as BaseFeatureDevSeeder's real template does):
    // GraphSnapshotBuilder#resolveGitRepos finds a run's repos only via a schema field of that
    // type, and the Worker's scoped mint for this gate's issue filing needs that resolution to
    // find this run's repos rather than an empty, mint-refusing scope.
    private void seedRoadmapExtensionGate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t = new GraphTemplate();
        t.setGraphId(GRAPH_ID_ROADMAP_EXTENSION_GATE);
        t.setVersion(VERSION);
        t.setName("e2e-roadmap-extension-gate");
        t.setDescription("E2E test: mirrors Feature Development's Final Approval roadmap-extension gate configuration");
        t.setInputSchema(
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true}]");
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode draftExtension = createNode(
                t,
                mockSuccess,
                "draft_extension",
                true,
                cmd("roadmap_extension --epic-id {run.anchor_epic_id} --new-epic {run.include_new_epic}"));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "final_approval",
                false,
                "{\"materialize\":\"roadmap_extension\",\"merge_pull_requests\":\"squash\"}",
                "[{\"template_node_label\":\"draft_extension\",\"artifacts\":[{\"name\":\"result.txt\",\"description\":\"Mock extension result\"},"
                        + "{\"name\":\"roadmap_candidates.json\",\"description\":\"Proposed roadmap extension\",\"required\":false}]}]");

        createEdge(t, draftExtension, gate, null);
        createSendBack(t, gate, draftExtension, "rejected");
        createEdgeToEnd(t, gate, "approved");
    }

    // --- Merge on Approval: open_prs -> final_approval (merge_pull_requests: squash) ---
    //
    // "open_prs" stands in for Implement: it runs mock-agent.sh's "multi_repo_pr" scenario pinned
    // to a fixed PR number via --pr-number, so the gate always merges a known WireMock fixture
    // rather than a random PR number the stubs don't recognise. No needs_branch — the scenario
    // only registers PRs and writes result.txt, it never pushes a branch. "final_approval" mirrors
    // production's merge_pull_requests: squash config exactly (no materialize here, since this
    // template's own purpose is the merge path, not roadmap materialization — that combination is
    // covered by e2e-roadmap-extension-gate above).
    private void seedMergeOnApprovalGates(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        seedMergeOnApprovalGate(mockSuccess, mockGate, GRAPH_ID_MERGE_ON_APPROVAL, "e2e-merge-on-approval", 7001);
        seedMergeOnApprovalGate(
                mockSuccess, mockGate, GRAPH_ID_MERGE_ON_APPROVAL_BLOCKED, "e2e-merge-on-approval-blocked", 7405);
    }

    // --- Drift re-check: open_pr -> final_approval (merge + drift_recheck) ---
    //
    // open_pr runs mock-agent.sh's "drift_recheck" scenario: its first pass reports a base the
    // compare stub calls behind main, so approving holds the approval and routes back to open_pr;
    // its second pass keeps the real base, and the held approval re-applies and merges PR 7001.
    private void seedDriftRecheckGate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t = new GraphTemplate();
        t.setGraphId(GRAPH_ID_DRIFT_RECHECK);
        t.setVersion(VERSION);
        t.setName("e2e-drift-recheck");
        t.setDescription("E2E test: a stale approval is held, re-checked and re-applied (fixture PR 7001)");
        t.setInputSchema(
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true}]");
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode openPr = createNode(t, mockSuccess, "open_pr", true, cmd("drift_recheck --pr-number 7001"));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "final_approval",
                false,
                "{\"merge_pull_requests\":\"squash\","
                        + "\"drift_recheck\":{\"route\":\"rereview\",\"stamp\":\"always\"}}",
                "[{\"template_node_label\":\"open_pr\",\"artifacts\":[{\"name\":\"result.txt\",\"description\":\"Mock result\"}]}]");
        createEdge(t, openPr, gate, null);
        createSendBack(t, gate, openPr, "rereview");
        createEdgeToEnd(t, gate, "approved");
    }

    private void seedMergeOnApprovalGate(
            NodeDefinition mockSuccess, NodeDefinition mockGate, String graphId, String name, int prNumber) {
        String inputSchema =
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true}]";

        GraphTemplate t = new GraphTemplate();
        t.setGraphId(graphId);
        t.setVersion(VERSION);
        t.setName(name);
        t.setDescription(
                "E2E test: mirrors Feature Development's Final Approval merge_pull_requests gate configuration "
                        + "(fixture PR " + prNumber + ")");
        t.setInputSchema(inputSchema);
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode openPrs =
                createNode(t, mockSuccess, "open_prs", true, cmd("multi_repo_pr --pr-number " + prNumber));
        TemplateNode gate = createNode(
                t,
                mockGate,
                "final_approval",
                false,
                "{\"merge_pull_requests\":\"squash\"}",
                "[{\"template_node_label\":\"open_prs\",\"artifacts\":[{\"name\":\"result.txt\",\"description\":\"Mock PR registration result\"}]}]");

        createEdge(t, openPrs, gate, null);
        createSendBack(t, gate, openPrs, "rejected");
        createEdgeToEnd(t, gate, "approved");
    }

    // --- Roadmap Imperative Links: single node driving the imperative agent write surface ---
    //
    // Imperative-agent counterpart to seedRoadmapCandidateGate above: a single
    // script-executor node runs mock-agent.sh's "roadmap_imperative_links" scenario, which
    // calls create-proposal, create-story, create-task (--priority), create-dependency,
    // create-milestone, and update-proposal (--milestone-id) directly against the API server
    // — no roadmap_candidates.json artifact and no human gate, since nothing here is proposed
    // for review. The single node is the entrypoint and goes straight to End.

    private void seedRoadmapImperativeLinks(NodeDefinition mockSuccess) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_ROADMAP_IMPERATIVE_LINKS,
                "e2e-roadmap-imperative-links",
                "E2E test: imperative agent write surface — create-task --priority, create-dependency, create-milestone, update-proposal --milestone-id");

        endAfter(t, createNode(t, mockSuccess, "create_links", true, cmd("roadmap_imperative_links")));
    }

    // --- Many Artifacts: single node producing many output files (artifact viewer layout) ---
    //
    // Single node, straight to End: the entrypoint runs mock-agent.sh's "many_artifacts" scenario
    // (writes 40 small distinct files to /workspace/out), giving artifact-viewer-layout.spec.ts
    // a node execution with a realistic-to-large artifact count to drive the file-switcher
    // pill row's bounded/scrollable layout via ArtifactBrowser's list.

    private void seedManyArtifacts(NodeDefinition mockSuccess) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_MANY_ARTIFACTS,
                "e2e-many-artifacts",
                "E2E test: single node producing many output files (artifact viewer layout regression)");

        endAfter(t, createNode(t, mockSuccess, "produce_files", true, cmd("many_artifacts --count 40")));
    }

    // --- Supervisor Node: start -> end, supervisor (routing_hub) --route:start--> start ---
    //
    // Mirrors the production Feature Development template's Supervisor shape: a human node
    // labelled "supervisor" whose config_overrides is exactly {"routing_hub": true}, with no
    // loop_group and no requiredInputArtifacts. The writer gives it a re_route edge to "start";
    // "start" is a script node, so nothing escalates to it and the Supervisor never runs here.
    // That keeps this template's coverage to the Supervisor rendering in the DAG, in "pending",
    // laid out beside the flow with its re_route edge, before it has ever run.

    private void seedSupervisorTemplate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        GraphTemplate t = createTemplate(
                GRAPH_ID_SUPERVISOR,
                "e2e-supervisor-node",
                "E2E test: a template declaring a Supervisor (routing_hub) that never runs, so the DAG "
                        + "can be asserted to render it before it has ever run");

        endAfter(t, createNode(t, mockSuccess, "start", true, cmd("success --artifact start-done")));
        createNode(t, mockGate, "supervisor", false, "{\"routing_hub\": true}");
    }

    // --- Blocked End: one agent node decides "blocked", which an end edge carries to End ---

    private void seedBlockedEnd() {
        NodeDefinition ai = createNodeDef("blocked-decider", ExecutorType.ai, "mock-runtime: gate_approve", 300);
        GraphTemplate t = createTemplate(
                GRAPH_ID_BLOCKED_END,
                GRAPH_ID_BLOCKED_END,
                "E2E test: an agent node decides blocked, and the run ends blocked");
        t.setSystem(true);
        t = writer.template(t);
        TemplateNode decide = createNode(t, ai, "decide", true, mockAgentNode("gate_approve --decision blocked"));
        createEdgeToEnd(t, decide, "approved");
        createEdgeToEnd(t, decide, "blocked");
    }

    // --- Supervisor Route: triage escalates to the Supervisor, whose stored route edge leads on ---

    private void seedSupervisorRoute(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        NodeDefinition ai =
                createNodeDef("supervisor-route-triage", ExecutorType.ai, "mock-runtime: gate_approve", 300);
        GraphTemplate t = createTemplate(
                GRAPH_ID_SUPERVISOR_ROUTE,
                GRAPH_ID_SUPERVISOR_ROUTE,
                "E2E test: an agent node escalates, and the Supervisor's route edge leads to the node after it");
        t.setSystem(true);
        t = writer.template(t);
        TemplateNode triage = createNode(
                t, ai, "triage", true, mockAgentNode("gate_approve --decision escalate --artifact escalation.md"));
        TemplateNode done = createNode(t, mockSuccess, "done", false, cmd("success --artifact done"));
        createNode(t, mockGate, "supervisor", false, "{\"routing_hub\": true}");
        createEdge(t, triage, done, "approved");
        endAfter(t, done);
    }

    // --- Supervisor Withdrawn: start -> draft -> {triage, review} -> finish, review sending draft back ---
    //
    // triage escalates on its first pass and approves from its second: gate_approve submits
    // --escalate-decision from --escalate-after's iteration on. review is a human gate, so draft runs
    // again only when the spec sends it back, after the Supervisor's request has opened; triage's second
    // pass then withdraws that request.

    private void seedSupervisorWithdrawn(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        NodeDefinition ai =
                createNodeDef("supervisor-withdrawn-triage", ExecutorType.ai, "mock-runtime: gate_approve", 300);
        GraphTemplate t = createTemplate(
                GRAPH_ID_SUPERVISOR_WITHDRAWN,
                GRAPH_ID_SUPERVISOR_WITHDRAWN,
                "E2E test: an escalated node runs again on newer input, and the Supervisor's request is withdrawn");
        t.setSystem(true);
        t = writer.template(t);
        TemplateNode start = createNode(t, mockSuccess, "start", true, cmd("success --artifact start-done"));
        TemplateNode draft = createNode(t, mockSuccess, "draft", false, cmd("success --artifact draft.md"));
        TemplateNode triage = createNode(
                t,
                ai,
                "triage",
                false,
                mockAgentNode("gate_approve --decision escalate --escalate-after 2 --escalate-decision approved"
                        + " --artifact escalation.md"));
        TemplateNode review = createNode(t, mockGate, "review", false, "{}");
        TemplateNode finish = createNode(t, mockSuccess, "finish", false, cmd("success --artifact done"));
        createNode(t, mockGate, "supervisor", false, "{\"routing_hub\": true}");
        createEdge(t, start, draft, null);
        createEdge(t, draft, triage, null);
        createEdge(t, draft, review, null);
        createEdge(t, triage, finish, "approved");
        createEdge(t, review, finish, "approved");
        createSendBack(t, review, draft, "rejected");
        endAfter(t, finish);
    }

    // --- Check-PRs Gate: verify_and_gate --(approved)--> run_complete
    //                                     --(rejected)--> verify_and_gate (back-edge)
    //
    // Entrypoint runs mock-agent.sh's "check_prs_gate" scenario (needs_branch: true so every
    // repo in the run gets the ephemeral choruskube-run-{runId} branch checked out — same
    // config_overrides shape as e2e-multi-repo-pipeline's implement_repo_1/2 — and needs_pr:
    // true so this node's completion genuinely exercises entrypoint.sh's PR-verification
    // block, not just the scenario's own internal check-prs call). The scenario leaves the
    // FIRST repo of this run's software project unchanged but pushed at parity with its
    // default branch (no PR possible, no PR registered) and pushes a marker commit + registers
    // a PR for every OTHER repo — see mock-agent.sh's check_prs_gate scenario doc comment.
    // Input is a software_project_id so the caller supplies a multi-repo RepoGroup (a plain
    // single-repo GitRepo would give the scenario nothing to differentiate between).

    private void seedCheckPrsGateTemplate(NodeDefinition mockSuccess, NodeDefinition mockGate) {
        String inputSchema =
                "[{\"name\":\"software_project_id\",\"label\":\"Software Project\",\"type\":\"software_project_id\",\"required\":true}]";

        GraphTemplate t = new GraphTemplate();
        t.setGraphId(GRAPH_ID_CHECK_PRS_GATE);
        t.setVersion(VERSION);
        t.setName("e2e-check-prs-gate");
        t.setDescription(
                "E2E test: multi-repo check-prs gate — one repo exempt at parity, one repo pushed + registered, then a human Final-Approval-style gate");
        t.setInputSchema(inputSchema);
        t.setSystem(false);
        t = writer.template(t);

        TemplateNode verifyAndGate = createNode(
                t,
                mockSuccess,
                "verify_and_gate",
                true,
                "{\"command\": \"" + mockScriptPath
                        + " check_prs_gate\", \"needs_branch\": \"true\", \"needs_pr\": \"true\"}");
        TemplateNode gate = createNode(
                t,
                mockGate,
                "final_approval",
                false,
                "{}",
                "[{\"template_node_label\":\"verify_and_gate\",\"artifacts\":[{\"name\":\"result.txt\",\"description\":\"check_prs_gate scenario result\"}]}]");
        TemplateNode runComplete = createNode(t, mockSuccess, "run_complete", false, cmd("success --artifact done"));

        createEdge(t, verifyAndGate, gate, null);
        createEdge(t, gate, runComplete, "approved");
        createSendBack(t, gate, verifyAndGate, "rejected");
        endAfter(t, runComplete);
    }

    // --- Story Design and Task Delivery: the production graphs, with the mock agent in each agent node ---
    //
    // Server-started runs use these copies (E2eTemplateGraphIdResolver). Each keeps production's
    // graph, input schema and prompt key, so a run resolves its Story's repos as it does for users.

    private void seedStoryDesignCopy() {
        GraphTemplate t = copyTemplate(
                E2eTemplateGraphIdResolver.STORY_DESIGN_COPY,
                BaseStoryDesignSeeder.INPUT_SCHEMA,
                "story_request",
                "E2E test: Story Design with mock-agent.sh drafting and reviewing the Story spec");
        StoryDesignGraph.seed(
                writer,
                t,
                Map.of(
                        StoryDesignGraph.DRAFT, mockAgentNode("story_spec_draft"),
                        StoryDesignGraph.REVIEW,
                                mockAgentNode("story_spec_review --expect-input draft_story_spec/story_spec.md")));
    }

    // Test keeps production's run-all-tests: the seeded repos declare no test command, which it
    // reports as a pass.
    private void seedTaskDeliveryCopy() {
        GraphTemplate t = copyTemplate(
                E2eTemplateGraphIdResolver.TASK_DELIVERY_COPY,
                BaseTaskDeliverySeeder.INPUT_SCHEMA,
                "feature_request",
                "E2E test: Task Delivery with mock-agent.sh in every agent node; a Task title's"
                        + " [e2e-analyze:<decision>] marker picks Analyze's decision");
        TaskDeliveryGraph.seed(
                writer,
                t,
                Map.of(
                        TaskDeliveryGraph.ANALYZE, mockAgentNode("analyze --expect-input run_input/story_spec.md"),
                        TaskDeliveryGraph.TASK_SPEC_REVIEW,
                                mockAgentNode("task_spec_review --expect-input plan/plan.md"
                                        + " --expect-input plan/task_spec.md"),
                        TaskDeliveryGraph.IMPLEMENT,
                                mockAgentNode("success --artifact summary.md --expect-input plan/plan.md", false),
                        TaskDeliveryGraph.CODE_REVIEW,
                                mockAgentNode("gate_approve --artifact review.md --expect-input plan/plan.md", false)));
    }

    // Test keeps production's config, its commit check included: the mock Build records each Task's
    // commit as main's head, which every tested HEAD contains. Review keeps its PR check: Build has
    // registered the run's PR by then.
    private void seedStoryRunCopy() {
        GraphTemplate t = copyTemplate(
                E2eTemplateGraphIdResolver.STORY_RUN_COPY,
                BaseStoryRunSeeder.INPUT_SCHEMA,
                "story_request",
                "E2E test: Story Run with mock-agent.sh planning, building and reviewing; a Task title's"
                        + " [e2e-plan:drop] marker drops it from the plan");
        StoryRunGraph.seed(
                writer,
                t,
                Map.of(
                        StoryRunGraph.PLAN,
                                mockAgentNode("story_plan --story-id {run.story_id} --epic-id {run.epic_id}"),
                        StoryRunGraph.BUILD, mockAgentNode("story_build --probe-check --expect-input plan/plan.md"),
                        StoryRunGraph.REVIEW, mockAgentNode("story_review --expect-input build/summary.md")));
    }

    private GraphTemplate copyTemplate(String graphId, String inputSchema, String promptInputKey, String description) {
        GraphTemplate t = new GraphTemplate();
        t.setGraphId(graphId);
        t.setVersion(VERSION);
        t.setName(graphId);
        t.setDescription(description);
        t.setInputSchema(inputSchema);
        t.setPromptInputKey(promptInputKey);
        // Every org's Story and Task starts resolve to this copy, and a non-system template is
        // readable only inside the org that owns it.
        t.setSystem(true);
        return writer.template(t);
    }

    /** The directive prompt makes the mock runtime play the scenario; the production `ai` type stays. */
    private String mockAgentNode(String scenarioAndArgs) {
        return "{\"prompt_template\": \"mock-runtime: " + scenarioAndArgs + "\"}";
    }

    /** The mock opens no pull request, so a node that production checks for one opts out. */
    private String mockAgentNode(String scenarioAndArgs, boolean needsPr) {
        return "{\"prompt_template\": \"mock-runtime: " + scenarioAndArgs + "\", \"needs_pr\": \"" + needsPr + "\"}";
    }

    // --- Helpers ---

    private String cmd(String args) {
        return "{\"command\": \"" + mockScriptPath + " " + args + "\"}";
    }

    private NodeDefinition createNodeDef(String name, ExecutorType executorType, String promptTemplate, int timeout) {
        NodeDefinition nd = writer.nodeDef(name, executorType, promptTemplate, timeout, null, null);
        nd.setImage(agentImage);
        return nodeDefRepo.save(nd);
    }

    private GraphTemplate createTemplate(String graphId, String name, String description) {
        GraphTemplate t = new GraphTemplate();
        t.setGraphId(graphId);
        t.setVersion(VERSION);
        t.setName(name);
        t.setDescription(description);
        t.setInputSchema("[]");
        t.setSystem(false);
        return writer.template(t);
    }

    private TemplateNode createNode(
            GraphTemplate template, NodeDefinition nd, String label, boolean entrypoint, String configOverrides) {
        return createNode(template, nd, label, entrypoint, configOverrides, null);
    }

    private TemplateNode createNode(
            GraphTemplate template,
            NodeDefinition nd,
            String label,
            boolean entrypoint,
            String configOverrides,
            String requiredInputArtifacts) {
        return writer.node(template, nd, label, entrypoint, configOverrides, requiredInputArtifacts);
    }

    private void createEdge(GraphTemplate template, TemplateNode source, TemplateNode target, String condition) {
        writer.edge(template, source, target, condition, EdgeKind.forward);
    }

    /** An edge back to a node that already ran (or to the same node). */
    private void createSendBack(GraphTemplate template, TemplateNode source, TemplateNode target, String condition) {
        writer.edge(template, source, target, condition, EdgeKind.send_back);
    }

    private void createEdgeToEnd(GraphTemplate template, TemplateNode source, String condition) {
        writer.edge(template, source, writer.end(template), condition, EdgeKind.end);
    }

    /** Every path ends at End: each node that would otherwise be a sink gets one unconditional edge to it. */
    private void endAfter(GraphTemplate template, TemplateNode... sinks) {
        TemplateNode end = writer.end(template);
        for (TemplateNode sink : sinks) {
            writer.edge(template, sink, end, null, EdgeKind.end);
        }
    }
}
