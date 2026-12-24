package workflow

import (
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// TestHumanGateTimeout_RetryViaApproval verifies: when a human gate times out
// and enters awaiting_retry, a subsequent human-decision signal on the original
// exec ID that carries no approval id -- a late final decision -- triggers a retry
// with the decision pre-applied.
// Graph: A (human, 1s timeout) — single entry node, no edges.
func (s *DAGExecutorTestSuite) TestHumanGateTimeout_RetryViaApproval() {
	nodeA := uuid.New()
	execA := uuid.New()  // first execution (will time out)
	execA2 := uuid.New() // retry execution
	runID := s.dagRunID()

	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "Review", "executorType": "human", "timeoutSeconds": 1, "isEntrypoint": true}
		],
		"edges": []
	}`

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil)
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil)
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	// SetupTest registers a nil *Activities, so these best-effort activities the
	// completion path schedules run for real and panic unless stubbed -- and the
	// panic's retries starve the run of its deadline under load.
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()

	// First execution created
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 1
	})).Return(execA, nil).Once()

	// Retry execution created (from human-decision signal in retry loop)
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 2
	})).Return(execA2, nil).Once()

	// SetNodeDecision called for the retry execution
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == execA2 && p.Decision == "approved"
	})).Return(nil).Once()

	// GetNodeDecision called during completion for retry execution —
	// returns "approved" because SetNodeDecision persisted it earlier.
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == execA2
	})).Return("approved", nil).Once()

	// After the 1s timeout, send human-decision signal on the ORIGINAL exec ID.
	// This simulates the user clicking approve after the gate timed out.
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execA.String(), HumanDecisionSignal{
			NodeExecutionID: execA.String(),
			Decision:        "approved",
			Feedback:        "Looks good (late approval)",
		})
	}, 2*time.Second) // 2s > 1s timeout, so gate times out first

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1,
		WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// TestCancelStep5ToleratesDeleteAgentJob404 verifies that when Step 5 (cancel cleanup)
// calls DeleteAgentJob and it returns a 404-like error (already deleted by api-server),
// the workflow still completes successfully.
func (s *DAGExecutorTestSuite) TestCancelStep5ToleratesDeleteAgentJob404() {
	nodeA := uuid.New()
	execA := uuid.New()
	runID := s.dagRunID()

	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "A", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true}
		],
		"edges": []
	}`

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil)
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil)
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()

	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA
	})).Return(execA, nil).Once()

	s.env.OnActivity("LoadPredecessorInputs", mock.Anything, mock.Anything).Return(map[string]string{}, nil).Maybe()
	s.env.OnActivity("LoadRequiredInputArtifacts", mock.Anything, mock.Anything).Return(activity.LoadRequiredInputArtifactsResult{}, nil).Maybe()
	s.env.OnActivity("LoadReviewHistoryJSON", mock.Anything, mock.Anything).Return("[]", nil).Maybe()

	// Fire the cancel from the node activity's own invocation. .Run executes when
	// ExecuteAINodeFromSnapshot is dispatched — which only happens after the loop's
	// top-of-iteration cancel drain — so the cancel can never precede dispatch. .After
	// then holds the activity in-flight (tracker.status == "running") while the cancel
	// is delivered, so Step 5's cleanup dispatches DeleteAgentJob.
	//
	// The previous form scheduled the cancel on a fixed virtual-time delay racing a
	// real-clock activity delay; on a loaded runner the cancel fired before dispatch and
	// ExecuteAINodeFromSnapshot was never called. Triggering the cancel from dispatch
	// removes the race.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.Anything).
		Run(func(mock.Arguments) {
			s.env.SignalWorkflow("cancel", nil)
		}).
		After(time.Second).Return(activity.CallbackResult{}, nil)

	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()

	// DeleteAgentJob returns an error (simulates api-server already deleted it — 404).
	// .Once() (not .Maybe()) enforces the call is actually made by Step 5's cancel
	// cleanup path — the test fails if DeleteAgentJob is never dispatched. The RunID
	// match pins the params Step 5 actually sends, not just that some call happened.
	// The workflow must still complete successfully despite the 404 error.
	s.env.OnActivity("DeleteAgentJob", mock.Anything, mock.MatchedBy(func(p activity.DeleteAgentJobParams) bool {
		return p.RunID == runID && p.NodeExecutionID == execA
	})).Return(fmt.Errorf("resource not found: 404")).Once()

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1,
		WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	// Workflow must complete without error despite DeleteAgentJob 404
	s.NoError(s.env.GetWorkflowError())
}

// TestScriptNodeRetry_RefreshesSnapshot verifies: when a script node fails and
// is retried, the workflow re-fetches the graph snapshot so that GitRepo changes
// (e.g. updated test_command) take effect on the retried execution.
// Graph: A (script, entrypoint) — single node, no edges.
func (s *DAGExecutorTestSuite) TestScriptNodeRetry_RefreshesSnapshot() {
	nodeA := uuid.New()
	execA := uuid.New()  // first execution (will fail)
	execA2 := uuid.New() // retry execution
	runID := s.dagRunID()

	oldCommand := "npm run test"
	newCommand := "npm install && npm run test"

	snapshotWithCommand := func(cmd string) string {
		return fmt.Sprintf(`{
			"nodes": [
				{
					"templateNodeId": "%s",
					"label": "test",
					"executorType": "script",
					"timeoutSeconds": 300,
					"configOverrides": {"command": "{run.test_command}", "needs_branch": "true"},
					"isEntrypoint": true
				}
			],
			"edges": [],
			"inputs": {"test_command": "%s", "repo_url": "https://github.com/example/repo"}
		}`, nodeA.String(), cmd)
	}

	oldSnapshot := snapshotWithCommand(oldCommand)
	newSnapshot := snapshotWithCommand(newCommand)

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil)
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("LoadPredecessorInputs", mock.Anything, mock.Anything).Return(map[string]string{}, nil).Maybe()
	s.env.OnActivity("LoadRequiredInputArtifacts", mock.Anything, mock.Anything).Return(activity.LoadRequiredInputArtifactsResult{}, nil).Maybe()
	s.env.OnActivity("FetchPodLogs", mock.Anything, mock.Anything).Return("", nil).Maybe()
	// Unmocked, the nil-registered real impls panic and their retries starve the run under load.
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == execA2
	})).Return("passed", nil).Once()
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.Anything).Return("", nil).Maybe()

	// First GetGraphRuntime → old snapshot (workflow start)
	// Second GetGraphRuntime → new snapshot (retry refresh)
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(oldSnapshot, nil).Once()
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(newSnapshot, nil).Once()

	// First execution created
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 1
	})).Return(execA, nil).Once()

	// First execution fails — activity returns a zero CallbackResult and an error
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == nodeA && p.Node.Command == oldCommand
	})).Return(activity.CallbackResult{}, fmt.Errorf("script failed (exit 127)")).Once()

	// Retry execution created
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 2
	})).Return(execA2, nil).Once()

	// Retry execution succeeds with the NEW command
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.TemplateNodeID == nodeA && p.Node.Command == newCommand
	})).Return(activity.CallbackResult{}, nil).Once()

	// Send retry signal after the first execution fails
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{
			TemplateNodeID: nodeA.String(),
		})
	}, 1*time.Second)

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1,
		WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// TestModelEffortResolution_RetryNodeSignal_PreservesReviewPassAcrossRetry
// covers Part 2 step 7(e) (first half) of the accompanying spec:
// an operator-triggered retry of a failed node's first review pass (via
// SignalRetryNode) advances the DB-facing `iteration` counter (so the new
// node_execution row gets a fresh, unique value) but must NOT advance
// `reviewPass` — the retried execution still resolves the first-iteration
// model/effort, not the subsequent-iteration configuration.
func (s *DAGExecutorTestSuite) TestModelEffortResolution_RetryNodeSignal_PreservesReviewPassAcrossRetry() {
	nodeA := uuid.New()
	execA1 := uuid.New() // first execution (will fail)
	execA2 := uuid.New() // retry execution

	runID := s.dagRunID()

	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "A", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true, "model": "static-model", "configOverrides": {"effort": "static-effort", "model_first_iteration": "opus-x", "effort_first_iteration": "xhigh", "model_subsequent_iteration": "sonnet-y", "effort_subsequent_iteration": "high"}}
		],
		"edges": []
	}`

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil)
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil).Maybe()
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("LoadPredecessorInputs", mock.Anything, mock.Anything).Return(map[string]string{}, nil).Maybe()
	s.env.OnActivity("LoadRequiredInputArtifacts", mock.Anything, mock.Anything).Return(activity.LoadRequiredInputArtifactsResult{}, nil).Maybe()
	s.env.OnActivity("LoadReviewHistoryJSON", mock.Anything, mock.Anything).Return("[]", nil).Maybe()
	s.env.OnActivity("FetchPodLogs", mock.Anything, mock.Anything).Return("", nil).Maybe()
	s.env.OnActivity("DeleteAgentJob", mock.Anything, mock.Anything).Return(nil).Maybe()
	// Unmocked, the nil-registered real impls panic and their retries starve the run under load.
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()

	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 1
	})).Return(execA1, nil).Once()
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 2
	})).Return(execA2, nil).Once()

	// First attempt (reviewPass == 1, iteration 1): resolves the first-iteration
	// config, then fails, sending the node into the awaiting_retry state.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.NodeExecutionID == execA1 && p.Node.Iteration == 1 && p.Node.Model == "opus-x" && p.Node.Effort == "xhigh"
	})).Return(activity.CallbackResult{}, fmt.Errorf("boom")).Once()

	// Retried attempt (iteration 2, but reviewPass STILL == 1 — this is an infra
	// retry, not a review decision): must still resolve the first-iteration
	// config, not the subsequent-iteration one.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.NodeExecutionID == execA2 && p.Node.Iteration == 2 && p.Node.Model == "opus-x" && p.Node.Effort == "xhigh"
	})).Return(activity.CallbackResult{}, nil).Once()

	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == execA2
	})).Return("no_decision", nil).Once()

	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{
			TemplateNodeID: nodeA.String(),
		})
	}, time.Millisecond*10)

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1,
		WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// TestModelEffortResolution_PauseHeartbeatTimeoutRecovery_PreservesReviewPass
// covers Part 2 step 7(e) (second half): a heartbeat timeout that
// fires after a deliberate pause is treated as an infra-retry re-queue (see
// dag_executor.go's pauseInterrupted handling), not a failure. The re-queued
// execution's `iteration` advances (fresh DB row, same as any retry) but
// `reviewPass` must not — the re-queued attempt still resolves the
// first-iteration model/effort.
func (s *DAGExecutorTestSuite) TestModelEffortResolution_PauseHeartbeatTimeoutRecovery_PreservesReviewPass() {
	nodeA := uuid.New()
	execA := uuid.New()
	execA2 := uuid.New()
	runID := s.dagRunID()

	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "A", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true, "model": "static-model", "configOverrides": {"effort": "static-effort", "model_first_iteration": "opus-x", "effort_first_iteration": "xhigh", "model_subsequent_iteration": "sonnet-y", "effort_subsequent_iteration": "high"}}
		],
		"edges": []
	}`

	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(nil)
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil)
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("FetchPodLogs", mock.Anything, mock.Anything).Return("", nil).Maybe()
	s.env.OnActivity("LoadPredecessorInputs", mock.Anything, mock.Anything).Return(map[string]string{}, nil).Maybe()
	s.env.OnActivity("LoadRequiredInputArtifacts", mock.Anything, mock.Anything).Return(activity.LoadRequiredInputArtifactsResult{}, nil).Maybe()
	s.env.OnActivity("LoadReviewHistoryJSON", mock.Anything, mock.Anything).Return("[]", nil).Maybe()
	s.env.OnActivity("DeleteAgentJob", mock.Anything, mock.Anything).Return(nil).Maybe()
	// Unmocked, the nil-registered real impls panic and their retries starve the run under load.
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()

	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 1
	})).Return(execA, nil).Once()

	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == nodeA && p.Iteration == 2
	})).Return(execA2, nil).Once()

	// First execution: resolves the first-iteration config, then "times out"
	// (simulated heartbeat timeout) after the pause/resume cycle below.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.NodeExecutionID == execA
	})).After(500*time.Millisecond).Return(activity.CallbackResult{}, fmt.Errorf("heartbeat timeout"))

	// Re-queued execution (iteration 2, reviewPass STILL 1): must still resolve
	// the first-iteration config, not the subsequent-iteration one.
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
		return p.Identity.NodeExecutionID == execA2 && p.Node.Model == "opus-x" && p.Node.Effort == "xhigh"
	})).Return(activity.CallbackResult{}, nil)

	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == execA && p.Status == "paused"
	})).Return(nil).Once()
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == execA && p.Status == "invalidated"
	})).Return(nil).Once()
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == execA2 && p.Status == "completed"
	})).Return(nil).Once()

	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == execA2
	})).Return("no_decision", nil).Once()

	// Pause at 50 ms, resume at 100 ms (well before the 500 ms timeout) — same
	// timing as TestResumeBeforeHeartbeatTimeout.
	s.pauseResumeAfterStart(execA, 50*time.Millisecond, 100*time.Millisecond)

	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1,
		WorkerTaskQueue: testWorkerQueue,
	})

	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// The two gates a late approval must not pre-decide: Final Approval merges the run's pull
// requests on approval, Approve Plan seeds the run's Task set and deletes the Tasks it leaves out.
const (
	finalApprovalGate = "final_approval"
	approvePlanGate   = "approve_plan"
)

// TestHumanGateTimeout_LateApprovalReopensFinalApproval: a late approval on a timed-out Final
// Approval retries the gate undecided, and the reviewer's next approval merges the pull request.
func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateApprovalReopensFinalApproval() {
	g, g2 := s.lateApprovalReopens(finalApprovalGate)
	plan, merged := onePRPlan()
	s.expectPlan(g2, "a2", plan)
	s.expectGitHubSteps(g2, plan, activity.GateGitHubResult{
		Compares: []activity.GateCompareResult{{GitRepoID: plan.Compares[0].GitRepoID}},
		Merges:   []activity.GatePRResult{merged},
	})
	s.expectComplete(g2, "a2", []activity.GatePRResult{merged}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}",
	})
	s.decisionReads(g2, "approved")
	s.recordUnexpectedDecisionSteps()

	s.runGate(g)

	s.assertReopened(g, g2)
}

// TestHumanGateTimeout_LateApprovalReopensApprovePlan: a late approval on a timed-out Approve Plan
// retries the gate undecided, and the reviewer's next approval runs the write step that seeds the
// Task set and deletes the Tasks the plan leaves out.
func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateApprovalReopensApprovePlan() {
	g, g2 := s.lateApprovalReopens(approvePlanGate)
	plan, since, _ := roadmapIssue()
	s.expectPlan(g2, "a2", plan)
	s.expectMaterialize(g2, "a2", nil, activity.GateMaterialized{Since: since, Issues: []activity.GateIssue{}})
	s.expectCompleteWithIssues(g2, "a2", nil, []activity.GateIssueResult{}, activity.GateStepResult{
		Outcome: activity.GateStepCompleted, Result: "done", AttachmentRefs: "{}",
	})
	s.decisionReads(g2, "approved")
	s.recordUnexpectedDecisionSteps()

	s.runGate(g)

	s.assertReopened(g, g2)
}

// lateApprovalReopens stubs a gate that times out, takes a late approval "a1" on its first
// execution's channel, reopens as g2 and is approved there as "a2". The finalize steps of "a2"
// are left to the caller.
func (s *DAGExecutorTestSuite) lateApprovalReopens(label string) (gateRun, gateRun) {
	g := s.newLabeledGateRun(label, 1)
	g2 := gateRun{runID: g.runID, node: g.node, exec: uuid.New()}

	s.expectRetryExecution(g, g2.exec)
	s.expectGateOpened(g)
	s.expectGateFailed(g, "timed out")
	s.expectGateOpened(g2)
	s.expectGateCompleted(g2, "done", "{}")
	s.anyOtherStatusWrite()

	// "a1" lands on the first execution's channel after its 1s timeout; "a2" lands after g2
	// opens (~2s) and before g2's own timeout (~3s).
	s.signalGate(g, 2*time.Second, "approved", "a1")
	s.signalGate(g2, 2100*time.Millisecond, "approved", "a2")
	return g, g2
}

// assertReopened checks g2 opened as a fresh gate -- its held-approval claim made, the async wait
// entered -- and that nothing pre-decided it or finalized the late approval.
func (s *DAGExecutorTestSuite) assertReopened(g, g2 gateRun) {
	s.assertCompleted()
	s.env.AssertActivityNotCalled(s.T(), "SetNodeDecision", mock.Anything, mock.Anything)
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.MatchedBy(func(r activity.GateApprovalRef) bool {
		return r.ApprovalID == "a1"
	}))
	s.env.AssertActivityNotCalled(s.T(), "WriteExecutionLog", mock.Anything, logOn(g2.exec, "pre-applied"))
	s.env.AssertActivityCalled(s.T(), "WriteExecutionLog", mock.Anything, logOn(g2.exec, "retried by a late approval"))
	s.Contains(s.claimedRefs(), activity.GateRef{RunID: g.runID, NodeExecutionID: g2.exec})
}

func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateFinalDecisionPreDecidesFinalApproval() {
	s.lateFinalDecisionPreDecides(finalApprovalGate)
}

func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateFinalDecisionPreDecidesApprovePlan() {
	s.lateFinalDecisionPreDecides(approvePlanGate)
}

// lateFinalDecisionPreDecides: a late signal with no approval id -- a final decision, which has
// nothing to finalize -- still pre-decides the retry, never reopening the gate for a reviewer.
func (s *DAGExecutorTestSuite) lateFinalDecisionPreDecides(label string) {
	g := s.newLabeledGateRun(label, 1)
	exec2 := uuid.New()
	s.expectPreDecidedRetry(g, exec2, "rejected")
	s.signalGate(g, 2*time.Second, "rejected", "")

	s.runGate(g)

	s.assertPreDecided(g, exec2)
}

func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateApprovalBeforeTheMarkerPreDecidesFinalApproval() {
	s.lateApprovalBeforeTheMarkerPreDecides(finalApprovalGate)
}

func (s *DAGExecutorTestSuite) TestHumanGateTimeout_LateApprovalBeforeTheMarkerPreDecidesApprovePlan() {
	s.lateApprovalBeforeTheMarkerPreDecides(approvePlanGate)
}

// lateApprovalBeforeTheMarkerPreDecides: a history recorded before lateApprovalReopensGateChange
// existed replays the old commands -- a late approval pre-decides the retry. GetVersion is pinned
// to DefaultVersion, as a replayed history with no marker answers it.
func (s *DAGExecutorTestSuite) lateApprovalBeforeTheMarkerPreDecides(label string) {
	g := s.newLabeledGateRun(label, 1)
	exec2 := uuid.New()
	// Not .Maybe(): AfterTest's AssertExpectations fails a late approval that never asks.
	s.env.OnGetVersion(lateApprovalReopensGateChange, workflow.DefaultVersion, workflow.Version(1)).
		Return(workflow.DefaultVersion).Once()
	s.expectPreDecidedRetry(g, exec2, "approved")
	s.signalGate(g, 2*time.Second, "approved", "a1")

	s.runGate(g)

	s.assertPreDecided(g, exec2)
}

// assertPreDecided checks exec2 completed on the decision it was retried with: no held-approval
// claim and no finalize, as the gate never reopened.
func (s *DAGExecutorTestSuite) assertPreDecided(g gateRun, exec2 uuid.UUID) {
	s.assertCompleted()
	s.env.AssertActivityCalled(s.T(), "WriteExecutionLog", mock.Anything, logOn(exec2, "pre-applied"))
	s.env.AssertActivityNotCalled(s.T(), "WriteExecutionLog", mock.Anything, logOn(exec2, "retried by a late approval"))
	s.NotContains(s.claimedRefs(), activity.GateRef{RunID: g.runID, NodeExecutionID: exec2})
	s.env.AssertActivityNotCalled(s.T(), "PlanGateFinalize", mock.Anything, mock.Anything)
}

// expectRetryExecution answers the late signal's retry with exec2, iteration 2 of g's gate.
func (s *DAGExecutorTestSuite) expectRetryExecution(g gateRun, exec2 uuid.UUID) {
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.MatchedBy(func(p activity.CreateNodeExecParams) bool {
		return p.TemplateNodeID == g.node && p.Iteration == 2
	})).Return(exec2, nil).Once()
}

// expectPreDecidedRetry pins the retry a pre-applied late decision takes: exec2 is decided with
// decision and completes, and its awaiting_human write carries no finalize mode, as the gate
// never reopens for a reviewer.
func (s *DAGExecutorTestSuite) expectPreDecidedRetry(g gateRun, exec2 uuid.UUID, decision string) {
	s.expectRetryExecution(g, exec2)
	s.expectGateOpened(g)
	s.expectGateFailed(g, "timed out")
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == exec2 && p.Status == "awaiting_human" && p.FinalizeMode == nil
	})).Return(nil).Once()
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.MatchedBy(func(p activity.UpdateNodeExecStatusParams) bool {
		return p.NodeExecutionID == exec2 && p.Status == "completed"
	})).Return(nil).Once()
	s.anyOtherStatusWrite()

	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.SetNodeDecisionParams) bool {
		return p.NodeExecutionID == exec2 && p.Decision == decision
	})).Return(nil).Once()
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.MatchedBy(func(p activity.GetNodeDecisionParams) bool {
		return p.NodeExecutionID == exec2
	})).Return(decision, nil).Once()
	s.recordUnexpectedDecisionSteps()
}

// recordUnexpectedDecisionSteps must follow a test's own expectations for these activities: the
// test environment records only calls to a mocked activity, so without it AssertActivityNotCalled
// on either passes whatever the workflow does.
func (s *DAGExecutorTestSuite) recordUnexpectedDecisionSteps() {
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("PlanGateFinalize", mock.Anything, mock.Anything).Return(activity.GatePlan{},
		temporal.NewNonRetryableApplicationError("unexpected PlanGateFinalize", "Unexpected", nil)).Maybe()
}

func logOn(exec uuid.UUID, contains string) interface{} {
	return mock.MatchedBy(func(p activity.WriteExecutionLogParams) bool {
		return p.NodeExecutionID == exec && strings.Contains(p.Message, contains)
	})
}
