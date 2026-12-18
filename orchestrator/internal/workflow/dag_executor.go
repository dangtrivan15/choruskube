package workflow

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
	enumspb "go.temporal.io/api/enums/v1"
	"go.temporal.io/sdk/log"
	"go.temporal.io/sdk/temporal"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/prompt"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

const TaskQueue = "choruskube"

// runStatusBlocked is the run status written when a `blocked` end edge fired and nothing failed.
const runStatusBlocked = "blocked"

// DAGExecutorParams contains everything needed to execute a workflow run.
// Phase 2: SingleNode is kept for backwards compatibility but ignored when nil.
type DAGExecutorParams struct {
	RunID        uuid.UUID
	GraphVersion int
	OrgSlug      string // Org slug for object storage path isolation; empty = legacy paths
	// WorkerTaskQueue is the queue for this run's Worker activities; required, and the
	// workflow refuses a run without one.
	WorkerTaskQueue      string
	RunInputArtifactRefs string            // NEW: JSON string from workflow_run.input_artifact_refs; "" or "{}" = no run-level inputs
	SingleNode           *SingleNodeParams // Deprecated: Phase 1 only
}

type SingleNodeParams struct {
	TemplateNodeID uuid.UUID
	PromptTemplate string
	Image          string
	InputArtifacts map[string]string
	Variables      map[string]string
}

// nodeCompletion is sent on the completion channel when a node finishes
type nodeCompletion struct {
	nodeID uuid.UUID
	// execID is the pass that finished. Newer input can replace a busy pass, and a completion
	// handled for its successor would complete that one with the stale pass's result.
	execID       uuid.UUID
	result       string
	err          error
	artifactRefs string // AI nodes: artifact refs from callback
	errorMessage string // from CallbackResult.ErrorMessage
	// Set when the agent reported a quota hit rather than a result.
	rateLimited         bool
	resumeAt            time.Time
	sessionID           string
	sessionArtifactPath string
}

// nodeTracker tracks in-workflow state for each activated node
type nodeTracker struct {
	status    string // pending, running, awaiting_human, completed, failed
	result    *string
	execID    uuid.UUID
	iteration int
	// reviewPass counts genuine review-decision passes for a self-looping review
	// node, distinct from `iteration` (which also advances on operator retries and
	// pause/heartbeat-timeout recovery — see SignalRetryNode and the pause-recovery
	// path below). It advances ONLY at the back-edge self-loop site (when the
	// target node was previously "completed"); every other nodeTracker construction
	// site carries the prior tracker's reviewPass forward unchanged. Model/effort
	// resolution for the new iteration-aware config_overrides keys reads reviewPass,
	// not iteration, so an infra retry of a review node's first pass does not
	// silently downgrade it to the cheaper subsequent-iteration configuration.
	reviewPass   int
	errorMessage *string // from completion
	artifactRefs string  // from completion
	preDecision  string  // pre-supplied decision from retry-with-approval (skip human wait)
	preFeedback  string  // pre-supplied feedback from retry-with-approval
	// activatedAt is the run's completion count when an edge activated this pass. A retry, requeue
	// or replacement of the pass keeps it: a fresh count would make the pass wait again on
	// predecessors that already completed into it. The other three record this tracker's own completion.
	activatedAt int
	completedAt int
	firedTo     []uuid.UUID
	firedEdges  []uuid.UUID
	// sessionID and sessionArtifactPath carry a session parked by a previous
	// iteration into ExecuteAINodeFromSnapshotParams, so the next pod resumes
	// the same agent session instead of starting over. Empty for every
	// tracker except the one created by the rate-limited re-queue path.
	sessionID           string
	sessionArtifactPath string
	// stopWait ends a human gate's open wait for its decision; nil when no wait is open, as for an
	// agent pass or a pre-decided gate.
	stopWait workflow.CancelFunc
	// finalizing is set by the gate's wait while an approval is applied. Such a gate is answered:
	// replacing it would leave the approval's merges or roadmap applied under an invalidated pass.
	finalizing bool
	// voidedIteration is the row a replacement created and voided because this pass's approval
	// started applying meanwhile. It sits past iteration, so the node's next row must go past it.
	voidedIteration int
	// dropped lists the nodes whose input reached this pass while its approval was applied. The
	// pass never takes it in, so their edges into it must not read as arrived.
	dropped []uuid.UUID
	// supersededWhileApplying names, on the Supervisor's tracker, the nodes whose escalation it answered that ran
	// again while its approval was applied. Refused, the approval leaves the pass waiting again; they are withdrawn then.
	supersededWhileApplying []string
}

// nextIteration is the iteration of the node's next row.
func (t *nodeTracker) nextIteration() int {
	return max(t.iteration, t.voidedIteration) + 1
}

// failNodeAndRun stamps the node and its run terminal with one reason. Returning an error
// from DAGExecutorWorkflow skips the run-status write at the end of it, and nothing else
// closes the run — the workload's own deadline bounds how long its agent runs, but reclaiming
// the workload is not the same as closing the run, and no component reads workflow status
// back from Temporal — so without this the run sits at "running" forever and the reason
// reaches no page an operator looks at.
func failNodeAndRun(ctx, dbCtx workflow.Context, runID, execID uuid.UUID, reason string) {
	var activities *activity.Activities
	workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
		activity.UpdateNodeExecStatusParams{
			RunID:           runID,
			NodeExecutionID: execID,
			Status:          "failed",
			ErrorMessage:    &reason,
		},
	).Get(ctx, nil)
	workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
		activity.WriteExecutionLogParams{
			RunID: runID, NodeExecutionID: execID, Level: "error", Message: reason,
		},
	).Get(ctx, nil)
	workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
		activity.UpdateRunStatusParams{RunID: runID, Status: "failed"},
	).Get(ctx, nil)
}

func DAGExecutorWorkflow(ctx workflow.Context, params DAGExecutorParams) error {
	logger := workflow.GetLogger(ctx)
	logger.Info("Starting DAG executor", "runID", params.RunID)

	// Activity options
	dbOpts := workflow.ActivityOptions{
		StartToCloseTimeout: 30 * time.Second,
		RetryPolicy:         &temporal.RetryPolicy{MaximumAttempts: 3},
	}
	dbCtx := workflow.WithActivityOptions(ctx, dbOpts)

	var activities *activity.Activities

	// Without a queue every agent step would land on this workflow's own queue and fail there.
	// The failed status is written here because returning early skips every later status write.
	if params.WorkerTaskQueue == "" {
		workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
			activity.UpdateRunStatusParams{RunID: params.RunID, Status: "failed"}).Get(ctx, nil)
		return temporal.NewNonRetryableApplicationError(
			"run has no Worker task queue", "MissingWorkerTaskQueue", nil)
	}

	// Workload activities are dispatched wherever this run's agent steps run; every other
	// activity reads or writes app data and stays on this workflow's own queue.
	workloadOpts := dbOpts
	workloadOpts.TaskQueue = params.WorkerTaskQueue
	workloadCtx := workflow.WithActivityOptions(ctx, workloadOpts)

	// Step 1: Mark run as running
	if err := workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
		activity.UpdateRunStatusParams{RunID: params.RunID, Status: "running"},
	).Get(ctx, nil); err != nil {
		return fmt.Errorf("update run status to running: %w", err)
	}

	// Step 1b: Initialize run log in object storage
	if err := workflow.ExecuteActivity(dbCtx, activities.InitRunLog,
		activity.InitRunLogParams{RunID: params.RunID, OrgSlug: params.OrgSlug},
	).Get(ctx, nil); err != nil {
		return fmt.Errorf("init run log: %w", err)
	}

	// Step 2: Load graph snapshot
	var snapshotJSON string
	if err := workflow.ExecuteActivity(dbCtx, activities.GetGraphRuntime,
		params.RunID,
	).Get(ctx, &snapshotJSON); err != nil {
		return fmt.Errorf("load graph snapshot: %w", err)
	}

	snap, err := ParseSnapshot(snapshotJSON)
	if err != nil {
		return err
	}
	// The failed status is written here because returning early skips every later status write.
	if HasUndeclaredEdges(snap) {
		workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
			activity.UpdateRunStatusParams{RunID: params.RunID, Status: "failed"}).Get(ctx, nil)
		return temporal.NewNonRetryableApplicationError(UndeclaredKindMessage, "UndeclaredEdgeKind", nil)
	}

	// Parse run-level input artifact refs for injection into every AI node's config.json
	runInputArtifacts := map[string]string{}
	if params.RunInputArtifactRefs != "" && params.RunInputArtifactRefs != "{}" {
		var rawRefs map[string]string
		if err := json.Unmarshal([]byte(params.RunInputArtifactRefs), &rawRefs); err != nil {
			logger.Warn("Failed to unmarshal RunInputArtifactRefs; run-level inputs will be skipped",
				"runID", params.RunID, "error", err)
		} else {
			for filename, objectPath := range rawRefs {
				runInputArtifacts["run_input/"+filename] = objectPath
			}
		}
	}

	// Initialize node tracking
	nodes := make(map[uuid.UUID]*nodeTracker)
	// completions orders activations against completions; see nodeTracker.activatedAt.
	completions := 0

	// Step 3: Create node_execution rows for entry nodes
	entryNodes := FindEntryNodes(snap)
	if len(entryNodes) == 0 {
		return fmt.Errorf("no entry nodes found in graph")
	}
	for _, node := range entryNodes {
		var execID uuid.UUID
		if err := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
			activity.CreateNodeExecParams{
				WorkflowRunID:  params.RunID,
				TemplateNodeID: node.TemplateNodeID,
				GraphVersion:   params.GraphVersion,
				Iteration:      1,
				Label:          node.Label,
			},
		).Get(ctx, &execID); err != nil {
			return fmt.Errorf("create entry node execution for %s: %w", node.Label, err)
		}
		nodes[node.TemplateNodeID] = &nodeTracker{
			status: "pending", execID: execID, iteration: 1, reviewPass: 1,
		}
	}

	// Pause/resume/cancel handling
	paused := false
	cancelled := false
	blockedEnd := false
	pauseInterrupted := make(map[uuid.UUID]struct{})
	pauseCh := workflow.GetSignalChannel(ctx, SignalPause)
	resumeCh := workflow.GetSignalChannel(ctx, SignalResume)
	cancelCh := workflow.GetSignalChannel(ctx, SignalCancel)

	// Completion channel for tracking node completions
	completionCh := workflow.NewChannel(ctx)

	// requeueCh wakes the main loop when a background park-and-resume coroutine (see
	// the completionCh.rateLimited branch below) finishes updating the nodes map.
	// It carries no completion semantics — the node hasn't finished, it's only been
	// requeued — so it's a separate channel from completionCh rather than a flag on
	// nodeCompletion: reusing completionCh here would run the freshly-requeued node
	// through the same edge-evaluation/decision-reading logic real completions get.
	requeueCh := workflow.NewChannel(ctx)

	// reopenedCh carries the execution of a Supervisor pass waiting again after its approval was refused, so the
	// main loop withdraws the escalations superseded while that approval was applied, between completions.
	reopenedCh := workflow.NewChannel(ctx)

	var reportedEdges map[uuid.UUID]EdgeState

	// Step 4: Main execution loop
	for {
		// 4a: Check for cancel signal (non-blocking drain)
		for {
			var sig interface{}
			if !cancelCh.ReceiveAsync(&sig) {
				break
			}
			cancelled = true
		}
		if cancelled {
			logger.Info("Workflow cancelled")
			break
		}

		// Check for pause signal (non-blocking drain)
		for {
			var sig interface{}
			ok := pauseCh.ReceiveAsync(&sig)
			if !ok {
				break
			}
			paused = true
			workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
				activity.UpdateRunStatusParams{RunID: params.RunID, Status: "paused"},
			).Get(ctx, nil)
		}

		// When the run is paused, stamp running non-human nodes as "paused"
		// and delete their K8s jobs. This complements the api-server's pauseRun() cleanup;
		// both sides are idempotent (api-server returns 204 even on 404).
		if paused {
			for nodeID, tracker := range nodes {
				if tracker.status == "running" {
					snapshotNode, ok := GetNodeByID(snap, nodeID)
					if !ok || snapshotNode.ExecutorType == "human" {
						continue
					}
					// Stamp node as paused before deleting the job so any in-flight callback
					// hits the 409 guard rather than advancing the node out of paused state.
					if stampErr := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID:           params.RunID,
							NodeExecutionID: tracker.execID,
							Status:          "paused",
						},
					).Get(ctx, nil); stampErr != nil {
						logger.Warn("UpdateNodeExecutionStatus(paused) failed (non-fatal)",
							"nodeID", nodeID, "execID", tracker.execID, "err", stampErr)
					} else {
						pauseInterrupted[tracker.execID] = struct{}{}
					}
					// Delete the K8s job (idempotent; job may already be gone if api-server beat us).
					if cleanErr := workflow.ExecuteActivity(workloadCtx, activities.DeleteAgentJob,
						activity.DeleteAgentJobParams{RunID: params.RunID, NodeExecutionID: tracker.execID},
					).Get(ctx, nil); cleanErr != nil {
						logger.Warn("DeleteAgentJob on pause failed (non-fatal)",
							"nodeID", nodeID,
							"execID", tracker.execID,
							"err", cleanErr)
					}
				}
			}
		}

		// Block if paused — listen for both resume and cancel
		if paused {
			logger.Info("Workflow paused, waiting for resume or cancel")
			pauseSelector := workflow.NewSelector(ctx)
			pauseSelector.AddReceive(resumeCh, func(ch workflow.ReceiveChannel, more bool) {
				ch.Receive(ctx, nil)
				paused = false
			})
			pauseSelector.AddReceive(cancelCh, func(ch workflow.ReceiveChannel, more bool) {
				ch.Receive(ctx, nil)
				cancelled = true
				paused = false
			})
			pauseSelector.Select(ctx)

			if cancelled {
				logger.Info("Workflow cancelled while paused")
			} else {
				workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
					activity.UpdateRunStatusParams{RunID: params.RunID, Status: "running"},
				).Get(ctx, nil)
				logger.Info("Workflow resumed")
			}
		}

		// 4b: Find ready nodes
		readyNodes := FindReadyNodes(snap, nodes)
		reportedEdges = reportEdgeStates(ctx, dbCtx, params.RunID, snap, nodes, reportedEdges)

		// 4c: Check termination
		runningCount := 0
		for _, tracker := range nodes {
			if tracker.status == "running" || tracker.status == "awaiting_human" {
				runningCount++
			}
		}
		if len(readyNodes) == 0 && runningCount == 0 {
			// Check if any nodes failed — offer retry opportunity
			var failedNodeIDs []uuid.UUID
			for nodeID, tracker := range nodes {
				if tracker.status == "failed" {
					failedNodeIDs = append(failedNodeIDs, nodeID)
				}
			}

			// A pending node left now never runs; completing the run would report it as done.
			if len(failedNodeIDs) == 0 && !cancelled {
				if stuck := pendingNodes(snap, nodes); len(stuck) > 0 {
					rule := newJoinRule(snap, nodes)
					for _, stuckID := range stuck {
						failStuckNode(ctx, dbCtx, params, snap, rule, stuckID)
						failedNodeIDs = append(failedNodeIDs, stuckID)
					}
				}
			}

			if len(failedNodeIDs) == 0 || cancelled {
				break // all completed or cancelled
			}

			// Enter awaiting_retry mode
			retryDeadline := workflow.Now(ctx).Add(7 * 24 * time.Hour)
			workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
				activity.UpdateRunStatusParams{RunID: params.RunID, Status: "awaiting_retry"},
			).Get(ctx, nil)

			// Log retry availability for each failed node
			for _, failedID := range failedNodeIDs {
				failedTracker := nodes[failedID]
				failedNode, _ := GetNodeByID(snap, failedID)
				workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
					activity.WriteExecutionLogParams{
						RunID: params.RunID, NodeExecutionID: failedTracker.execID, Level: "info",
						Message: fmt.Sprintf("Retry available until %s (7 days). Use the Retry button to re-run this node.",
							retryDeadline.UTC().Format("2006-01-02 15:04 UTC")),
					},
				).Get(ctx, nil)
				logger.Info("Node awaiting retry", "node", failedNode.Label, "deadline", retryDeadline)
			}

			// Wait for retry signal, cancel, or timeout
			retryTimerCtx, retryTimerCancel := workflow.WithCancel(ctx)
			retryTimeout := workflow.NewTimer(retryTimerCtx, 7*24*time.Hour)
			retryCh := workflow.GetSignalChannel(ctx, SignalRetryNode)

			timedOut := false
			retrySelector := workflow.NewSelector(ctx)

			retrySelector.AddReceive(retryCh, func(ch workflow.ReceiveChannel, more bool) {
				var signal RetryNodeSignal
				ch.Receive(ctx, &signal)

				templateNodeID, err := uuid.Parse(signal.TemplateNodeID)
				if err != nil {
					logger.Error("Invalid retry signal", "templateNodeId", signal.TemplateNodeID)
					return
				}

				tracker, exists := nodes[templateNodeID]
				if !exists || tracker.status != "failed" {
					logger.Warn("Retry signal for non-failed node", "templateNodeId", signal.TemplateNodeID)
					return
				}

				retryTimerCancel()

				// Re-fetch the snapshot so retries pick up GitRepo changes
				// (e.g. updated test_command). This is a new activity invocation,
				// so Temporal executes it rather than replaying the original.
				var refreshedJSON string
				if err := workflow.ExecuteActivity(dbCtx, activities.GetGraphRuntime,
					params.RunID,
				).Get(ctx, &refreshedJSON); err != nil {
					logger.Error("Failed to refresh snapshot for retry", "error", err)
				} else if refreshed, err := ParseSnapshot(refreshedJSON); err != nil {
					logger.Error("Failed to parse refreshed snapshot", "error", err)
				} else {
					snap = refreshed
				}

				targetNode, _ := GetNodeByID(snap, templateNodeID)
				newIteration := tracker.nextIteration()

				// Create new node execution
				var execID uuid.UUID
				if err := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
					activity.CreateNodeExecParams{
						WorkflowRunID:  params.RunID,
						TemplateNodeID: templateNodeID,
						GraphVersion:   params.GraphVersion,
						Iteration:      newIteration,
						Label:          targetNode.Label,
					},
				).Get(ctx, &execID); err != nil {
					logger.Error("Failed to create retry node execution", "error", err)
					return
				}

				// Reset tracker. reviewPass and activatedAt carry forward unchanged — an
				// operator retry of a failed execution is not a review decision, so it
				// must not advance the counter that gates first-vs-subsequent-iteration
				// model/effort resolution (see nodeTracker.reviewPass), nor make the pass
				// wait again on predecessors that completed into it (see nodeTracker.activatedAt).
				nodes[templateNodeID] = &nodeTracker{
					status:      "pending",
					execID:      execID,
					iteration:   newIteration,
					reviewPass:  tracker.reviewPass,
					activatedAt: tracker.activatedAt,
				}

				// Restore run status
				workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
					activity.UpdateRunStatusParams{RunID: params.RunID, Status: "running"},
				).Get(ctx, nil)

				workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
					activity.WriteExecutionLogParams{
						RunID: params.RunID, NodeExecutionID: execID, Level: "info",
						Message: fmt.Sprintf("Node retried (iteration %d)", newIteration),
					},
				).Get(ctx, nil)

			})

			// Also listen for human-decision signals for failed human nodes.
			// If a human gate timed out but the user later clicks approve,
			// the signal arrives on the original exec's channel. We treat it
			// as "retry this node with the supplied decision".
			for _, fid := range failedNodeIDs {
				failedID := fid // capture loop variable
				failedTracker := nodes[failedID]
				failedNode, _ := GetNodeByID(snap, failedID)
				if failedNode.ExecutorType != "human" {
					continue
				}

				humanCh := workflow.GetSignalChannel(ctx, SignalHumanDecisionPrefix+failedTracker.execID.String())
				retrySelector.AddReceive(humanCh, func(ch workflow.ReceiveChannel, more bool) {
					var signal HumanDecisionSignal
					ch.Receive(ctx, &signal)

					retryTimerCancel()

					newIteration := failedTracker.nextIteration()

					// Create new node execution for the retry
					var execID uuid.UUID
					if err := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
						activity.CreateNodeExecParams{
							WorkflowRunID:  params.RunID,
							TemplateNodeID: failedID,
							GraphVersion:   params.GraphVersion,
							Iteration:      newIteration,
							Label:          failedNode.Label,
						},
					).Get(ctx, &execID); err != nil {
						logger.Error("Failed to create retry node execution", "error", err)
						return
					}

					// Persist the decision on the new execution
					if err := workflow.ExecuteActivity(dbCtx, activities.SetNodeDecision,
						activity.SetNodeDecisionParams{
							RunID:           params.RunID,
							NodeExecutionID: execID,
							Decision:        signal.Decision,
						},
					).Get(ctx, nil); err != nil {
						logger.Error("Failed to set decision on retry execution", "error", err)
						return
					}

					// Reset tracker with pre-decision. reviewPass carries forward
					// unchanged (see nodeTracker.reviewPass) for consistency: this path is
					// gated on ExecutorType == "human" above, so it never reaches an AI
					// review node and reviewPass's own gating never actually applies here —
					// but the invariant is kept uniform across every construction site
					// regardless. activatedAt must carry forward: a timed-out Supervisor is rebuilt
					// here, and a fresh count stops the branches that escalated to it counting as
					// live (joinRule.live), so their joins would run before its route.
					nodes[failedID] = &nodeTracker{
						status:      "pending",
						execID:      execID,
						iteration:   newIteration,
						reviewPass:  failedTracker.reviewPass,
						activatedAt: failedTracker.activatedAt,
						preDecision: signal.Decision,
						preFeedback: signal.Feedback,
					}

					// Restore run status
					workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
						activity.UpdateRunStatusParams{RunID: params.RunID, Status: "running"},
					).Get(ctx, nil)

					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: execID, Level: "info",
							Message: fmt.Sprintf("Node retried via late human approval (iteration %d)", newIteration),
						},
					).Get(ctx, nil)
				})
			}

			retrySelector.AddReceive(cancelCh, func(ch workflow.ReceiveChannel, more bool) {
				ch.Receive(ctx, nil)
				retryTimerCancel()
				cancelled = true
			})

			retrySelector.AddFuture(retryTimeout, func(f workflow.Future) {
				if err := f.Get(ctx, nil); err == nil {
					timedOut = true
					logger.Info("Retry window expired", "runID", params.RunID)
				}
			})

			retrySelector.Select(ctx)

			if cancelled || timedOut {
				if timedOut {
					for _, failedID := range failedNodeIDs {
						failedTracker := nodes[failedID]
						workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
							activity.WriteExecutionLogParams{
								RunID: params.RunID, NodeExecutionID: failedTracker.execID, Level: "warn",
								Message: "Retry window expired after 7 days — finalizing run as failed",
							},
						).Get(ctx, nil)
					}
				}
				break
			}
			// Either retried successfully (node is now pending) or received an invalid
			// signal (bad UUID, non-failed node, DB error). In both cases, re-enter the
			// main loop: retried nodes will be picked up by FindReadyNodes, and invalid
			// signals let the user try again within the same 7-day window.
			continue
		}

		// FindRoutingHub is a scan over the snapshot's nodes; resolved once per fan-out
		// pass here (a Supervisor's label doesn't vary per node) rather than inside the
		// loop below, so every AI node in the batch shares the same lookup.
		supervisorLabel := ""
		if hub, ok := FindRoutingHub(snap); ok {
			supervisorLabel = hub.Label
		}

		// 4d: Fan-out ready nodes
		for _, node := range readyNodes {
			tracker := nodes[node.TemplateNodeID]
			snapshotNode, _ := GetNodeByID(snap, node.TemplateNodeID)

			if snapshotNode.ExecutorType == "human" {
				if tracker.preDecision != "" {
					// Pre-decided via retry — follow normal lifecycle but complete immediately.
					// The decision is already saved to DB by the retry handler.
					tracker.status = "awaiting_human"

					workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Status: "awaiting_human",
						},
					).Get(ctx, nil)
					workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
						activity.UpdateRunStatusParams{RunID: params.RunID, Status: "awaiting_human"},
					).Get(ctx, nil)

					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "info",
							Message: fmt.Sprintf("Human decision pre-applied from previous approval: %s", tracker.preDecision),
						},
					).Get(ctx, nil)

					preResult := tracker.preFeedback
					preNodeID := node.TemplateNodeID
					preExecID := tracker.execID
					workflow.Go(ctx, func(gCtx workflow.Context) {
						completionCh.Send(gCtx, nodeCompletion{
							nodeID:       preNodeID,
							execID:       preExecID,
							result:       preResult,
							artifactRefs: "{}",
						})
					})

				} else {
					// Human node — handle via workflow-level signal
					tracker.status = "awaiting_human"

					// Oldest supported version is 1, so a pre-marker history fails here by name
					// via Temporal's "removed support" error. New runs still record the marker so
					// an older orchestrator build can still replay them.
					workflow.GetVersion(ctx, "async-gate-finalize", 1, 1)
					mode := asyncFinalizeMode
					finalizeMode := &mode

					// Update DB status
					workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Status: "awaiting_human",
							FinalizeMode: finalizeMode,
						},
					).Get(ctx, nil)
					workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
						activity.UpdateRunStatusParams{RunID: params.RunID, Status: "awaiting_human"},
					).Get(ctx, nil)

					// Log: human gate waiting
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "info",
							Message: "Waiting for human decision",
						},
					).Get(ctx, nil)

					// Spawn goroutine to wait for human decision signal on per-node channel
					execID := tracker.execID
					nodeID := node.TemplateNodeID
					timeoutSecs := snapshotNode.TimeoutSeconds
					if timeoutSecs == 0 {
						timeoutSecs = 604800 // default 7 days
					}
					humanCh := workflow.GetSignalChannel(ctx, SignalHumanDecisionPrefix+execID.String())
					waitCtx, stopWait := workflow.WithCancel(ctx)
					tracker.stopWait = stopWait
					finalizing := &tracker.finalizing
					var reopened workflow.Channel
					if hubID, _ := supervisorOf(snap, nodes); hubID == nodeID {
						reopened = reopenedCh
					}
					workflow.Go(waitCtx, func(gCtx workflow.Context) {
						waitForHumanDecision(gCtx, dbCtx, humanCh, completionCh, activities, params.RunID, execID, nodeID, timeoutSecs,
							params.WorkerTaskQueue, finalizing, reopened)
					})
				}

			} else {
				// AI or script node — execute via K8s Job
				tracker.status = "running"

				// Checked here, right after CreateNodeExecution set tracker.execID: a
				// denial needs an existing node execution row to attach its reason to,
				// so an operator has something to read when the step never starts.
				//
				// Version-gated because this adds commands to a path already-open runs
				// have executed: replaying their history against an unguarded call raises
				// a non-determinism error, and the default panic policy blocks that
				// workflow task and retries it forever — the run neither completes nor
				// fails. Runs recorded before this marker keep the old command sequence.
				if workflow.GetVersion(ctx, "check-node-placement", workflow.DefaultVersion, 1) >= 1 {
					var placement activity.CheckNodePlacementResult
					if err := workflow.ExecuteActivity(dbCtx, activities.CheckNodePlacement,
						activity.CheckNodePlacementParams{RunID: params.RunID, NodeExecutionID: tracker.execID},
					).Get(ctx, &placement); err != nil {
						reason := fmt.Sprintf("Placement check failed: %v", err)
						failNodeAndRun(ctx, dbCtx, params.RunID, tracker.execID, reason)
						return err
					}
					if !placement.Allowed {
						failNodeAndRun(ctx, dbCtx, params.RunID, tracker.execID, placement.Reason)
						return fmt.Errorf("node placement denied: %s", placement.Reason)
					}
				}

				vars := buildPromptVariables(snap, nodes, params.RunID, node.TemplateNodeID, tracker.iteration)

				// Load predecessor inputs — API returns transitive predecessors with labels
				var inputVars map[string]string
				workflow.ExecuteActivity(dbCtx, activities.LoadPredecessorInputs,
					activity.LoadPredecessorInputsParams{
						RunID:           params.RunID,
						NodeExecutionID: tracker.execID,
					},
				).Get(ctx, &inputVars)
				for k, v := range inputVars {
					vars[k] = v
				}

				// Resolve the files to materialise under /workspace/in/. Failure here is
				// non-fatal: the run log still names every predecessor artifact, so the agent
				// falls back to the pre-existing `artifact get` path rather than losing the node.
				var inputManifest activity.LoadRequiredInputArtifactsResult
				if err := workflow.ExecuteActivity(dbCtx, activities.LoadRequiredInputArtifacts,
					activity.LoadRequiredInputArtifactsParams{
						RunID:           params.RunID,
						NodeExecutionID: tracker.execID,
					},
				).Get(ctx, &inputManifest); err != nil {
					logger.Warn("Failed to resolve input artifact manifest; agent will fall back to artifact get",
						"nodeExecID", tracker.execID, "error", err)
					inputManifest = activity.LoadRequiredInputArtifactsResult{}
				}

				// Run-level uploads and resolved predecessor/gate files share one manifest.
				// Copied per node so one node's entries cannot leak into the next.
				nodeInputArtifacts := map[string]string{}
				for k, v := range runInputArtifacts {
					nodeInputArtifacts[k] = v
				}
				for k, v := range inputManifest.Artifacts {
					nodeInputArtifacts[k] = v
				}

				promptTemplate := ""
				loopGroup := ""
				executorType := snapshotNode.ExecutorType

				if executorType != "script" {
					// Only AI nodes get prompts and review history
					loopGroup = extractConfigField(snapshotNode.ConfigOverrides, "loop_group")
					if loopGroup != "" {
						var reviewHistoryJSON string
						workflow.ExecuteActivity(dbCtx, activities.LoadReviewHistoryJSON,
							activity.LoadReviewHistoryJSONParams{
								RunID:     params.RunID,
								LoopGroup: loopGroup,
							},
						).Get(ctx, &reviewHistoryJSON)
						vars["review_history"] = reviewHistoryJSON
					}
					if snapshotNode.PromptTemplate != nil {
						promptTemplate = *snapshotNode.PromptTemplate
					}
				}

				// Resolve config override fields with run variables
				command := extractConfigField(snapshotNode.ConfigOverrides, "command")
				if command != "" {
					resolvedCmd, _ := prompt.NewResolver().Resolve(command, vars)
					command = resolvedCmd
				}

				repoURL := ""
				if v, ok := vars["run.repo_url"]; ok {
					repoURL = v
				}

				// Multi-repo config building
				var repos []map[string]interface{}
				needsBranch := extractConfigField(snapshotNode.ConfigOverrides, "needs_branch")
				needsPR := extractConfigField(snapshotNode.ConfigOverrides, "needs_pr")
				repoSessions := extractConfigField(snapshotNode.ConfigOverrides, "repo_sessions")
				effort := extractConfigField(snapshotNode.ConfigOverrides, "effort")

				// Resolve iteration-aware model/effort overrides. Pick the key
				// matching tracker.reviewPass's branch —
				// NOT tracker.iteration, which also advances on operator/pause-recovery
				// retries unrelated to a review decision (see nodeTracker.reviewPass) —
				// and use it only when non-empty; otherwise fall back to the static
				// snapshotNode.Model / flat `effort` value. This is deliberately a
				// per-branch-key-then-fallback check, not a combined "either key
				// present" guard: extractConfigField returns "" for both an absent key
				// and an explicit empty string, so a combined check cannot tell "only
				// one of the pair is configured" from "both are" and would silently
				// resolve to "" on the iteration whose specific key is unset.
				model := snapshotNode.Model
				if tracker.reviewPass == 1 {
					if v := extractConfigField(snapshotNode.ConfigOverrides, "model_first_iteration"); v != "" {
						model = v
					}
					if v := extractConfigField(snapshotNode.ConfigOverrides, "effort_first_iteration"); v != "" {
						effort = v
					}
				} else {
					if v := extractConfigField(snapshotNode.ConfigOverrides, "model_subsequent_iteration"); v != "" {
						model = v
					}
					if v := extractConfigField(snapshotNode.ConfigOverrides, "effort_subsequent_iteration"); v != "" {
						effort = v
					}
				}

				// Per-node turn/retry budget. Travels as a string like every other
				// config override; the agent entrypoint validates it and falls back to
				// its own defaults when unset.
				maxTurns := extractConfigField(snapshotNode.ConfigOverrides, "max_turns")
				maxRetries := extractConfigField(snapshotNode.ConfigOverrides, "max_retries")

				if len(snap.Repos) > 0 {
					for _, r := range snap.Repos {
						repo := map[string]interface{}{
							"id":         r.ID,
							"url":        r.URL,
							"name":       r.Name,
							"local_path": "/workspace/repo/" + r.Name,
						}
						// Without test_command, run-all-tests has nothing to execute and the
						// AI prompts that read repos[].test_command silently no-op.
						if r.TestCommand != "" {
							repo["test_command"] = r.TestCommand
						}
						if len(r.DependsOn) > 0 {
							repo["depends_on"] = r.DependsOn
						}
						if needsBranch == "true" {
							repo["working_branch"] = "choruskube-run-" + params.RunID.String()
						}
						repos = append(repos, repo)
					}
					// Set first repo's URL as default for backwards compat
					if repoURL == "" {
						repoURL = snap.Repos[0].URL
					}
				}

				workingBranch := ""
				if repoURL != "" && needsBranch == "true" && len(repos) == 0 {
					workingBranch = "choruskube-run-" + params.RunID.String()
				}

				// Use node-level timeout from snapshot, falling back to 30 minutes
				timeoutDuration := 30 * time.Minute
				if snapshotNode.TimeoutSeconds > 0 {
					timeoutDuration = time.Duration(snapshotNode.TimeoutSeconds) * time.Second
				}
				// Scale heartbeat: min(15min, timeoutDuration) to avoid heartbeat exceeding overall timeout.
				// Agent ticks every 60s but only POSTs when the agent's output stream advances, so a
				// single long-running tool call (e.g., a multi-minute test) can legitimately
				// go several minutes without a heartbeat. 15min gives that headroom while
				// still detecting true hangs well before the activity StartToCloseTimeout fires.
				heartbeatDuration := 15 * time.Minute
				if timeoutDuration < heartbeatDuration {
					heartbeatDuration = timeoutDuration
				}

				aiOpts := workflow.ActivityOptions{
					ActivityID:          tracker.execID.String(),
					StartToCloseTimeout: timeoutDuration,
					HeartbeatTimeout:    heartbeatDuration, // Agent heartbeats every 60s; scaled to node timeout
					TaskQueue:           params.WorkerTaskQueue,
					RetryPolicy: &temporal.RetryPolicy{
						MaximumAttempts: 1, // No retries for timeout failures — wastes resources
					},
				}
				aiCtx := workflow.WithActivityOptions(ctx, aiOpts)

				execID := tracker.execID
				nodeID := node.TemplateNodeID
				taskID, taskTitle, storyID, storyTitle, epicID, epicTitle := taskContextFields(snap)
				future := workflow.ExecuteActivity(aiCtx, activities.ExecuteAINodeFromSnapshot,
					activity.ExecuteAINodeFromSnapshotParams{
						Identity: activity.Identity{
							NodeExecutionID: execID,
							RunID:           params.RunID,
							TemplateNodeID:  nodeID,
						},
						Node: activity.Node{
							ExecutorType:    executorType,
							PromptTemplate:  promptTemplate,
							Model:           model,
							Effort:          effort,
							MaxTurns:        maxTurns,
							MaxRetries:      maxRetries,
							Command:         command,
							NeedDecision:    HasConditionalEdges(snap, node.TemplateNodeID),
							NeedsPR:         needsPR == "true",
							RepoSessions:    repoSessions == "true",
							Runtime:         snapInputString(snap, "runtime"),
							ModelVendor:     snapInputString(snap, "model_vendor"),
							OutputSpec:      snapshotNode.OutputSpec,
							SupervisorLabel: supervisorLabel,
							Iteration:       tracker.iteration,
						},
						Inputs: activity.Inputs{
							InputArtifacts:         nodeInputArtifacts,
							RequiredInputArtifacts: inputManifest.Required,
							Variables:              vars,
						},
						Repos: activity.Repos{
							RepoURL:          repoURL,
							WorkingBranch:    workingBranch,
							List:             repos,
							TestAffectedOnly: snap.TestAffectedOnly,
						},
						TaskContext: activity.TaskContext{
							TaskID:       taskID,
							TaskTitle:    taskTitle,
							StoryID:      storyID,
							StoryTitle:   storyTitle,
							EpicID:       epicID,
							EpicTitle:    epicTitle,
							OpenBlockers: openBlockerFields(snap),
						},
						Session: activity.Session{
							ID:           tracker.sessionID,
							ArtifactPath: tracker.sessionArtifactPath,
						},
						OrgSlug: params.OrgSlug,
					},
				)

				workflow.Go(ctx, func(gCtx workflow.Context) {
					var cbResult activity.CallbackResult
					err := future.Get(gCtx, &cbResult)
					result := ""
					artifactRefs := ""
					errorMessage := ""
					if err == nil {
						result = cbResult.Result
						artifactRefs = cbResult.ArtifactRefs
						errorMessage = cbResult.ErrorMessage
					}
					completionCh.Send(gCtx, nodeCompletion{
						nodeID:              nodeID,
						execID:              execID,
						result:              result,
						err:                 err,
						artifactRefs:        artifactRefs,
						errorMessage:        errorMessage,
						rateLimited:         err == nil && cbResult.Status == "rate_limited",
						resumeAt:            cbResult.ResumeAt,
						sessionID:           cbResult.SessionID,
						sessionArtifactPath: cbResult.SessionArtifactPath,
					})
				})
			}
		}

		// 4e: Wait for any completion (or pause/resume signals)
		if runningCount > 0 || len(readyNodes) > 0 {
			selector := workflow.NewSelector(ctx)

			// Listen for node completions
			selector.AddReceive(completionCh, func(ch workflow.ReceiveChannel, more bool) {
				var completion nodeCompletion
				ch.Receive(ctx, &completion)

				tracker := nodes[completion.nodeID]
				if completion.execID != tracker.execID {
					logger.Info("Ignoring the completion of a replaced pass", "execID", completion.execID)
					return
				}
				snapshotNode, _ := GetNodeByID(snap, completion.nodeID)

				// Quota exhaustion: sleep until the reset, then re-queue as a fresh
				// iteration carrying the parked session. Statuses stay untouched
				// while sleeping — the node remains `running`, so the run keeps its
				// Autopilot slot and nothing prompts a human. The activity has
				// already completed, so no StartToClose or heartbeat timeout applies.
				//
				// The sleep itself must not happen here, synchronously, in this
				// callback. completionCh is unbuffered and this AddReceive is torn
				// down and rebuilt every outer-loop pass, so Select does not return
				// until this callback does — a synchronous sleep would stall every
				// sibling node's own completion (its DB writes, job cleanup, and
				// edge evaluation) for the whole park. Spawning a coroutine lets
				// this callback return immediately so the selector stays live for
				// siblings. The parked node's tracker is left untouched (still
				// "running") until the coroutine finishes, so it keeps counting
				// toward runningCount and the main loop cannot decide the run is
				// done while parked; requeueCh.Send below is what wakes the main
				// loop back up once the coroutine has something for it to see.
				if completion.rateLimited {
					parkedNodeID := completion.nodeID
					parkedExecID := tracker.execID
					parkedIteration := tracker.iteration
					parkedReviewPass := tracker.reviewPass
					parkedActivatedAt := tracker.activatedAt
					parkedLabel := snapshotNode.Label
					resumeAt := completion.resumeAt
					sessionID := completion.sessionID
					sessionArtifactPath := completion.sessionArtifactPath

					workflow.Go(ctx, func(gCtx workflow.Context) {
						wait := resumeAt.Sub(workflow.Now(gCtx))
						if wait > 0 {
							if err := workflow.Sleep(gCtx, wait); err != nil {
								logger.Error("Sleep interrupted while parked on quota", "err", err)
							}
						}
						// Newer input replaced the parked pass while it slept; resuming it would run a
						// stale pass beside its replacement.
						if nodes[parkedNodeID].execID != parkedExecID {
							return
						}

						if invErr := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{
								RunID:           params.RunID,
								NodeExecutionID: parkedExecID,
								Status:          "invalidated",
							}).Get(gCtx, nil); invErr != nil {
							// The park itself succeeded; only this bookkeeping write
							// failed. completion.err is nil on the rate-limited path
							// (see the future-await goroutine above), so simply
							// returning here would fall through to the SUCCESS
							// finalization below with an empty result, not to any
							// failure path. Send a synthetic errored completion
							// instead — this both fails the node explicitly through
							// the existing, already-tested failure path and wakes
							// the main loop (completionCh.Send does both jobs here).
							logger.Warn("Could not invalidate the parked execution; failing the node",
								"execID", parkedExecID, "err", invErr)
							// A concurrent manual pause may have stamped this same
							// execID into pauseInterrupted while it was parked (its
							// tracker still read "running" — see the comment above
							// this branch). Left in place, the pre-existing
							// wasPaused recovery below would intercept this
							// synthetic completion first, re-queue silently with no
							// sessionID/sessionArtifactPath, and bypass the explicit
							// failure this branch exists to guarantee. This
							// execution is failing because its own bookkeeping
							// write failed, not because a human paused it, so that
							// recovery is the wrong handler for it — sever the
							// misroute at its source.
							delete(pauseInterrupted, parkedExecID)
							completionCh.Send(gCtx, nodeCompletion{
								nodeID: parkedNodeID,
								execID: parkedExecID,
								err:    fmt.Errorf("invalidate parked execution after quota reset: %w", invErr),
							})
							return
						}

						newIteration := parkedIteration + 1
						var newExecID uuid.UUID
						if createErr := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
							activity.CreateNodeExecParams{
								WorkflowRunID:  params.RunID,
								TemplateNodeID: parkedNodeID,
								GraphVersion:   params.GraphVersion,
								Iteration:      newIteration,
								Label:          parkedLabel,
							}).Get(gCtx, &newExecID); createErr != nil {
							logger.Error("Could not create the resumed execution; failing the node",
								"nodeID", parkedNodeID, "err", createErr)
							// Same misroute risk as the invalidate-failure branch above:
							// a concurrent pause may have stamped parkedExecID into
							// pauseInterrupted while this node was parked. Clear it so
							// this synthetic completion reaches the normal failure path,
							// not the session-blind wasPaused recovery.
							delete(pauseInterrupted, parkedExecID)
							completionCh.Send(gCtx, nodeCompletion{
								nodeID: parkedNodeID,
								execID: parkedExecID,
								err:    fmt.Errorf("create resumed execution after quota reset: %w", createErr),
							})
							return
						}

						// reviewPass and activatedAt carry forward unchanged: this is
						// an infra retry of the same attempt, not a review decision.
						// Mutating nodes from this coroutine is safe: workflow
						// coroutines are cooperatively scheduled and deterministic,
						// so there is no concurrent access to race against — only
						// the ordering relative to other coroutines' yield points,
						// which is exactly what requeueCh.Send below coordinates.
						nodes[parkedNodeID] = &nodeTracker{
							status:              "pending",
							execID:              newExecID,
							iteration:           newIteration,
							reviewPass:          parkedReviewPass,
							activatedAt:         parkedActivatedAt,
							sessionID:           sessionID,
							sessionArtifactPath: sessionArtifactPath,
						}
						// A stale pauseInterrupted[parkedExecID] entry here (from a
						// pause stamped during the park) is inert, not misleading: no
						// completion for the old execID is ever sent on this success
						// path, and execIDs are fresh UUIDs that are never reused, so
						// it could never be matched by a future lookup. Deleted anyway
						// so pauseInterrupted does not accumulate a dead entry per
						// paused-and-parked node over a long-running workflow.
						delete(pauseInterrupted, parkedExecID)
						requeueCh.Send(gCtx, struct{}{})
					})
					return
				}

				if completion.err != nil {
					// Check if this is a heartbeat timeout arriving after a deliberate pause.
					// If so, invalidate the old execution and re-queue as a fresh pending
					// execution (iteration+1) rather than entering the normal failure path.
					if _, wasPaused := pauseInterrupted[tracker.execID]; wasPaused {
						delete(pauseInterrupted, tracker.execID)
						invErr := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{
								RunID:           params.RunID,
								NodeExecutionID: tracker.execID,
								Status:          "invalidated",
							},
						).Get(ctx, nil)
						if invErr != nil {
							logger.Warn("Could not invalidate paused execution; falling through to failure",
								"execID", tracker.execID, "err", invErr)
						} else {
							newIteration := tracker.iteration + 1
							var newExecID uuid.UUID
							createErr := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
								activity.CreateNodeExecParams{
									WorkflowRunID:  params.RunID,
									TemplateNodeID: completion.nodeID,
									GraphVersion:   params.GraphVersion,
									Iteration:      newIteration,
									Label:          snapshotNode.Label,
								},
							).Get(ctx, &newExecID)
							if createErr != nil {
								logger.Error("Could not create new execution after pause-resume; node will fail",
									"nodeID", completion.nodeID, "err", createErr)
								// fall through to normal failure path
							} else {
								// reviewPass and activatedAt carry forward unchanged — a
								// pause/heartbeat-timeout recovery is an infra retry of the
								// same attempt, not a review decision (see
								// nodeTracker.reviewPass), and must not make the pass wait
								// again on predecessors that completed into it (see
								// nodeTracker.activatedAt).
								nodes[completion.nodeID] = &nodeTracker{
									status:      "pending",
									execID:      newExecID,
									iteration:   newIteration,
									reviewPass:  tracker.reviewPass,
									activatedAt: tracker.activatedAt,
								}
								return // skip normal failure path; ready-nodes evaluator will re-schedule
							}
						}
					}

					// Normal failure path
					tracker.status = "failed"
					errMsg := completion.err.Error()
					workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID:           params.RunID,
							NodeExecutionID: tracker.execID,
							Status:          "failed",
							ErrorMessage:    &errMsg,
						},
					).Get(ctx, nil)
					// Fetch pod logs for AI/script nodes (best-effort)
					if snapshotNode.ExecutorType != "human" {
						var podLogs string
						if err := workflow.ExecuteActivity(workloadCtx, activities.FetchPodLogs,
							activity.FetchPodLogsParams{
								RunID:           params.RunID,
								NodeExecutionID: tracker.execID,
								TailLines:       50,
							},
						).Get(ctx, &podLogs); err == nil && podLogs != "" && podLogs != "(no pod found)" {
							workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
								activity.WriteExecutionLogParams{
									RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "warn",
									Message: fmt.Sprintf("Pod logs (last 50 lines):\n%s", podLogs),
								},
							).Get(ctx, nil)
						}
					}
					// Log: node failed
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error",
							Message: fmt.Sprintf("Node failed: %s", errMsg),
						},
					).Get(ctx, nil)
					// Append to run log (non-fatal)
					workflow.ExecuteActivity(dbCtx, activities.AppendRunLog,
						activity.AppendRunLogParams{
							RunID:        params.RunID,
							OrgSlug:      params.OrgSlug,
							NodeLabel:    snapshotNode.Label,
							Status:       "failed",
							Iteration:    tracker.iteration,
							Result:       completion.result,
							ErrorMessage: completion.err.Error(),
							ArtifactRefs: completion.artifactRefs,
						},
					).Get(ctx, nil)
					// Best-effort: delete the K8s job so the pod does not linger after a
					// timeout. cleanup() is idempotent — a 404 from the api-server (when the
					// api-server already deleted the job) is treated as success.
					if snapshotNode.ExecutorType != "human" {
						if cleanErr := workflow.ExecuteActivity(workloadCtx, activities.DeleteAgentJob,
							activity.DeleteAgentJobParams{RunID: params.RunID, NodeExecutionID: tracker.execID},
						).Get(ctx, nil); cleanErr != nil {
							// Non-fatal: log and continue; the workload's own deadline and
							// retention reclaim it even if this delete never lands.
							logger.Warn("DeleteAgentJob failed after node timeout",
								"nodeID", completion.nodeID,
								"execID", tracker.execID,
								"err", cleanErr)
						}
					}
					return
				}

				// Write review history metadata (decision is already in DB via submitDecision or auto-set)
				loopGroup := extractConfigField(snapshotNode.ConfigOverrides, "loop_group")
				if loopGroup != "" {
					reviewerType := "ai"
					if snapshotNode.ExecutorType == "human" {
						reviewerType = "human"
					}
					if err := workflow.ExecuteActivity(dbCtx, activities.WriteReviewHistory,
						activity.WriteReviewHistoryParams{
							WorkflowRunID:   params.RunID,
							LoopGroup:       loopGroup,
							Iteration:       tracker.iteration,
							ReviewerType:    reviewerType,
							ArtifactRefs:    completion.artifactRefs,
							NodeExecutionID: tracker.execID,
						},
					).Get(ctx, nil); err != nil {
						tracker.status = "failed"
						errMsg := fmt.Sprintf("failed to write review history: %v", err)
						workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{
								RunID:           params.RunID,
								NodeExecutionID: tracker.execID,
								Status:          "failed",
								ErrorMessage:    &errMsg,
							},
						).Get(ctx, nil)
						return
					}
				}

				tracker.status = "completed"
				tracker.result = &completion.result
				if completion.errorMessage != "" {
					tracker.errorMessage = &completion.errorMessage
				}
				tracker.artifactRefs = completion.artifactRefs

				// Update node execution status in DB (human nodes aren't updated via callback)
				refs := completion.artifactRefs
				if err := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
					activity.UpdateNodeExecStatusParams{
						RunID:           params.RunID,
						NodeExecutionID: tracker.execID,
						Status:          "completed",
						Result:          &completion.result,
						ArtifactRefs:    &refs,
					},
				).Get(ctx, nil); err != nil {
					tracker.status = "failed"
					errMsg := fmt.Sprintf("failed to update node status to completed: %v", err)
					// The tracker is not the copy of this fact anyone else can see. Both the web
					// UI's Retry button and RunService.retryNode gate on node_execution.status
					// being "failed", so a tracker-only failure parks the run in awaiting_retry
					// with the row still reading "running" — a state no operator can act on and
					// no later pass revisits. What was rejected above was the "completed" status
					// specifically (enforceOutputSpec runs for no other), so this write does not
					// meet the same gate; if it fails anyway the log below still records why.
					//
					// Version-gated because this branch adds a command to a path that
					// already-open runs have executed: replaying their history against an
					// unguarded call raises a non-determinism error at the next workflow task
					// and wedges the very runs the write exists to rescue. Executions recorded
					// before this marker keep the old command sequence and stay replayable;
					// they remain reachable through the manual correction this shipped with.
					if workflow.GetVersion(
						ctx, "persist-failed-on-rejected-completion", workflow.DefaultVersion, 1,
					) >= 1 {
						workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{
								RunID:           params.RunID,
								NodeExecutionID: tracker.execID,
								Status:          "failed",
								ErrorMessage:    &errMsg,
							},
						).Get(ctx, nil)
					}
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error",
							Message: errMsg,
						},
					).Get(ctx, nil)
					return
				}

				// Restore run status to "running" after human gate completes
				if err := workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
					activity.UpdateRunStatusParams{RunID: params.RunID, Status: "running"},
				).Get(ctx, nil); err != nil {
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error",
							Message: fmt.Sprintf("failed to restore run status to running: %v", err),
						},
					).Get(ctx, nil)
				}

				// Log: human decision received
				if snapshotNode.ExecutorType == "human" {
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "info",
							Message: fmt.Sprintf("Human decision: %s", completion.result),
						},
					).Get(ctx, nil)
				}

				// 4f: Evaluate outgoing edges — always read decision from DB
				var targets []uuid.UUID
				var firedEdgeIDs []uuid.UUID
				var evalErr error
				var decision string
				if err := workflow.ExecuteActivity(dbCtx, activities.GetNodeDecision,
					activity.GetNodeDecisionParams{
						RunID:           params.RunID,
						NodeExecutionID: tracker.execID,
					},
				).Get(ctx, &decision); err != nil || decision == "" {
					tracker.status = "failed"
					errMsg := "node completed without a decision in DB"
					var appErr *temporal.ApplicationError
					if errors.As(err, &appErr) && appErr.Type() == activity.DecisionRefusedType {
						errMsg = appErr.Message()
					} else if err != nil {
						errMsg = fmt.Sprintf("failed to read decision: %v", err)
					}
					workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID:           params.RunID,
							NodeExecutionID: tracker.execID,
							Status:          "failed",
							ErrorMessage:    &errMsg,
						},
					).Get(ctx, nil)
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error",
							Message: errMsg,
						},
					).Get(ctx, nil)
					workflow.ExecuteActivity(dbCtx, activities.AppendRunLog,
						activity.AppendRunLogParams{
							RunID:        params.RunID,
							OrgSlug:      params.OrgSlug,
							NodeLabel:    snapshotNode.Label,
							Status:       "failed",
							Iteration:    tracker.iteration,
							Result:       completion.result,
							ErrorMessage: errMsg,
							ArtifactRefs: completion.artifactRefs,
						},
					).Get(ctx, nil)
					return
				}
				targets, firedEdgeIDs, evalErr = EvaluateEdges(snap, completion.nodeID, decision)
				if evalErr != nil {
					tracker.status = "failed"
					errMsg := evalErr.Error()
					workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
						activity.UpdateNodeExecStatusParams{
							RunID:           params.RunID,
							NodeExecutionID: tracker.execID,
							Status:          "failed",
							ErrorMessage:    &errMsg,
						},
					).Get(ctx, nil)
					return
				}
				if firesBlockedEnd(snap, firedEdgeIDs) {
					blockedEnd = true
				}

				// Persist which edges fired so the web UI doesn't re-derive the rule.
				// Best-effort: a failure here only affects edge highlighting, not routing.
				if firedEdgeIDs == nil {
					firedEdgeIDs = []uuid.UUID{}
				}
				if err := workflow.ExecuteActivity(dbCtx, activities.SetTraversedEdges,
					activity.SetTraversedEdgesParams{
						RunID:           params.RunID,
						NodeExecutionID: tracker.execID,
						EdgeIDs:         firedEdgeIDs,
					},
				).Get(ctx, nil); err != nil {
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "warn",
							Message: fmt.Sprintf("failed to persist traversed edges: %v", err),
						},
					).Get(ctx, nil)
				}

				// Build target labels — needed for run log AND execution log
				var targetLabels []string
				for _, targetID := range targets {
					if tn, ok := GetNodeByID(snap, targetID); ok {
						targetLabels = append(targetLabels, tn.Label)
					}
				}

				// Log: edge evaluation
				if len(targets) > 0 {
					workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
						activity.WriteExecutionLogParams{
							RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "info",
							Message: fmt.Sprintf("Result '%s' → activating nodes: [%s]",
								completion.result, strings.Join(targetLabels, ", ")),
						},
					).Get(ctx, nil)
				}

				// Append to run log (non-fatal)
				workflow.ExecuteActivity(dbCtx, activities.AppendRunLog,
					activity.AppendRunLogParams{
						RunID:        params.RunID,
						OrgSlug:      params.OrgSlug,
						NodeLabel:    snapshotNode.Label,
						Status:       "completed",
						Iteration:    tracker.iteration,
						Result:       completion.result,
						ErrorMessage: completion.errorMessage,
						ArtifactRefs: completion.artifactRefs,
						RoutedTo:     strings.Join(targetLabels, ", "),
					},
				).Get(ctx, nil)

				// 4g: Activate target nodes
				completions++
				tracker.completedAt = completions
				tracker.firedTo = targets
				tracker.firedEdges = firedEdgeIDs

				hubID, hub := supervisorOf(snap, nodes)
				var superseded []string
				for _, targetID := range targets {
					targetNode, _ := GetNodeByID(snap, targetID)
					// End never runs: the edge into it only finishes its path.
					if IsEndNode(targetNode) {
						continue
					}
					existingTracker, exists := nodes[targetID]
					iteration := 1
					reviewPass := 1
					activatedAt := completions
					var stale *nodeTracker
					// Re-creating a pending or failed target collides on (run, node, iteration).
					switch {
					case exists && existingTracker.status == "pending":
						// Readiness runs it once nothing it waits for can still arrive.
						continue
					case exists && existingTracker.status == "awaiting_human" && existingTracker.finalizing:
						// Answered: its approval is being applied, so the input is dropped, not the approval.
						existingTracker.dropped = append(existingTracker.dropped, completion.nodeID)
						keepAnsweredGate(ctx, dbCtx, params, tracker.execID, existingTracker.execID,
							snapshotNode.Label, targetNode.Label)
						continue
					case exists && (existingTracker.status == "running" || existingTracker.status == "awaiting_human"):
						// Newest input wins: the busy pass works from older input. Its replacement keeps
						// the review count and the activation: a fresh count on a replaced Supervisor drops
						// the holds of escalations it has not decided yet, and their joins run early.
						stale = existingTracker
						iteration = existingTracker.nextIteration()
						reviewPass = existingTracker.reviewPass
						activatedAt = existingTracker.activatedAt
					case exists && existingTracker.status == "failed":
						// Its operator retries a failed target; only the Supervisor's route runs it
						// again here, as a retry does.
						if !firesReRouteInto(snap, completion.nodeID, targetID, tracker.firedEdges) {
							continue
						}
						iteration = existingTracker.nextIteration()
						reviewPass = existingTracker.reviewPass
					case exists && existingTracker.status == "completed":
						// Back-edge / loop — increment iteration. This is the ONLY site
						// that advances reviewPass (see nodeTracker.reviewPass): a
						// previously-completed node being re-activated is a genuine
						// review-decision self-loop (e.g. Spec Review / Code Review's
						// "revised" edge), not an infra retry.
						iteration = existingTracker.nextIteration()
						reviewPass = existingTracker.reviewPass + 1
					}

					var execID uuid.UUID
					createErr := workflow.ExecuteActivity(dbCtx, activities.CreateNodeExecution,
						activity.CreateNodeExecParams{
							WorkflowRunID:  params.RunID,
							TemplateNodeID: targetID,
							GraphVersion:   params.GraphVersion,
							Iteration:      iteration,
							Label:          targetNode.Label,
						},
					).Get(ctx, &execID)
					// Without its row the target would run under a nil execution id that every API
					// call refuses. Failing the completing node instead leaves it retryable.
					if createErr != nil {
						// A node this completion already ran again still supersedes its escalation.
						if len(superseded) > 0 {
							delete(pauseInterrupted, withdrawEscalations(ctx, dbCtx, workloadCtx, params, snap, nodes,
								completions, superseded, snapshotNode.Label))
						}
						tracker.status = "failed"
						errMsg := fmt.Sprintf("failed to activate %s: %v", targetNode.Label, createErr)
						workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{
								RunID:           params.RunID,
								NodeExecutionID: tracker.execID,
								Status:          "failed",
								ErrorMessage:    &errMsg,
							},
						).Get(ctx, nil)
						workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
							activity.WriteExecutionLogParams{
								RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error",
								Message: errMsg,
							},
						).Get(ctx, nil)
						// The run log already says this node completed and routed here; later agents
						// read it, so the failure must follow.
						workflow.ExecuteActivity(dbCtx, activities.AppendRunLog,
							activity.AppendRunLogParams{
								RunID:        params.RunID,
								OrgSlug:      params.OrgSlug,
								NodeLabel:    snapshotNode.Label,
								Status:       "failed",
								Iteration:    tracker.iteration,
								Result:       completion.result,
								ErrorMessage: errMsg,
								ArtifactRefs: completion.artifactRefs,
							},
						).Get(ctx, nil)
						return
					}

					// The create yields, so the gate's approval may have started applying since the
					// check above. It then stands as well, over a pass whose row is voided here.
					if stale != nil && stale.finalizing {
						if err := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
							activity.UpdateNodeExecStatusParams{RunID: params.RunID, NodeExecutionID: execID, Status: "invalidated"},
						).Get(ctx, nil); err != nil {
							logger.Warn("UpdateNodeExecutionStatus(invalidated) on a voided pass failed (non-fatal)",
								"nodeID", targetID, "execID", execID, "err", err)
						}
						stale.voidedIteration = iteration
						stale.dropped = append(stale.dropped, completion.nodeID)
						keepAnsweredGate(ctx, dbCtx, params, tracker.execID, stale.execID, snapshotNode.Label, targetNode.Label)
						continue
					}
					nodes[targetID] = &nodeTracker{
						status:      "pending",
						execID:      execID,
						iteration:   iteration,
						reviewPass:  reviewPass,
						activatedAt: activatedAt,
					}
					// Only once its pass exists: a node whose create is refused has not run again, so its escalation stands.
					if exists && escalatesInto(existingTracker, hubID, hub) {
						superseded = append(superseded, targetNode.Label)
					}
					// After the create, not before: a refused create must leave the busy pass running.
					// Stopped first, a gate would wait on nothing and its node would never finish.
					if stale != nil {
						delete(pauseInterrupted, stale.execID)
						replaceStalePass(ctx, dbCtx, workloadCtx, params, snap, stale, targetID, snapshotNode.Label)
					}
				}
				if len(superseded) > 0 {
					delete(pauseInterrupted, withdrawEscalations(ctx, dbCtx, workloadCtx, params, snap, nodes,
						completions, superseded, snapshotNode.Label))
				}
			})

			// Also listen for a park-and-resume coroutine (see the rateLimited
			// branch above) finishing. It carries no payload worth reading — the
			// coroutine already installed the fresh pending tracker in `nodes`
			// itself before sending — this receive exists purely to unblock
			// Select so the loop re-evaluates ready nodes.
			selector.AddReceive(requeueCh, func(ch workflow.ReceiveChannel, more bool) {
				var sig struct{}
				ch.Receive(ctx, &sig)
			})

			// Also listen for the Supervisor's pass waiting again after a refused approval (see reopenedCh).
			selector.AddReceive(reopenedCh, func(ch workflow.ReceiveChannel, more bool) {
				var execID uuid.UUID
				ch.Receive(ctx, &execID)
				withdrawAfterRefusal(ctx, dbCtx, workloadCtx, params, snap, nodes, completions, execID)
			})

			// Also listen for pause
			selector.AddReceive(pauseCh, func(ch workflow.ReceiveChannel, more bool) {
				ch.Receive(ctx, nil)
				paused = true
				workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
					activity.UpdateRunStatusParams{RunID: params.RunID, Status: "paused"},
				).Get(ctx, nil)
			})

			// Also listen for cancel
			selector.AddReceive(cancelCh, func(ch workflow.ReceiveChannel, more bool) {
				ch.Receive(ctx, nil)
				cancelled = true
			})

			selector.Select(ctx)
		}
	}

	// Step 5: Cancel cleanup — mark active nodes as skipped, delete K8s Jobs
	if cancelled {
		for nodeID, tracker := range nodes {
			if tracker.status == "pending" || tracker.status == "running" || tracker.status == "awaiting_human" {
				workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
					activity.UpdateNodeExecStatusParams{
						RunID: params.RunID, NodeExecutionID: tracker.execID, Status: "skipped",
					},
				).Get(ctx, nil)

				// Delete K8s Job for running AI nodes
				if tracker.status == "running" {
					if snapshotNode, ok := GetNodeByID(snap, nodeID); ok && snapshotNode.ExecutorType != "human" {
						if cleanErr := workflow.ExecuteActivity(workloadCtx, activities.DeleteAgentJob,
							activity.DeleteAgentJobParams{RunID: params.RunID, NodeExecutionID: tracker.execID},
						).Get(ctx, nil); cleanErr != nil {
							logger.Warn("DeleteAgentJob on cancel failed (non-fatal)",
								"nodeID", nodeID, "execID", tracker.execID, "err", cleanErr)
						}
					}
				}
			}
		}
	}

	// Step 6: Mark workflow as cancelled/failed/blocked/completed, in that precedence
	finalStatus := "completed"
	if cancelled {
		finalStatus = "cancelled"
	} else {
		for _, tracker := range nodes {
			if tracker.status == "failed" {
				finalStatus = "failed"
				break
			}
		}
	}
	if finalStatus == "completed" && blockedEnd {
		finalStatus = runStatusBlocked
	}

	reportEdgeStates(ctx, dbCtx, params.RunID, snap, nodes, reportedEdges)
	workflow.ExecuteActivity(dbCtx, activities.UpdateWorkflowRunStatus,
		activity.UpdateRunStatusParams{RunID: params.RunID, Status: finalStatus},
	).Get(ctx, nil)

	// Best-effort, fail-safe: once the run has completed or ended blocked (never on
	// failed/cancelled), delete each repo's run branch if it is not ahead of that repo's default
	// branch. Any failure here must never change finalStatus or fail the workflow — the same
	// tolerate-and-log shape as DeleteAgentJob above.
	if finalStatus == "completed" || finalStatus == runStatusBlocked {
		cleanupRunBranches(ctx, dbCtx, logger, activities, params)
	}

	logger.Info("DAG executor finished", "runID", params.RunID, "status", finalStatus)
	return nil
}

// reportEdgeStates sends the run's edge states, in snapshot edge order, when they differ from last,
// and returns them. A failed report is only logged: nothing reads edge states back as run state.
func reportEdgeStates(
	ctx, dbCtx workflow.Context, runID uuid.UUID, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, last map[uuid.UUID]EdgeState,
) map[uuid.UUID]EdgeState {
	states := DeriveEdgeStates(snap, nodes)
	if maps.Equal(states, last) {
		return last
	}
	entries := make([]state.EdgeStateEntry, 0, len(snap.Edges))
	for _, edge := range snap.Edges {
		entries = append(entries,
			state.EdgeStateEntry{TemplateEdgeID: edge.TemplateEdgeID, State: string(states[edge.TemplateEdgeID])})
	}
	var activities *activity.Activities
	if err := workflow.ExecuteActivity(dbCtx, activities.ReportEdgeStates,
		activity.ReportEdgeStatesParams{RunID: runID, Edges: entries},
	).Get(ctx, nil); err != nil {
		workflow.GetLogger(ctx).Warn("ReportEdgeStates failed (non-fatal)", "runID", runID, "err", err)
	}
	return states
}

// failStuckNode fails a pending node that can no longer become ready, with the predecessors it
// waits on, where an operator and the agents reading the run log both see it.
func failStuckNode(
	ctx, dbCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	rule *joinRule, nodeID uuid.UUID,
) {
	var activities *activity.Activities
	tracker := rule.nodes[nodeID]
	node, _ := GetNodeByID(snap, nodeID)
	var labels []string
	for _, pred := range rule.stuckOn(nodeID) {
		if predNode, ok := GetNodeByID(snap, pred); ok {
			labels = append(labels, predNode.Label)
		}
	}
	errMsg := "can no longer become ready"
	if len(labels) > 0 {
		errMsg = fmt.Sprintf("waiting on %s, which can no longer complete", strings.Join(labels, ", "))
	}
	tracker.status = "failed"
	// The tracker is failed whether or not this write lands, so a lost write leaves the row pending
	// while the run awaits a retry of it.
	if err := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
		activity.UpdateNodeExecStatusParams{
			RunID: params.RunID, NodeExecutionID: tracker.execID, Status: "failed", ErrorMessage: &errMsg,
		},
	).Get(ctx, nil); err != nil {
		workflow.GetLogger(ctx).Error("Could not record a stuck node as failed",
			"nodeID", nodeID, "execID", tracker.execID, "err", err)
	}
	workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
		activity.WriteExecutionLogParams{
			RunID: params.RunID, NodeExecutionID: tracker.execID, Level: "error", Message: errMsg,
		},
	).Get(ctx, nil)
	workflow.ExecuteActivity(dbCtx, activities.AppendRunLog,
		activity.AppendRunLogParams{
			RunID:        params.RunID,
			OrgSlug:      params.OrgSlug,
			NodeLabel:    node.Label,
			Status:       "failed",
			Iteration:    tracker.iteration,
			ErrorMessage: errMsg,
		},
	).Get(ctx, nil)
}

// replaceStalePass stops nodeID's running or waiting pass, which newer input from cause replaced,
// and invalidates it.
func replaceStalePass(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	stale *nodeTracker, nodeID uuid.UUID, cause string,
) {
	var activities *activity.Activities
	logger := workflow.GetLogger(ctx)
	// Stopped before any yield here, as an approval received meanwhile would start applying on a gate
	// being replaced. The caller's create yields earlier; the caller re-checks finalizing after it.
	if stale.stopWait != nil {
		stale.stopWait()
	}
	// Stamped before the workload is deleted, as a pause does, so a callback still in flight meets an
	// invalidated execution rather than a running one.
	if err := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
		activity.UpdateNodeExecStatusParams{RunID: params.RunID, NodeExecutionID: stale.execID, Status: "invalidated"},
	).Get(ctx, nil); err != nil {
		logger.Warn("UpdateNodeExecutionStatus(invalidated) on replacement failed (non-fatal)",
			"nodeID", nodeID, "execID", stale.execID, "err", err)
	}
	if node, ok := GetNodeByID(snap, nodeID); ok && node.ExecutorType != "human" {
		if err := workflow.ExecuteActivity(workloadCtx, activities.DeleteAgentJob,
			activity.DeleteAgentJobParams{RunID: params.RunID, NodeExecutionID: stale.execID},
		).Get(ctx, nil); err != nil {
			logger.Warn("DeleteAgentJob on replacement failed (non-fatal)",
				"nodeID", nodeID, "execID", stale.execID, "err", err)
		}
	}
	workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
		activity.WriteExecutionLogParams{
			RunID: params.RunID, NodeExecutionID: stale.execID, Level: "warn",
			Message: fmt.Sprintf("Replaced by newer input from %s; this pass is invalidated", cause),
		},
	).Get(ctx, nil)
}

// supervisorOf returns the template's Supervisor and its tracker, nil until it is first activated.
func supervisorOf(snap *state.GraphRuntimeSnapshot, nodes map[uuid.UUID]*nodeTracker) (uuid.UUID, *nodeTracker) {
	hub, ok := FindRoutingHub(snap)
	if !ok {
		return uuid.Nil, nil
	}
	return hub.TemplateNodeID, nodes[hub.TemplateNodeID]
}

// withdrawEscalations says that the escalations of the nodes labelled superseded, which run again on newer
// input from cause, are no longer the Supervisor's to answer, and withdraws its open pass once it answers
// none. It returns the withdrawn pass's execution, or uuid.Nil.
func withdrawEscalations(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, completions int, superseded []string, cause string,
) uuid.UUID {
	hubID, hub := supervisorOf(snap, nodes)
	if hub == nil || hub.status == "completed" {
		return uuid.Nil
	}
	names, s, runs, it := joinLabels(superseded), "", "runs", "it"
	if len(superseded) > 1 {
		s, runs, it = "s", "run", "they"
	}
	// Answered already: withdrawn, the pass would leave the approval's merges applied under an invalidated pass.
	if hub.finalizing {
		for _, label := range superseded {
			if !slices.Contains(hub.supersededWhileApplying, label) {
				hub.supersededWhileApplying = append(hub.supersededWhileApplying, label)
			}
		}
		warnExecution(ctx, dbCtx, params.RunID, hub.execID,
			fmt.Sprintf("%s %s again on newer input from %s; the decision being applied stands", names, runs, cause))
		return uuid.Nil
	}
	if answersAny(snap, nodes, hubID, hub) {
		warnExecution(ctx, dbCtx, params.RunID, hub.execID,
			fmt.Sprintf("Escalation%s from %s withdrawn: %s %s again on newer input from %s", s, names, it, runs, cause))
		return uuid.Nil
	}
	return withdrawPass(ctx, dbCtx, workloadCtx, params, snap, nodes, completions,
		fmt.Sprintf("Withdrawn: %s, whose escalation%s this pass answered, %s again on newer input from %s; "+
			"no escalation is left to answer", names, s, runs, cause))
}

// withdrawAfterRefusal withdraws, once the approval of the Supervisor's pass execID is refused and the pass waits
// again, the escalations superseded while that approval was applied, and the pass with them if it answers none.
func withdrawAfterRefusal(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, completions int, execID uuid.UUID,
) {
	hubID, hub := supervisorOf(snap, nodes)
	if hub == nil || hub.execID != execID || len(hub.supersededWhileApplying) == 0 {
		return
	}
	superseded := hub.supersededWhileApplying
	hub.supersededWhileApplying = nil
	names, s, it := joinLabels(superseded), "", "it"
	if len(superseded) > 1 {
		s, it = "s", "they"
	}
	if answersAny(snap, nodes, hubID, hub) {
		warnExecution(ctx, dbCtx, params.RunID, hub.execID, fmt.Sprintf(
			"Escalation%s from %s withdrawn: %s ran again while this pass's approval was being applied", s, names, it))
		return
	}
	withdrawPass(ctx, dbCtx, workloadCtx, params, snap, nodes, completions, fmt.Sprintf(
		"Withdrawn: %s, whose escalation%s this pass answered, ran again while this pass's approval was being applied; "+
			"no escalation is left to answer", names, s))
}

// answersAny reports whether the Supervisor's pass, hub, still answers an escalation: one whose node has not run again.
func answersAny(snap *state.GraphRuntimeSnapshot, nodes map[uuid.UUID]*nodeTracker, hubID uuid.UUID, hub *nodeTracker) bool {
	for _, node := range snap.Nodes {
		if t := nodes[node.TemplateNodeID]; t != nil && escalatesInto(t, hubID, hub) {
			return true
		}
	}
	return false
}

// withdrawPass withdraws the Supervisor's open pass, which answers no escalation any more, logs message on it, and
// returns its execution.
func withdrawPass(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, completions int, message string,
) uuid.UUID {
	var activities *activity.Activities
	logger := workflow.GetLogger(ctx)
	hubID, hub := supervisorOf(snap, nodes)
	// Stopped before any yield, as replaceStalePass does: an approval received meanwhile would start applying.
	if hub.stopWait != nil {
		hub.stopWait()
	}
	// The withdrawn pass keeps no execution, so a completion still in flight from it is ignored.
	nodes[hubID] = &nodeTracker{
		status: "completed", iteration: hub.iteration, reviewPass: hub.reviewPass, activatedAt: hub.activatedAt,
		completedAt: completions, voidedIteration: hub.voidedIteration,
	}
	// Stamped before the workload is deleted, so a callback still in flight meets an invalidated execution.
	if err := workflow.ExecuteActivity(dbCtx, activities.UpdateNodeExecutionStatus,
		activity.UpdateNodeExecStatusParams{RunID: params.RunID, NodeExecutionID: hub.execID, Status: "invalidated"},
	).Get(ctx, nil); err != nil {
		logger.Warn("UpdateNodeExecutionStatus(invalidated) on a withdrawn Supervisor pass failed (non-fatal)",
			"execID", hub.execID, "err", err)
	}
	if node, ok := GetNodeByID(snap, hubID); ok && node.ExecutorType != "human" && hub.status == "running" {
		if err := workflow.ExecuteActivity(workloadCtx, activities.DeleteAgentJob,
			activity.DeleteAgentJobParams{RunID: params.RunID, NodeExecutionID: hub.execID},
		).Get(ctx, nil); err != nil {
			logger.Warn("DeleteAgentJob on a withdrawn Supervisor pass failed (non-fatal)", "execID", hub.execID, "err", err)
		}
	}
	warnExecution(ctx, dbCtx, params.RunID, hub.execID, message)
	return hub.execID
}

// warnExecution writes message to execID's execution log as a warning.
func warnExecution(ctx, dbCtx workflow.Context, runID, execID uuid.UUID, message string) {
	var activities *activity.Activities
	workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog, activity.WriteExecutionLogParams{
		RunID: runID, NodeExecutionID: execID, Level: "warn", Message: message,
	}).Get(ctx, nil)
}

// joinLabels names labels in a sentence: "a", "a and b", "a, b and c".
func joinLabels(labels []string) string {
	if len(labels) < 2 {
		return strings.Join(labels, "")
	}
	return strings.Join(labels[:len(labels)-1], ", ") + " and " + labels[len(labels)-1]
}

// keepAnsweredGate drops input from sender to a gate whose approval is being applied, and says so in
// both execution logs.
func keepAnsweredGate(
	ctx, dbCtx workflow.Context, params DAGExecutorParams, senderExec, gateExec uuid.UUID, senderLabel, gateLabel string,
) {
	var activities *activity.Activities
	msg := fmt.Sprintf("Input from %s arrived while the approval of %s was being applied; the approval stands",
		senderLabel, gateLabel)
	for _, exec := range []uuid.UUID{senderExec, gateExec} {
		workflow.ExecuteActivity(dbCtx, activities.WriteExecutionLog,
			activity.WriteExecutionLogParams{RunID: params.RunID, NodeExecutionID: exec, Level: "warn", Message: msg},
		).Get(ctx, nil)
	}
}

// cleanupRunBranches has the API plan which repos' run branches to clean up and the Worker that
// served the run delete them, with that Worker's own credential.
func cleanupRunBranches(
	ctx, dbCtx workflow.Context, logger log.Logger, activities *activity.Activities, params DAGExecutorParams,
) {
	// Oldest supported version is 1, so a pre-marker history fails here by name via Temporal's
	// "removed support" error. New runs still record the marker so an older orchestrator build
	// can still replay them.
	workflow.GetVersion(ctx, "branch-cleanup-on-worker", 1, 1)

	var plan activity.BranchCleanupPlan
	if err := workflow.ExecuteActivity(dbCtx, activities.PlanBranchCleanup,
		activity.BranchCleanupPlanParams{RunID: params.RunID}).Get(ctx, &plan); err != nil {
		logger.Warn("branch cleanup plan failed", "runID", params.RunID, "error", err)
		return
	}
	if len(plan.Repos) == 0 {
		return
	}

	var res activity.BranchCleanupResult
	if err := workflow.ExecuteActivity(
		workflow.WithActivityOptions(ctx, branchCleanupActivityOptions(params.WorkerTaskQueue)),
		activities.CleanupRunBranches,
		activity.BranchCleanupParams{RunID: params.RunID, Repos: plan.Repos},
	).Get(ctx, &res); err != nil {
		logger.Warn("run branch cleanup failed", "runID", params.RunID, "error", err)
		return
	}
	logger.Info("run branch cleanup finished", "runID", params.RunID, "outcomes", res.Outcomes)
}

// branchCleanupActivityOptions routes the cleanup step to the run's Worker, which holds the run's
// GitHub credentials; on any other queue every attempt fails. Without ScheduleToStartTimeout, a
// Fleet with no live Worker holds the completed run's workflow open for good.
func branchCleanupActivityOptions(workerTaskQueue string) workflow.ActivityOptions {
	return workflow.ActivityOptions{
		TaskQueue:              workerTaskQueue,
		ScheduleToStartTimeout: 10 * time.Minute,
		StartToCloseTimeout:    10 * time.Minute,
		HeartbeatTimeout:       time.Minute,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    5 * time.Second,
			BackoffCoefficient: 2,
			MaximumInterval:    time.Minute,
			MaximumAttempts:    3,
		},
	}
}

// waitForHumanDecision blocks on the human-decision signal channel for a specific node. It
// always finalizes approvals that carry an approval id, and waits again when the API refuses
// one.
func waitForHumanDecision(
	ctx workflow.Context,
	dbCtx workflow.Context,
	humanCh workflow.ReceiveChannel,
	completionCh workflow.Channel,
	acts *activity.Activities,
	runID uuid.UUID,
	execID uuid.UUID,
	nodeID uuid.UUID,
	timeoutSecs int,
	workerTaskQueue string,
	finalizing *bool,
	reopened workflow.Channel,
) {
	finalizer := newGateFinalizer(ctx, acts, runID, execID, nodeID, workerTaskQueue, finalizing)
	// Sent before the gate waits again, so a decision received after the main loop withdraws the pass is dropped.
	reopen := func() {
		if reopened != nil {
			reopened.Send(ctx, execID)
		}
	}
	if held := finalizer.claimHeld(); held != "" {
		if finalizer.settle(held, completionCh) {
			return
		}
		reopen()
	}

	for {
		// A fresh timer per wait, stopped before any finalize: a refused approval gets the full
		// timeout again, and a slow merge cannot time the gate out.
		timerCtx, timerCancel := workflow.WithCancel(ctx)
		timeoutFuture := workflow.NewTimer(timerCtx, time.Duration(timeoutSecs)*time.Second)

		var signal HumanDecisionSignal
		received, timedOut := false, false
		selector := workflow.NewSelector(ctx)
		selector.AddReceive(humanCh, func(ch workflow.ReceiveChannel, more bool) {
			ch.Receive(ctx, &signal)
			received = true
		})
		selector.AddFuture(timeoutFuture, func(f workflow.Future) {
			timedOut = f.Get(ctx, nil) == nil
		})
		selector.Select(ctx)
		timerCancel()

		if !received {
			if timedOut {
				completionCh.Send(ctx, nodeCompletion{
					nodeID: nodeID,
					execID: execID,
					err:    fmt.Errorf("human gate timed out after %ds", timeoutSecs),
				})
			}
			// Otherwise the workflow was cancelled; going on would persist an empty decision.
			return
		}

		if signal.ApprovalID != "" {
			if finalizer.settle(signal.ApprovalID, completionCh) {
				return
			}
			reopen()
			continue
		}

		// Persist decision to DB — must succeed before completion so
		// the edge-routing activity (GetNodeDecision) finds it.
		if err := workflow.ExecuteActivity(dbCtx, acts.SetNodeDecision,
			activity.SetNodeDecisionParams{
				RunID:           runID,
				NodeExecutionID: execID,
				Decision:        signal.Decision,
			},
		).Get(ctx, nil); err != nil {
			completionCh.Send(ctx, nodeCompletion{
				nodeID: nodeID,
				execID: execID,
				err:    fmt.Errorf("failed to persist decision: %w", err),
			})
			return
		}

		attachmentRefs := signal.AttachmentRefs
		if attachmentRefs == "" {
			attachmentRefs = "{}"
		}
		completionCh.Send(ctx, nodeCompletion{
			nodeID:       nodeID,
			execID:       execID,
			result:       signal.Feedback,
			artifactRefs: attachmentRefs,
		})
		return
	}
}

// gateAPIActivityOptions are for the gate-finalize steps the API server answers.
func gateAPIActivityOptions() workflow.ActivityOptions {
	return workflow.ActivityOptions{
		StartToCloseTimeout: time.Minute,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    2 * time.Second,
			BackoffCoefficient: 2,
			MaximumInterval:    time.Minute,
			MaximumAttempts:    5,
		},
	}
}

// gateCompleteActivityOptions: the same 5-minute budget covers completing and writing a roadmap of
// many tasks. Cut off sooner, a retry overlaps the attempt still writing, records the roadmap as
// stopped partway, and hands the Worker none of its issues.
func gateCompleteActivityOptions() workflow.ActivityOptions {
	opts := gateAPIActivityOptions()
	opts.StartToCloseTimeout = 5 * time.Minute
	return opts
}

// gateGitHubActivityOptions route the GitHub step to the run's Worker, which holds the run's
// GitHub credentials; on any other queue every attempt fails. Without ScheduleToStartTimeout, a
// Fleet with no live Worker leaves the gate finalizing for good, past any reviewer's reach.
func gateGitHubActivityOptions(workerTaskQueue string) workflow.ActivityOptions {
	return workflow.ActivityOptions{
		TaskQueue:              workerTaskQueue,
		ScheduleToStartTimeout: 10 * time.Minute,
		StartToCloseTimeout:    10 * time.Minute,
		HeartbeatTimeout:       time.Minute,
		RetryPolicy: &temporal.RetryPolicy{
			InitialInterval:    5 * time.Second,
			BackoffCoefficient: 2,
			MaximumInterval:    time.Minute,
			MaximumAttempts:    5,
		},
	}
}

// gateFinalizer finalizes approvals of one asynchronous gate: the API plans, the Worker runs the
// GitHub step, and the API completes, holds or refuses. Every database write stays on the API.
type gateFinalizer struct {
	ctx         workflow.Context
	apiCtx      workflow.Context
	completeCtx workflow.Context
	gitHubCtx   workflow.Context
	acts        *activity.Activities
	runID       uuid.UUID
	execID      uuid.UUID
	nodeID      uuid.UUID
	finalizing  *bool
}

func newGateFinalizer(
	ctx workflow.Context, acts *activity.Activities, runID, execID, nodeID uuid.UUID, workerTaskQueue string,
	finalizing *bool,
) *gateFinalizer {
	return &gateFinalizer{
		ctx:         ctx,
		apiCtx:      workflow.WithActivityOptions(ctx, gateAPIActivityOptions()),
		completeCtx: workflow.WithActivityOptions(ctx, gateCompleteActivityOptions()),
		gitHubCtx:   workflow.WithActivityOptions(ctx, gateGitHubActivityOptions(workerTaskQueue)),
		acts:        acts,
		runID:       runID,
		execID:      execID,
		nodeID:      nodeID,
		finalizing:  finalizing,
	}
}

// finalizeOutcome is what a finalize leaves the gate's wait to do.
type finalizeOutcome int

const (
	// finalizeEnded: send the completion; the gate is done, or its node failed.
	finalizeEnded finalizeOutcome = iota
	// finalizeRefused: the API sent the gate back to awaiting_human; wait for the next decision.
	finalizeRefused
	// finalizeAbandoned: the workflow was cancelled mid-finalize, and the run's end voids the
	// approval on the API. Refusing or completing now would only fail on the cancelled context.
	finalizeAbandoned
)

// claimHeld returns the approval held for this gate, which the API has claimed for finalizing,
// or "" when there is none.
func (f *gateFinalizer) claimHeld() string {
	var held string
	if err := workflow.ExecuteActivity(f.apiCtx, f.acts.ClaimHeldApproval,
		activity.GateRef{RunID: f.runID, NodeExecutionID: f.execID},
	).Get(f.ctx, &held); err != nil {
		// The claim may still have committed, leaving the gate finalizing past a reviewer's reach
		// until its timeout fails the node or the run ends; either voids the approval. Failing the
		// node here would end a gate nobody decided whenever the claim did not commit.
		workflow.GetLogger(f.ctx).Warn("Could not claim a held approval; waiting for a decision",
			"execID", f.execID, "err", err)
		return ""
	}
	return held
}

// settle finalizes one approval and reports whether the gate's wait is over.
func (f *gateFinalizer) settle(approvalID string, completionCh workflow.Channel) bool {
	// Cleared only once the run holds the completion: cleared before, newer input arriving in
	// between would replace a gate whose approval is already applied.
	*f.finalizing = true
	defer func() { *f.finalizing = false }()
	completion, outcome := f.finalize(approvalID)
	switch outcome {
	case finalizeEnded:
		completionCh.Send(f.ctx, completion)
		return true
	case finalizeAbandoned:
		return true
	default:
		return false
	}
}

// gateIssuesOnWorkerChange is the version marker of the roadmap-write-then-issue-filing branch.
const gateIssuesOnWorkerChange = "gate-issues-on-worker"

// asyncFinalizeMode is the finalize_mode a human gate is opened with; the API refuses to
// finalize an approval on a gate it did not write this marker onto.
const asyncFinalizeMode = "async"

func (f *gateFinalizer) finalize(approvalID string) (nodeCompletion, finalizeOutcome) {
	ref := activity.GateApprovalRef{RunID: f.runID, NodeExecutionID: f.execID, ApprovalID: approvalID}

	var plan activity.GatePlan
	if err := workflow.ExecuteActivity(f.apiCtx, f.acts.PlanGateFinalize, ref).Get(f.ctx, &plan); err != nil {
		return f.stepFailed(err)
	}
	switch plan.Outcome {
	case activity.GatePlanRefused:
		return f.refuse(ref, plan.Reason, nil)
	case activity.GatePlanHold:
		return f.hold(ref, nil)
	case activity.GatePlanProceed:
	default:
		return f.stepFailed(fmt.Errorf("plan answered %q", plan.Outcome))
	}

	var gh activity.GateGitHubResult
	// Scheduled with nothing to do, the step would still make the approval wait on a live Worker,
	// and refuse it when none picks the step up.
	if len(plan.Compares) > 0 || len(plan.PRs) > 0 {
		if err := workflow.ExecuteActivity(f.gitHubCtx, f.acts.RunGateGitHubSteps, activity.GateGitHubParams{
			RunID: f.runID, NodeExecutionID: f.execID, Compares: plan.Compares, PRs: plan.PRs,
			MergeMethod: plan.MergeMethod, VerifyOnly: plan.VerifyOnly,
		}).Get(f.ctx, &gh); err != nil {
			if f.ctx.Err() != nil {
				return nodeCompletion{execID: f.execID}, finalizeAbandoned
			}
			workflow.GetLogger(f.ctx).Warn("GitHub step failed; refusing the approval",
				"execID", f.execID, "approvalID", approvalID, "err", err)
			return f.refuse(ref, gitHubStepRefusal(err), nil)
		}
	}
	switch {
	case gh.Refused != "":
		// The merges made before the refusal are recorded by the API before it voids the approval.
		return f.refuse(ref, gh.Refused, gh.Merges)
	case gh.Stale:
		return f.hold(ref, gh.Compares)
	}

	if plan.WritesRoadmap {
		// Called only for a roadmap-writing plan: a version-1 history recorded the marker only on
		// that path. Oldest supported version is 1, so a pre-marker history fails here by name.
		workflow.GetVersion(f.ctx, gateIssuesOnWorkerChange, 1, 1)
		return f.writeFileComplete(ref, gh.Merges)
	}

	// The API refuses a one-step completion for an approved roadmap never materialized, so only a
	// gate that writes no roadmap may end here.
	var done activity.GateStepResult
	if err := workflow.ExecuteActivity(f.completeCtx, f.acts.CompleteGateFinalize,
		activity.GateCompleteParams{GateApprovalRef: ref, Merges: gh.Merges},
	).Get(f.ctx, &done); err != nil {
		return f.stepFailed(err)
	}
	if done.Outcome != activity.GateStepCompleted {
		return f.stepFailed(fmt.Errorf("complete answered %q", done.Outcome))
	}
	return f.ended(done), finalizeEnded
}

// writeFileComplete runs the split finalize path: the API writes the roadmap once and names the
// issues it wants filed, the run's Worker files them, and the API completes with the results.
// Filing is best-effort -- a failure here never refuses or fails the node, since the roadmap is
// already written and nothing would be undone by holding the gate.
func (f *gateFinalizer) writeFileComplete(ref activity.GateApprovalRef, merges []activity.GatePRResult) (nodeCompletion, finalizeOutcome) {
	var m activity.GateMaterialized
	if err := workflow.ExecuteActivity(f.completeCtx, f.acts.MaterializeGateApproval,
		activity.GateMaterializeParams{GateApprovalRef: ref, Merges: merges},
	).Get(f.ctx, &m); err != nil {
		return f.stepFailed(err)
	}

	issues := make([]activity.GateIssueResult, 0, len(m.Issues))
	if len(m.Issues) > 0 {
		var filed activity.GateIssuesResult
		if err := workflow.ExecuteActivity(f.gitHubCtx, f.acts.FileGateIssues, activity.GateIssueParams{
			RunID: f.runID, NodeExecutionID: f.execID, Since: m.Since, Issues: m.Issues,
		}).Get(f.ctx, &filed); err != nil {
			if f.ctx.Err() != nil {
				return nodeCompletion{execID: f.execID}, finalizeAbandoned
			}
			workflow.GetLogger(f.ctx).Warn("Issue step failed; completing with every task unfiled",
				"execID", f.execID, "approvalID", ref.ApprovalID, "err", err)
			reason := issueStepFailure(err)
			for _, want := range m.Issues {
				issues = append(issues, activity.GateIssueResult{TaskID: want.TaskID, Failure: reason})
			}
		} else {
			issues = filed.Issues
		}
	}

	var done activity.GateStepResult
	if err := workflow.ExecuteActivity(f.completeCtx, f.acts.CompleteGateFinalize,
		activity.GateCompleteParams{GateApprovalRef: ref, Merges: merges, Issues: issues},
	).Get(f.ctx, &done); err != nil {
		return f.stepFailed(err)
	}
	if done.Outcome != activity.GateStepCompleted {
		return f.stepFailed(fmt.Errorf("complete answered %q", done.Outcome))
	}
	return f.ended(done), finalizeEnded
}

func (f *gateFinalizer) hold(ref activity.GateApprovalRef, compares []activity.GateCompareResult) (nodeCompletion, finalizeOutcome) {
	var held activity.GateStepResult
	if err := workflow.ExecuteActivity(f.apiCtx, f.acts.HoldGateApproval,
		activity.GateHoldParams{GateApprovalRef: ref, Compares: compares},
	).Get(f.ctx, &held); err != nil {
		return f.stepFailed(err)
	}
	switch held.Outcome {
	case activity.GateStepHeld:
		return f.ended(held), finalizeEnded
	case activity.GateStepRefused:
		// Past the re-check cap the API refused the approval itself and reopened the gate.
		return nodeCompletion{execID: f.execID}, finalizeRefused
	default:
		return f.stepFailed(fmt.Errorf("hold answered %q", held.Outcome))
	}
}

func (f *gateFinalizer) refuse(ref activity.GateApprovalRef, reason string, merges []activity.GatePRResult) (nodeCompletion, finalizeOutcome) {
	if err := workflow.ExecuteActivity(f.apiCtx, f.acts.RefuseGateApproval,
		activity.GateRefuseParams{GateApprovalRef: ref, Reason: reason, Merges: merges},
	).Get(f.ctx, nil); err != nil {
		return f.stepFailed(err)
	}
	return nodeCompletion{execID: f.execID}, finalizeRefused
}

// stepFailed fails the node: the gate is left finalizing on the API, where no reviewer can decide it.
func (f *gateFinalizer) stepFailed(err error) (nodeCompletion, finalizeOutcome) {
	if f.ctx.Err() != nil {
		return nodeCompletion{execID: f.execID}, finalizeAbandoned
	}
	return nodeCompletion{nodeID: f.nodeID, execID: f.execID, err: fmt.Errorf("finalize approval: %w", err)}, finalizeEnded
}

func (f *gateFinalizer) ended(r activity.GateStepResult) nodeCompletion {
	refs := r.AttachmentRefs
	if refs == "" {
		refs = "{}"
	}
	return nodeCompletion{nodeID: f.nodeID, execID: f.execID, result: r.Result, artifactRefs: refs}
}

// gitHubStepRefusal is the reason the reviewer reads on the gate. It names only the failure's
// class: the Worker's error text can carry internal URLs and addresses.
func gitHubStepRefusal(err error) string {
	var timeoutErr *temporal.TimeoutError
	if !errors.As(err, &timeoutErr) {
		return "Finalizing could not reach GitHub: the GitHub step kept failing. Approve again to retry."
	}
	if timeoutErr.TimeoutType() == enumspb.TIMEOUT_TYPE_SCHEDULE_TO_START {
		return "Finalizing could not start: no Worker picked up the GitHub step."
	}
	return "Finalizing could not reach GitHub: the GitHub step did not finish in time."
}

// issueStepFailure is the per-task reason recorded when the issue step itself could not run. It
// names only the failure's class, never err's text, which can carry the run's GitHub token.
func issueStepFailure(err error) string {
	var timeoutErr *temporal.TimeoutError
	if !errors.As(err, &timeoutErr) {
		return "the issue step kept failing"
	}
	if timeoutErr.TimeoutType() == enumspb.TIMEOUT_TYPE_SCHEDULE_TO_START {
		return "no Worker picked up the issue step"
	}
	return "the issue step did not finish in time"
}

// buildPromptVariables builds the flat variable map for prompt template resolution.
// DB-backed variables (input.*, review_history) are loaded via activities in the main loop.
func buildPromptVariables(
	snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker,
	runID uuid.UUID,
	nodeID uuid.UUID,
	iteration int,
) map[string]string {
	vars := map[string]string{
		"run.id":    runID.String(),
		"iteration": fmt.Sprintf("%d", iteration),
	}

	node, ok := GetNodeByID(snap, nodeID)
	if ok {
		vars["node.label"] = node.Label
		for k, v := range node.ConfigOverrides {
			if s, scalar := scalarConfigValue(v); scalar {
				vars["node.config."+k] = s
			}
		}
	}

	// Populate run.* variables from snapshot inputs
	for k, v := range snap.Inputs {
		switch val := v.(type) {
		case string:
			vars["run."+k] = val
		default:
			if b, err := json.Marshal(val); err == nil {
				vars["run."+k] = string(b)
			}
		}
	}

	return vars
}

// scalarConfigValue renders a config_overrides value for a {node.config.<key>} placeholder; an
// object or array has no one-line form, so its placeholder stays unresolved and fails the node.
// A JSON number decodes as float64, which %v would print as 1e+06 from a million up.
func scalarConfigValue(v interface{}) (string, bool) {
	switch val := v.(type) {
	case string:
		return val, true
	case bool:
		return strconv.FormatBool(val), true
	case float64:
		return strconv.FormatFloat(val, 'f', -1, 64), true
	}
	return "", false
}

// extractConfigField extracts a string field from config overrides map
func extractConfigField(overrides map[string]interface{}, key string) string {
	if overrides == nil {
		return ""
	}
	if v, ok := overrides[key]; ok {
		return fmt.Sprintf("%v", v)
	}
	return ""
}

// taskContextFields flattens a snapshot's TaskContext (nil-safe) into the plain
// strings ExecuteAINodeFromSnapshotParams expects, so every node execution's
// config.json carries the same triggering-Task identity. Absent
// entirely (all empty strings) when the run wasn't started from a Task;
// Story/Epic are independently empty if that level no longer resolves
// even though TaskID is set.
func taskContextFields(snap *state.GraphRuntimeSnapshot) (taskID, taskTitle, storyID, storyTitle, epicID, epicTitle string) {
	if snap.TaskContext == nil {
		return "", "", "", "", "", ""
	}
	tc := snap.TaskContext
	taskID = tc.TaskID.String()
	taskTitle = tc.TaskTitle
	if tc.StoryID != nil {
		storyID = tc.StoryID.String()
	}
	if tc.StoryTitle != nil {
		storyTitle = *tc.StoryTitle
	}
	if tc.EpicID != nil {
		epicID = tc.EpicID.String()
	}
	if tc.EpicTitle != nil {
		epicTitle = *tc.EpicTitle
	}
	return taskID, taskTitle, storyID, storyTitle, epicID, epicTitle
}

// openBlockerFields flattens a snapshot's TaskContext.OpenBlockers (nil-safe) into
// the []activity.OpenBlockerParam shape ExecuteAINodeFromSnapshotParams expects,
// mirroring taskContextFields above. Returns nil when the run wasn't started from
// a Task or the Task has no open blockers — ExecuteAINodeFromSnapshot omits the
// open_blockers key entirely in that case.
func openBlockerFields(snap *state.GraphRuntimeSnapshot) []activity.OpenBlockerParam {
	if snap.TaskContext == nil || len(snap.TaskContext.OpenBlockers) == 0 {
		return nil
	}
	blockers := make([]activity.OpenBlockerParam, 0, len(snap.TaskContext.OpenBlockers))
	for _, b := range snap.TaskContext.OpenBlockers {
		blockers = append(blockers, activity.OpenBlockerParam{
			ItemType: b.ItemType,
			ItemID:   b.ItemID.String(),
			Title:    b.Title,
			Status:   b.Status,
		})
	}
	return blockers
}

// snapInputString reads a run input as a string; "" when absent or not a string.
func snapInputString(snap *state.GraphRuntimeSnapshot, key string) string {
	v, _ := snap.Inputs[key].(string)
	return v
}
