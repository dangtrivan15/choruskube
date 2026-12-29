package workflow

import (
	"context"
	"errors"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	enumspb "go.temporal.io/api/enums/v1"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/converter"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

const finalizeWorkerQueue = "fleet-acme"

// gateRun is a run whose graph is one human gate, final_approval unless named otherwise, with no
// outgoing edges.
type gateRun struct {
	runID, node, exec uuid.UUID
}

func (g gateRun) approval(id string) activity.GateApprovalRef {
	return activity.GateApprovalRef{RunID: g.runID, NodeExecutionID: g.exec, ApprovalID: id}
}

// newGateRun stubs everything around the gate. Status writes, decisions and the gate-finalize
// steps are left to each test, since testify matches overlapping expectations in registration order.
func (s *DAGExecutorTestSuite) newGateRun(timeoutSecs int) gateRun {
	return s.newLabeledGateRun("final_approval", timeoutSecs)
}

func (s *DAGExecutorTestSuite) newLabeledGateRun(label string, timeoutSecs int) gateRun {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + g.node.String() + `", "label": "` + label + `", "executorType": "human", "timeoutSeconds": ` +
		strconv.Itoa(timeoutSecs) + `, "isEntrypoint": true}
		],
		"edges": []
	}`
	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("GetGraphRuntime", mock.Anything, g.runID).Return(snapshot, nil)
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == g.node
	})).Return(g.exec, nil).Once()
	return g
}

func (s *DAGExecutorTestSuite) runGate(g gateRun) {
	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: g.runID, GraphVersion: 1, WorkerTaskQueue: finalizeWorkerQueue,
	})
}

func (s *DAGExecutorTestSuite) signalGate(g gateRun, after time.Duration, decision, approvalID string) {
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+g.exec.String(), HumanDecisionSignal{
			NodeExecutionID: g.exec.String(), Decision: decision, Feedback: "reviewer feedback", ApprovalID: approvalID,
		})
	}, after)
}

// expectGateOpened pins the gate-open write, the async finalize mode it always carries and its
// update-intake request; AfterTest checks it.
func (s *DAGExecutorTestSuite) expectGateOpened(g gateRun) {
	s.expectedGateOpens = append(s.expectedGateOpens, g.exec)
}

func (s *DAGExecutorTestSuite) expectGateCompleted(g gateRun, result, refs string) {
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "completed" &&
			p.Result != nil && *p.Result == result && p.ArtifactRefs != nil && *p.ArtifactRefs == refs
	})).Return(nil).Once()
}

func (s *DAGExecutorTestSuite) expectGateFailed(g gateRun, contains string) {
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "failed" &&
			p.ErrorMessage != nil && strings.Contains(*p.ErrorMessage, contains)
	})).Return(nil).Once()
}

func (s *DAGExecutorTestSuite) anyOtherStatusWrite() {
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
}

func (s *DAGExecutorTestSuite) decisionReads(g gateRun, decision string) {
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec
	})).Return(decision, nil).Once()
}

func (s *DAGExecutorTestSuite) expectPlan(g gateRun, approvalID string, plan activity.GatePlan) {
	s.env.OnActivity("PlanGateFinalize", mock.Anything, g.approval(approvalID)).Return(plan, nil).Once()
}

func (s *DAGExecutorTestSuite) expectGitHubSteps(g gateRun, plan activity.GatePlan, result activity.GateGitHubResult) {
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.MatchedBy(func(p activity.GateGitHubParams) bool {
		return reflect.DeepEqual(p, activity.GateGitHubParams{
			RunID: g.runID, NodeExecutionID: g.exec, Compares: plan.Compares, PRs: plan.PRs, MergeMethod: plan.MergeMethod,
			VerifyOnly: plan.VerifyOnly,
		})
	})).Return(result, nil).Once()
}

func (s *DAGExecutorTestSuite) expectComplete(g gateRun, approvalID string, merges []activity.GatePRResult, result activity.GateStepResult) {
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.MatchedBy(func(p activity.GateCompleteParams) bool {
		return p.GateApprovalRef == g.approval(approvalID) && reflect.DeepEqual(p.Merges, merges)
	})).Return(result, nil).Once()
}

func (s *DAGExecutorTestSuite) expectMaterialize(g gateRun, approvalID string, merges []activity.GatePRResult, result activity.GateMaterialized) {
	s.env.OnActivity("MaterializeGateApproval", mock.Anything, mock.MatchedBy(func(p activity.GateMaterializeParams) bool {
		return p.GateApprovalRef == g.approval(approvalID) && reflect.DeepEqual(p.Merges, merges)
	})).Return(result, nil).Once()
}

func (s *DAGExecutorTestSuite) expectCompleteWithIssues(
	g gateRun, approvalID string, merges []activity.GatePRResult, issues []activity.GateIssueResult, result activity.GateStepResult,
) {
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.MatchedBy(func(p activity.GateCompleteParams) bool {
		return p.GateApprovalRef == g.approval(approvalID) && reflect.DeepEqual(p.Merges, merges) && reflect.DeepEqual(p.Issues, issues)
	})).Return(result, nil).Once()
}

func (s *DAGExecutorTestSuite) expectRefuse(g gateRun, approvalID string, reason func(string) bool, merges []activity.GatePRResult) {
	s.env.OnActivity("RefuseGateApproval", mock.Anything, mock.MatchedBy(func(p activity.GateRefuseParams) bool {
		return p.GateApprovalRef == g.approval(approvalID) && reason(p.Reason) && reflect.DeepEqual(p.Merges, merges)
	})).Return(nil).Once()
}

func (s *DAGExecutorTestSuite) assertCompleted() {
	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// startedActivities records every started activity attempt, in order, with its info and the
// workflow clock's time.
type startedActivities struct {
	mu    sync.Mutex
	order []string
	infos map[string][]temporalactivity.Info
	at    map[string][]time.Time
}

func (r *startedActivities) of(name string) ([]temporalactivity.Info, []time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]temporalactivity.Info(nil), r.infos[name]...), append([]time.Time(nil), r.at[name]...)
}

func (r *startedActivities) sequence() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.order...)
}

// recordStarts is the suite's one activity-started listener; hook, if set, runs after recording.
func (s *DAGExecutorTestSuite) recordStarts(hook func(info *temporalactivity.Info)) *startedActivities {
	r := &startedActivities{infos: map[string][]temporalactivity.Info{}, at: map[string][]time.Time{}}
	s.env.SetOnActivityStartedListener(func(info *temporalactivity.Info, _ context.Context, _ converter.EncodedValues) {
		r.mu.Lock()
		r.order = append(r.order, info.ActivityType.Name)
		r.infos[info.ActivityType.Name] = append(r.infos[info.ActivityType.Name], *info)
		r.at[info.ActivityType.Name] = append(r.at[info.ActivityType.Name], s.env.Now())
		r.mu.Unlock()
		if hook != nil {
			hook(info)
		}
	})
	return r
}

// gaps returns the time between consecutive attempts.
func gaps(at []time.Time) []time.Duration {
	var out []time.Duration
	for i := 1; i < len(at); i++ {
		out = append(out, at[i].Sub(at[i-1]))
	}
	return out
}

// assertBackoff checks each retry waited the expected backoff, allowing the wall-clock drift the
// test environment adds while an activity runs.
func (s *DAGExecutorTestSuite) assertBackoff(at []time.Time, want ...time.Duration) {
	got := gaps(at)
	s.Require().Len(got, len(want), "retry gaps %v", got)
	for i := range want {
		s.GreaterOrEqual(got[i], want[i], "retry gap %d", i)
		s.Less(got[i], want[i]+time.Second, "retry gap %d", i)
	}
}

// The literal, not asyncFinalizeMode: a changed const must fail here, not at the API's match.
var asyncMode = func() *string { m := "async"; return &m }()

func onePRPlan() (activity.GatePlan, activity.GatePRResult) {
	repo, pr := uuid.New(), uuid.New()
	plan := activity.GatePlan{
		Outcome:     activity.GatePlanProceed,
		Compares:    []activity.GateCompare{{GitRepoID: repo, OwnerRepo: "acme/app", Branch: "main", BaseSha: "abc123"}},
		PRs:         []activity.GatePR{{RowID: pr, OwnerRepo: "acme/app", Number: 7, Label: "app", PRURL: "https://github.com/acme/app/pull/7"}},
		MergeMethod: "squash",
	}
	return plan, activity.GatePRResult{RowID: pr, Kind: "MERGED", MergeSha: "def456"}
}

// TestHumanGateFinalizeCompletes: an approval carrying an approval id is finalized in three
// steps, and the API's result completes the gate; the API persisted the decision, not the workflow.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeCompletes() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "done", `{"shot.png":"runs/x/shot.png"}`)
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{
		Compares: []activity.GateCompareResult{{GitRepoID: plan.Compares[0].GitRepoID}},
		Merges:   []activity.GatePRResult{merged},
	})
	s.expectComplete(g, "s1", []activity.GatePRResult{merged}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: `{"shot.png":"runs/x/shot.png"}`,
	})
	s.decisionReads(g, "no_decision")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
	s.Equal([]activity.GateRef{{RunID: g.runID, NodeExecutionID: g.exec}}, s.claimedRefs())

	// The option sets: API steps on this workflow's queue, the GitHub step on the run's Worker.
	for name, want := range map[string]time.Duration{
		"ClaimHeldApproval": time.Minute, "PlanGateFinalize": time.Minute, "CompleteGateFinalize": 5 * time.Minute,
	} {
		infos, _ := starts.of(name)
		s.Require().Len(infos, 1, name)
		s.Equal(want, infos[0].StartToCloseTimeout, name)
		s.NotEqual(finalizeWorkerQueue, infos[0].TaskQueue, name)
	}
	gh, _ := starts.of("RunGateGitHubSteps")
	s.Require().Len(gh, 1)
	s.Equal(finalizeWorkerQueue, gh[0].TaskQueue)
	s.Equal(10*time.Minute, gh[0].StartToCloseTimeout)
	s.Equal(time.Minute, gh[0].HeartbeatTimeout)
}

// TestHumanGateFinalizeHolds: a main that moved holds the approval; the gate completes with the
// API's hold note and guidance, and the route decision the API persisted fires.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeHolds() {
	g := s.newGateRun(3600)
	plan, _ := onePRPlan()
	compares := []activity.GateCompareResult{{GitRepoID: plan.Compares[0].GitRepoID, AheadBy: 3}}
	guidance := `{"human_guidance.md":"runs/x/human_guidance.md"}`
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "held for a re-check", guidance)
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{Compares: compares, Stale: true})
	s.env.OnActivity("HoldGateApproval", mock.Anything, mock.MatchedBy(func(p activity.GateHoldParams) bool {
		return p.GateApprovalRef == g.approval("s1") && reflect.DeepEqual(p.Compares, compares)
	})).Return(activity.GateStepResult{
		Outcome: activity.GateStepHeld, Result: "held for a re-check", AttachmentRefs: guidance,
	}, nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
	holds, _ := starts.of("HoldGateApproval")
	s.Require().Len(holds, 1)
	s.Equal(time.Minute, holds[0].StartToCloseTimeout)
}

// TestHumanGateFinalizePlanHoldSkipsTheWorker: a repo already known stale holds the approval
// without asking GitHub anything.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizePlanHoldSkipsTheWorker() {
	g := s.newGateRun(3600)

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "held: no recorded base", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", activity.GatePlan{Outcome: activity.GatePlanHold, Reason: "no recorded base"})
	s.env.OnActivity("HoldGateApproval", mock.Anything, mock.MatchedBy(func(p activity.GateHoldParams) bool {
		return p.GateApprovalRef == g.approval("s1") && len(p.Compares) == 0
	})).Return(activity.GateStepResult{
		Outcome: activity.GateStepHeld, Result: "held: no recorded base", AttachmentRefs: "{}",
	}, nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RunGateGitHubSteps", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeWithNothingForGitHubSkipsTheWorker: a plan with no compare and no pull
// request, as a roadmap-only gate's, completes without waiting on a Worker.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWithNothingForGitHubSkipsTheWorker() {
	g := s.newGateRun(3600)

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "roadmap written", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", activity.GatePlan{
		Outcome: activity.GatePlanProceed, Compares: []activity.GateCompare{}, PRs: []activity.GatePR{},
	})
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.MatchedBy(func(p activity.GateCompleteParams) bool {
		return p.GateApprovalRef == g.approval("s1") && len(p.Merges) == 0
	})).Return(activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "roadmap written", AttachmentRefs: "{}",
	}, nil).Once()
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RunGateGitHubSteps", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeRefusedThenReapproved: a refused approval sends the gate back to waiting
// with a fresh full timeout, and the next approval finalizes.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeRefusedThenReapproved() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()
	// The second approval lands 100 minutes in: past the gate's first hour, inside an hour from
	// the refusal at 50 minutes. Only a timeout restarted in full at the refusal admits it.
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RefuseGateApproval" {
			s.signalGate(g, 50*time.Minute, "approved", "s2")
		}
	})

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "done", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", activity.GatePlan{Outcome: activity.GatePlanRefused, Reason: "the roadmap has an empty title"})
	s.expectRefuse(g, "s1", func(r string) bool { return r == "the roadmap has an empty title" }, nil)
	s.expectPlan(g, "s2", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{Merges: []activity.GatePRResult{merged}})
	s.expectComplete(g, "s2", []activity.GatePRResult{merged}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}",
	})
	s.decisionReads(g, "approved")
	s.signalGate(g, 50*time.Minute, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "PlanGateFinalize", 2)
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestHumanGateHeldApprovalClaimedOnOpen: a held approval is finalized the moment its gate
// reopens, with no signal.
func (s *DAGExecutorTestSuite) TestHumanGateHeldApprovalClaimedOnOpen() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()
	s.heldApproval = "s9"

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "done", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s9", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{Merges: []activity.GatePRResult{merged}})
	s.expectComplete(g, "s9", []activity.GatePRResult{merged}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}",
	})
	s.decisionReads(g, "approved")

	s.runGate(g)

	s.assertCompleted()
	s.Equal([]activity.GateRef{{RunID: g.runID, NodeExecutionID: g.exec}}, s.claimedRefs())
}

// TestHumanGateFinalizeVerifyOnlyPlanReachesTheWorker: a gate that approves itself on arrival
// hands the Worker its verify-only plan unchanged, with no merge method, and the pull requests
// found merged complete the gate.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeVerifyOnlyPlanReachesTheWorker() {
	g := s.newGateRun(3600)
	row := uuid.New()
	plan := activity.GatePlan{
		Outcome:  activity.GatePlanProceed,
		Compares: []activity.GateCompare{},
		PRs: []activity.GatePR{{
			RowID: row, OwnerRepo: "acme/app", Number: 7, Label: "app", PRURL: "https://github.com/acme/app/pull/7",
			DefaultBranch: "main",
		}},
		VerifyOnly: true,
	}
	at := time.Date(2026, 10, 11, 9, 30, 0, 0, time.UTC)
	found := activity.GatePRResult{RowID: row, Kind: "ALREADY_MERGED", MergedAt: &at}
	s.heldApproval = "s1"

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "delivered", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.MatchedBy(func(p activity.GateGitHubParams) bool {
		return reflect.DeepEqual(p, activity.GateGitHubParams{
			RunID: g.runID, NodeExecutionID: g.exec, Compares: plan.Compares, PRs: plan.PRs, VerifyOnly: true,
		})
	})).Return(activity.GateGitHubResult{Merges: []activity.GatePRResult{found}}, nil).Once()
	s.expectComplete(g, "s1", []activity.GatePRResult{found}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "delivered", AttachmentRefs: "{}",
	})
	s.decisionReads(g, "approved")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeWorkerFailureRefuses: a GitHub step that exhausts its retries refuses the
// approval, and the gate waits for the next decision.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWorkerFailureRefuses() {
	g := s.newGateRun(3600)
	plan, _ := onePRPlan()
	starts := s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RefuseGateApproval" {
			s.signalGate(g, time.Minute, "rereview", "")
		}
	})

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).
		Return(activity.GateGitHubResult{}, errors.New("github is unreachable"))
	s.expectRefuse(g, "s1", func(r string) bool { return r == gitHubKeptFailing }, nil)
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "rereview"
	})).Return(nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
	_, at := starts.of("RunGateGitHubSteps")
	s.assertBackoff(at, 5*time.Second, 10*time.Second, 20*time.Second, 40*time.Second)
}

const (
	gitHubKeptFailing = "Finalizing could not reach GitHub: the GitHub step kept failing. Approve again to retry."
	gitHubTooSlow     = "Finalizing could not reach GitHub: the GitHub step did not finish in time."
	gitHubNoWorker    = "Finalizing could not start: no Worker picked up the GitHub step."
)

// refusesOnGitHubStepError runs an approval whose GitHub step fails with workerErr on every
// attempt and checks the reason the reviewer is shown, then closes the gate with a rereview.
func (s *DAGExecutorTestSuite) refusesOnGitHubStepError(workerErr error, attempts int, wantReason string) {
	g := s.newGateRun(3600)
	plan, _ := onePRPlan()
	var reason string
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RefuseGateApproval" {
			s.signalGate(g, time.Minute, "rereview", "")
		}
	})

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).Return(activity.GateGitHubResult{}, workerErr)
	s.env.OnActivity("RefuseGateApproval", mock.Anything, mock.MatchedBy(func(p activity.GateRefuseParams) bool {
		return p.GateApprovalRef == g.approval("s1")
	})).Return(func(_ context.Context, p activity.GateRefuseParams) error {
		reason = p.Reason
		return nil
	}).Once()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.Anything).Return(nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "RunGateGitHubSteps", attempts)
	s.Equal(wantReason, reason)
}

// TestHumanGateFinalizeRefusalReasonLeavesOutWorkerDetails: the Worker's error text can name
// internal URLs and addresses, so the reason a reviewer reads names only the failure's class.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeRefusalReasonLeavesOutWorkerDetails() {
	s.refusesOnGitHubStepError(errors.New(`fetch github token: api request failed: `+
		`Get "http://api.example.test:8080/worker/runs/r1/github-token": dial tcp 192.0.2.10:8080: connect: connection refused`),
		5, gitHubKeptFailing)
}

// TestHumanGateFinalizeWorkerNeverPickedUpRefuses: with no Worker polling the run's queue, the
// GitHub step times out waiting to start, is not retried, and the approval is refused.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWorkerNeverPickedUpRefuses() {
	s.Equal(10*time.Minute, gateGitHubActivityOptions(finalizeWorkerQueue).ScheduleToStartTimeout)
	s.refusesOnGitHubStepError(temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_SCHEDULE_TO_START, nil), 1, gitHubNoWorker)
}

// TestHumanGateFinalizeWorkerTooSlowRefuses: a GitHub step that keeps missing its heartbeat is
// retried, then refused as too slow.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWorkerTooSlowRefuses() {
	s.refusesOnGitHubStepError(temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_HEARTBEAT, nil), 5, gitHubTooSlow)
}

// TestHumanGateFinalizeWorkerRefusalRecordsItsMerges: a Worker refusal after a partial merge
// hands the API the merges already made, so they are recorded before the approval is voided.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWorkerRefusalRecordsItsMerges() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RefuseGateApproval" {
			s.signalGate(g, time.Minute, "rereview", "")
		}
	})

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{
		Refused: "acme/app#8 has conflicts", Merges: []activity.GatePRResult{merged},
	})
	s.expectRefuse(g, "s1", func(r string) bool { return r == "acme/app#8 has conflicts" }, []activity.GatePRResult{merged})
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "rereview"
	})).Return(nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeHoldRefusedAtCapWaitsAgain: a hold past the re-check cap comes back
// refused; the API already sent the gate back, so the workflow waits without refusing again.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeHoldRefusedAtCapWaitsAgain() {
	g := s.newGateRun(3600)
	plan, _ := onePRPlan()
	compares := []activity.GateCompareResult{{GitRepoID: plan.Compares[0].GitRepoID, AheadBy: 1}}
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "HoldGateApproval" {
			s.signalGate(g, time.Minute, "rereview", "")
		}
	})

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{Compares: compares, Stale: true})
	s.env.OnActivity("HoldGateApproval", mock.Anything, mock.Anything).Return(activity.GateStepResult{
		Outcome: activity.GateStepRefused, Reason: "the default branch moved again after 2 re-check rounds",
	}, nil).Once()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "rereview"
	})).Return(nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeRejectedCompleteFailsTheNode: an API step the API rejects outright fails
// the node once, instead of retrying or sending the gate back to waiting.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeRejectedCompleteFailsTheNode() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()

	s.expectGateOpened(g)
	s.expectGateFailed(g, "finalize approval")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectGitHubSteps(g, plan, activity.GateGitHubResult{Merges: []activity.GatePRResult{merged}})
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.Anything).Return(activity.GateStepResult{},
		temporal.NewNonRetryableApplicationError("complete: 409 approval is not finalizing", "GateFinalizeRejected", nil))
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "CompleteGateFinalize", 1)
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizePlanErrorFailsTheNodeAfterRetries: an API step that keeps failing is
// retried with backoff, then fails the node.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizePlanErrorFailsTheNodeAfterRetries() {
	g := s.newGateRun(3600)
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectGateFailed(g, "finalize approval")
	s.anyOtherStatusWrite()
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).
		Return(activity.GatePlan{}, errors.New("plan: 503 Service Unavailable"))
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	_, at := starts.of("PlanGateFinalize")
	s.assertBackoff(at, 2*time.Second, 4*time.Second, 8*time.Second, 16*time.Second)
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
}

// TestHumanGateRunCancelledWhileFinalizing: cancelling the run mid-finalize ends the workflow
// without refusing or completing the approval; the run's end voids it on the API.
func (s *DAGExecutorTestSuite) TestHumanGateRunCancelledWhileFinalizing() {
	g := s.newGateRun(3600)
	plan, merged := onePRPlan()
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RunGateGitHubSteps" {
			s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, time.Minute)
		}
	})

	s.expectGateOpened(g)
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "skipped"
	})).Return(nil).Once()
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).
		Return(activity.GateGitHubResult{Merges: []activity.GatePRResult{merged}}, nil).After(time.Hour)
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestGateVersionCheckRefusesPreMarkerHistories pins the version range a gate passes to GetVersion
// for "async-gate-finalize". The SDK's own check against that range is what refuses a history
// whose gate opened before the marker, by name at the call, instead of a later mismatch.
func (s *DAGExecutorTestSuite) TestGateVersionCheckRefusesPreMarkerHistories() {
	g := s.newGateRun(3600)
	// Not .Maybe(): AfterTest's AssertExpectations is what fails a gate that skips this call.
	s.env.OnGetVersion("async-gate-finalize", workflow.Version(1), workflow.Version(1)).Return(workflow.Version(1)).Once()

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "approved"
	})).Return(nil).Once()
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "")

	s.runGate(g)

	s.assertCompleted()
}

// TestHumanGateSignalWithoutApprovalIdOnAsyncGate_isFinal: a decision with no approval id, which
// the API sends for everything but an approval to finalize, is final: it is recorded as the
// node's decision and no finalize is planned.
func (s *DAGExecutorTestSuite) TestHumanGateSignalWithoutApprovalIdOnAsyncGate_isFinal() {
	g := s.newGateRun(3600)

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "rereview"
	})).Return(nil).Once()
	s.decisionReads(g, "rereview")
	s.signalGate(g, 0, "rereview", "")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// --- Split finalize: the API writes the roadmap, the Worker files the issues it asked for ---

// roadmapIssue returns a plan that proceeds with nothing to merge but writes a roadmap, and the
// one task-issue request the write step hands back.
func roadmapIssue() (activity.GatePlan, time.Time, activity.GateIssue) {
	since := time.Date(2026, 10, 14, 9, 0, 0, 0, time.UTC)
	issue := activity.GateIssue{TaskID: uuid.New(), GitRepoID: uuid.New(), OwnerRepo: "acme/app", Title: "Add logging", Body: "body"}
	return activity.GatePlan{Outcome: activity.GatePlanProceed, WritesRoadmap: true}, since, issue
}

// TestHumanGateFinalizeWritesRoadmapThenFilesIssuesOnTheWorker: a plan that writes a roadmap runs
// the write step on the orchestrator queue, files the requested issue on the run's Worker queue
// with the GitHub step's options, and completes with the Worker's per-task result.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWritesRoadmapThenFilesIssuesOnTheWorker() {
	g := s.newGateRun(3600)
	plan, since, issue := roadmapIssue()
	filed := activity.GateIssueResult{TaskID: issue.TaskID, Number: 1, URL: "https://github.com/acme/app/issues/1"}
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectCompleteWithIssues(g, "s1", nil, []activity.GateIssueResult{filed}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}",
	})
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{issue}})
	s.env.OnActivity("FileGateIssues", mock.Anything, mock.MatchedBy(func(p activity.GateIssueParams) bool {
		return p.RunID == g.runID && p.NodeExecutionID == g.exec && p.Since.Equal(since) &&
			reflect.DeepEqual(p.Issues, []activity.GateIssue{issue})
	})).Return(activity.GateIssuesResult{Issues: []activity.GateIssueResult{filed}}, nil).Once()
	s.decisionReads(g, "no_decision")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	materialize, _ := starts.of("MaterializeGateApproval")
	s.Require().Len(materialize, 1)
	s.Equal(5*time.Minute, materialize[0].StartToCloseTimeout)
	s.NotEqual(finalizeWorkerQueue, materialize[0].TaskQueue)
	fileIssues, _ := starts.of("FileGateIssues")
	s.Require().Len(fileIssues, 1)
	s.Equal(finalizeWorkerQueue, fileIssues[0].TaskQueue)
	s.Equal(10*time.Minute, fileIssues[0].StartToCloseTimeout)
	s.Equal(time.Minute, fileIssues[0].HeartbeatTimeout)
}

// TestHumanGateFinalizeNoIssuesSkipsTheWorkerIssueStep: a write step that asks for no issues
// completes without ever scheduling the Worker's issue step.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeNoIssuesSkipsTheWorkerIssueStep() {
	g := s.newGateRun(3600)
	plan, since, _ := roadmapIssue()

	s.expectGateOpened(g)
	s.expectCompleteWithIssues(g, "s1", nil, []activity.GateIssueResult{}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "roadmap written", AttachmentRefs: "{}",
	})
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{}})
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "FileGateIssues", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeIssueStepNeverPickedUpStillCompletes: with no Worker polling the run's
// queue, the issue step times out waiting to start and the gate still completes, with every
// requested task recorded as not filed for a fixed reason.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeIssueStepNeverPickedUpStillCompletes() {
	g := s.newGateRun(3600)
	plan, since, issue := roadmapIssue()

	s.expectGateOpened(g)
	s.expectCompleteWithIssues(g, "s1", nil,
		[]activity.GateIssueResult{{TaskID: issue.TaskID, Failure: "no Worker picked up the issue step"}},
		activity.GateStepResult{Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}"})
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{issue}})
	s.env.OnActivity("FileGateIssues", mock.Anything, mock.Anything).
		Return(activity.GateIssuesResult{}, temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_SCHEDULE_TO_START, nil))
	s.decisionReads(g, "no_decision")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "FileGateIssues", 1)
}

// TestHumanGateFinalizeIssueStepKeepsFailingStillCompletes: an issue step that exhausts its
// retries still completes the gate, with every requested task recorded as not filed.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeIssueStepKeepsFailingStillCompletes() {
	g := s.newGateRun(3600)
	plan, since, issue := roadmapIssue()
	starts := s.recordStarts(nil)

	s.expectGateOpened(g)
	s.expectCompleteWithIssues(g, "s1", nil,
		[]activity.GateIssueResult{{TaskID: issue.TaskID, Failure: "the issue step kept failing"}},
		activity.GateStepResult{Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}"})
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{issue}})
	s.env.OnActivity("FileGateIssues", mock.Anything, mock.Anything).
		Return(activity.GateIssuesResult{}, errors.New("github is unreachable"))
	s.decisionReads(g, "no_decision")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	_, at := starts.of("FileGateIssues")
	s.assertBackoff(at, 5*time.Second, 10*time.Second, 20*time.Second, 40*time.Second)
}

// TestHumanGateFinalizeWritesRoadmapFalseTakesOneStepComplete: a plan with writesRoadmap false
// takes the one-step complete, never runs the write or issue steps, and never calls GetVersion
// for the gate-issues marker, which a history records only on the roadmap-writing path.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeWritesRoadmapFalseTakesOneStepComplete() {
	g := s.newGateRun(3600)
	var markerChecked bool
	s.env.OnGetVersion(gateIssuesOnWorkerChange, workflow.Version(1), workflow.Version(1)).
		Run(func(mock.Arguments) { markerChecked = true }).Return(workflow.Version(1)).Maybe()

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "merged", "{}")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", activity.GatePlan{Outcome: activity.GatePlanProceed, WritesRoadmap: false})
	s.env.OnActivity("CompleteGateFinalize", mock.Anything, mock.MatchedBy(func(p activity.GateCompleteParams) bool {
		return p.GateApprovalRef == g.approval("s1") && len(p.Merges) == 0 && len(p.Issues) == 0
	})).Return(activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "merged", AttachmentRefs: "{}",
	}, nil).Once()
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.False(markerChecked, "a gate that writes no roadmap must not record the gate-issues marker")
	s.env.AssertActivityNotCalled(s.T(), "MaterializeGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "FileGateIssues", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeIssuesVersionCheckRefusesPreMarkerHistories pins the version range a
// roadmap-writing plan passes to GetVersion for the gate-issues marker. The SDK's own check
// against that range is what refuses a history recorded before the marker, by name at the call.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeIssuesVersionCheckRefusesPreMarkerHistories() {
	g := s.newGateRun(3600)
	plan, since, _ := roadmapIssue()
	// Not .Maybe(): AfterTest's AssertExpectations is what fails a roadmap gate that skips this call.
	s.env.OnGetVersion(gateIssuesOnWorkerChange, workflow.Version(1), workflow.Version(1)).Return(workflow.Version(1)).Once()

	s.expectGateOpened(g)
	s.expectCompleteWithIssues(g, "s1", nil, []activity.GateIssueResult{}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "roadmap written", AttachmentRefs: "{}",
	})
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{}})
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
}

// TestHumanGateFinalizeRejectedPlanFailsTheNode: a plan the client rejects outright, as it does
// one without writesRoadmap, fails the node once instead of retrying or completing in one step.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeRejectedPlanFailsTheNode() {
	g := s.newGateRun(3600)

	s.expectGateOpened(g)
	s.expectGateFailed(g, "plan carries no writesRoadmap")
	s.anyOtherStatusWrite()
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).Return(activity.GatePlan{},
		temporal.NewNonRetryableApplicationError("plan gate finalize: plan carries no writesRoadmap", "GateFinalizeRejected", nil))
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "PlanGateFinalize", 1)
	s.env.AssertActivityNotCalled(s.T(), "MaterializeGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeRejectedMaterializeFailsTheNode: an API step the API rejects outright
// fails the node once, instead of retrying or sending the gate back to waiting.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeRejectedMaterializeFailsTheNode() {
	g := s.newGateRun(3600)
	plan, _, _ := roadmapIssue()

	s.expectGateOpened(g)
	s.expectGateFailed(g, "finalize approval")
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("MaterializeGateApproval", mock.Anything, mock.Anything).Return(activity.GateMaterialized{},
		temporal.NewNonRetryableApplicationError("materialize: 409 approval is not finalizing", "GateFinalizeRejected", nil))
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNumberOfCalls(s.T(), "MaterializeGateApproval", 1)
	s.env.AssertActivityNotCalled(s.T(), "FileGateIssues", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateFinalizeCancelledDuringIssueStepAbandons: cancelling the run mid-issue-step ends
// the gate's wait without completing the approval; the run's end voids it on the API.
func (s *DAGExecutorTestSuite) TestHumanGateFinalizeCancelledDuringIssueStepAbandons() {
	g := s.newGateRun(3600)
	plan, since, issue := roadmapIssue()
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "FileGateIssues" {
			s.env.RegisterDelayedCallback(func() { s.env.SignalWorkflow(SignalCancel, nil) }, time.Minute)
		}
	})

	s.expectGateOpened(g)
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == g.exec && p.Status == "skipped"
	})).Return(nil).Once()
	s.anyOtherStatusWrite()
	s.expectPlan(g, "s1", plan)
	s.expectMaterialize(g, "s1", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{issue}})
	s.env.OnActivity("FileGateIssues", mock.Anything, mock.Anything).
		Return(activity.GateIssuesResult{}, nil).After(time.Hour)
	s.signalGate(g, 0, "approved", "s1")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// gateWaitAlone runs one gate's wait outside DAGExecutorWorkflow, whose loop has no
// branch for a cancelled workflow, and reports whether the wait sent a completion.
func gateWaitAlone(ctx workflow.Context, runID, execID, nodeID uuid.UUID) (bool, error) {
	return waitAlone(ctx, runID, execID, nodeID, new(bool), nil)
}

func waitAlone(
	ctx workflow.Context, runID, execID, nodeID uuid.UUID, finalizing *bool, intake *gateIntake,
) (bool, error) {
	completionCh := workflow.NewBufferedChannel(ctx, 1)
	humanCh := workflow.GetSignalChannel(ctx, SignalHumanDecisionPrefix+execID.String())
	dbCtx := workflow.WithActivityOptions(ctx, workflow.ActivityOptions{StartToCloseTimeout: time.Minute})
	var acts *activity.Activities
	returned := false
	workflow.Go(ctx, func(gCtx workflow.Context) {
		waitForHumanDecision(gCtx, dbCtx, humanCh, completionCh, acts, runID, execID, nodeID, 3600, finalizeWorkerQueue,
			finalizing, intake)
		returned = true
	})
	waitCtx, _ := workflow.NewDisconnectedContext(ctx)
	if err := workflow.Await(waitCtx, func() bool { return returned }); err != nil {
		return false, err
	}
	var c nodeCompletion
	return completionCh.ReceiveAsync(&c), nil
}

// TestHumanGateCancelledWorkflowAbandonsFinalize: a workflow cancelled while the Worker merges
// ends the gate's wait without refusing or completing the approval, and without a completion.
func (s *DAGExecutorTestSuite) TestHumanGateCancelledWorkflowAbandonsFinalize() {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	plan, merged := onePRPlan()
	s.recordStarts(func(info *temporalactivity.Info) {
		if info.ActivityType.Name == "RunGateGitHubSteps" {
			s.env.RegisterDelayedCallback(s.env.CancelWorkflow, time.Minute)
		}
	})
	s.expectPlan(g, "s1", plan)
	s.env.OnActivity("RunGateGitHubSteps", mock.Anything, mock.Anything).
		Return(activity.GateGitHubResult{Merges: []activity.GatePRResult{merged}}, nil).After(time.Hour)
	s.signalGate(g, 0, "approved", "s1")

	s.env.ExecuteWorkflow(gateWaitAlone, g.runID, g.exec, g.node)

	s.True(s.env.IsWorkflowCompleted())
	var sent bool
	s.NoError(s.env.GetWorkflowResult(&sent))
	s.False(sent, "a cancelled finalize sent a completion")
	s.env.AssertActivityNotCalled(s.T(), "RefuseGateApproval", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "CompleteGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateCancelledWorkflowWhileWaitingSendsNothing: a workflow cancelled while the gate
// waits ends the wait without persisting a decision nobody made.
func (s *DAGExecutorTestSuite) TestHumanGateCancelledWorkflowWhileWaitingSendsNothing() {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	s.env.RegisterDelayedCallback(s.env.CancelWorkflow, time.Minute)

	s.env.ExecuteWorkflow(gateWaitAlone, g.runID, g.exec, g.node)

	s.True(s.env.IsWorkflowCompleted())
	var sent bool
	s.NoError(s.env.GetWorkflowResult(&sent))
	s.False(sent, "a cancelled wait sent a completion")
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestHumanGateHeldClaimGivesUpFailsTheNode: at version 1 of heldClaimFailsNodeChange (the
// default unstubbed GetVersion answer in tests), a held-approval claim that cannot finish fails
// the gate's node instead of leaving it waiting. No plan is ever made -- there is no approval id
// to finalize -- and the run reaches awaiting_retry like any other failed node.
func (s *DAGExecutorTestSuite) TestHumanGateHeldClaimGivesUpFailsTheNode() {
	g := s.newGateRun(3600)
	s.heldApprovalErr = errors.New("api error 500: database unavailable")

	s.expectGateOpened(g)
	s.expectGateFailed(g, "claim held approval")
	s.anyOtherStatusWrite()

	var sawAwaitingRetry bool
	s.env.SetOnActivityStartedListener(func(info *temporalactivity.Info, _ context.Context, args converter.EncodedValues) {
		if info.ActivityType.Name != "UpdateWorkflowRunStatus" {
			return
		}
		var p activity.UpdateRunStatusParams
		if args.Get(&p) == nil && p.RunID == g.runID && p.Status == "awaiting_retry" {
			sawAwaitingRetry = true
		}
	})

	s.runGate(g)

	s.assertCompleted()
	s.True(sawAwaitingRetry, "run never reached awaiting_retry")
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateHeldClaimGivesUpConsumesNoSignal: a gate whose held-approval claim gave up sends
// its failure and ends its wait, so a decision already buffered on the gate's channel is never
// taken as that gate's decision. Every started activity is recorded, mocked or not, so a wait
// that fell through to the decision loop would show its SetNodeDecision here.
func (s *DAGExecutorTestSuite) TestHumanGateHeldClaimGivesUpConsumesNoSignal() {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	s.heldApprovalErr = errors.New("api error 500: database unavailable")
	starts := s.recordStarts(nil)
	s.signalGate(g, 0, "approved", "")

	s.env.ExecuteWorkflow(gateWaitAlone, g.runID, g.exec, g.node)

	s.True(s.env.IsWorkflowCompleted())
	var sent bool
	s.NoError(s.env.GetWorkflowResult(&sent))
	s.True(sent, "a claim that gave up sent no completion")
	s.NotEmpty(starts.sequence())
	for _, name := range starts.sequence() {
		s.Equal("ClaimHeldApproval", name, "the gate's wait ran a step past its failed claim")
	}
}

// TestHumanGateHeldClaimGivesUpBeforeTheMarkerWaits: a history recorded before
// heldClaimFailsNodeChange existed replays the old behaviour -- a claim that cannot finish logs
// a warning and the gate keeps waiting, decided by a signal.
func (s *DAGExecutorTestSuite) TestHumanGateHeldClaimGivesUpBeforeTheMarkerWaits() {
	g := s.newGateRun(3600)
	s.heldApprovalErr = errors.New("api error 500: database unavailable")
	// Not .Maybe(): AfterTest's AssertExpectations is what fails a gate that skips this call.
	s.env.OnGetVersion(heldClaimFailsNodeChange, workflow.DefaultVersion, workflow.Version(1)).
		Return(workflow.DefaultVersion).Once()

	s.expectGateOpened(g)
	s.expectGateCompleted(g, "reviewer feedback", "{}")
	s.anyOtherStatusWrite()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == g.exec && p.Decision == "approved"
	})).Return(nil).Once()
	s.decisionReads(g, "approved")
	s.signalGate(g, 0, "approved", "")

	s.runGate(g)

	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// TestHumanGateCancelledWhileClaimingHeldAbandons: a run cancelled while the held-approval claim
// is still retrying ends the gate's wait without a failed write or a completion -- the same
// abandonment every other gate step gives a cancelled run.
func (s *DAGExecutorTestSuite) TestHumanGateCancelledWhileClaimingHeldAbandons() {
	g := gateRun{runID: s.dagRunID(), node: uuid.New(), exec: uuid.New()}
	s.heldApprovalErr = errors.New("api error 500: database unavailable")
	// Lands inside the claim's own retry backoff (attempts at t=0s, 2s, 6s, 14s, 30s), well
	// before the fifth attempt would exhaust and report back to the workflow.
	s.env.RegisterDelayedCallback(s.env.CancelWorkflow, time.Second)

	s.env.ExecuteWorkflow(gateWaitAlone, g.runID, g.exec, g.node)

	s.True(s.env.IsWorkflowCompleted())
	var sent bool
	s.NoError(s.env.GetWorkflowResult(&sent))
	s.False(sent, "a cancelled claim sent a completion")
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
}

// TestIssueStepFailure_NamesOnlyTheFailureClass: each class gets its fixed text, and the error's
// own text, which can carry the run's GitHub token, never reaches the gate's note.
func TestIssueStepFailure_NamesOnlyTheFailureClass(t *testing.T) {
	const secret = "ghs_secret_in_the_error"
	cases := map[string]struct {
		err  error
		want string
	}{
		"never picked up": {
			temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_SCHEDULE_TO_START, errors.New(secret)),
			"no Worker picked up the issue step",
		},
		"heartbeat timeout": {
			temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_HEARTBEAT, errors.New(secret)),
			"the issue step did not finish in time",
		},
		"start to close timeout": {
			temporal.NewTimeoutError(enumspb.TIMEOUT_TYPE_START_TO_CLOSE, errors.New(secret)),
			"the issue step did not finish in time",
		},
		"anything else": {errors.New(secret), "the issue step kept failing"},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			got := issueStepFailure(c.err)
			assert.Equal(t, c.want, got)
			assert.NotContains(t, got, secret)
		})
	}
}
