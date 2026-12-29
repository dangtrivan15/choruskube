package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/mock"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

// nodeRows fakes the api-server's node_execution rows for one run. Like the real table it
// holds one row per (run, template node, iteration), so a create that repeats a node's
// iteration fails as the api-server's plain insert does; and a call naming an execution it
// never created fails as the api-server's 404 does. A mock that hands back fixed ids sees
// neither, and passes a run that creates a node twice.
type nodeRows struct {
	mu sync.Mutex
	// preset names the id a node's iteration-1 row gets, for a test that must signal it.
	preset   map[uuid.UUID]uuid.UUID
	rows     map[rowKey]uuid.UUID
	keyOf    map[uuid.UUID]rowKey
	attempts map[uuid.UUID][]int
	// ran lists, per node, the execution id each of its agent steps was dispatched with.
	ran map[uuid.UUID][]uuid.UUID
	// models is the model each execution's agent step was dispatched with.
	models map[rowKey]string
	// finished is every agent step's node, in the order the steps returned.
	finished    []uuid.UUID
	statuses    []activity.UpdateNodeExecStatusParams
	runStatuses []string
	decisions   map[rowKey]string
	// decisionReads and decisionWrites are the executions whose decision was read or set, in order.
	decisionReads  []uuid.UUID
	decisionWrites []uuid.UUID
	// jobsDeleted is every execution whose workload was deleted, in order.
	jobsDeleted []uuid.UUID
	logs        []activity.WriteExecutionLogParams
	runLog      []activity.AppendRunLogParams
	// failing names the executions whose agent step fails.
	failing map[rowKey]bool
	// refuse, when set, fails a create before it reaches the table, as a quota refusal does.
	refuse func(p activity.CreateNodeExecParams) error
}

type rowKey struct {
	node      uuid.UUID
	iteration int
}

func (r *nodeRows) create(_ context.Context, p activity.CreateNodeExecParams) (uuid.UUID, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.attempts[p.TemplateNodeID] = append(r.attempts[p.TemplateNodeID], p.Iteration)
	if r.refuse != nil {
		if err := r.refuse(p); err != nil {
			return uuid.Nil, err
		}
	}
	key := rowKey{p.TemplateNodeID, p.Iteration}
	if _, taken := r.rows[key]; taken {
		return uuid.Nil, fmt.Errorf("create node execution: duplicate key violates unique constraint "+
			"node_execution_workflow_run_id_template_node_id_iteration_key (%s, iteration %d)", p.Label, p.Iteration)
	}
	id := uuid.New()
	if preset, ok := r.preset[p.TemplateNodeID]; ok && p.Iteration == 1 {
		id = preset
	}
	r.rows[key] = id
	r.keyOf[id] = key
	return id, nil
}

func (r *nodeRows) execute(_ context.Context, p activity.ExecuteAINodeFromSnapshotParams) (activity.CallbackResult, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	node := p.Identity.TemplateNodeID
	r.ran[node] = append(r.ran[node], p.Identity.NodeExecutionID)
	key, ok := r.keyOf[p.Identity.NodeExecutionID]
	if !ok {
		return activity.CallbackResult{}, fmt.Errorf("prepare: node execution not found: %s", p.Identity.NodeExecutionID)
	}
	r.models[key] = p.Node.Model
	if r.failing[key] {
		return activity.CallbackResult{}, temporal.NewNonRetryableApplicationError("agent exited 1", "AgentFailed", nil)
	}
	r.finished = append(r.finished, node)
	return activity.CallbackResult{}, nil
}

func (r *nodeRows) appendRunLog(_ context.Context, p activity.AppendRunLogParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.runLog = append(r.runLog, p)
	return nil
}

// runLogOf is node label's run-log entries, as "status: error" in the order they were appended.
func (r *nodeRows) runLogOf(label string) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var entries []string
	for _, p := range r.runLog {
		if p.NodeLabel == label {
			entries = append(entries, p.Status+": "+p.ErrorMessage)
		}
	}
	return entries
}

func (r *nodeRows) decision(_ context.Context, p activity.GetNodeDecisionParams) (string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.decisionReads = append(r.decisionReads, p.NodeExecutionID)
	key, ok := r.keyOf[p.NodeExecutionID]
	if !ok {
		return "", fmt.Errorf("node execution not found: %s", p.NodeExecutionID)
	}
	if d, ok := r.decisions[key]; ok {
		return d, nil
	}
	return "no_decision", nil
}

func (r *nodeRows) setDecision(_ context.Context, p activity.SetNodeDecisionParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.decisionWrites = append(r.decisionWrites, p.NodeExecutionID)
	return nil
}

func (r *nodeRows) deleteJob(_ context.Context, p activity.DeleteAgentJobParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.jobsDeleted = append(r.jobsDeleted, p.NodeExecutionID)
	return nil
}

func (r *nodeRows) writeLog(_ context.Context, p activity.WriteExecutionLogParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.logs = append(r.logs, p)
	return nil
}

func (r *nodeRows) updateStatus(_ context.Context, p activity.UpdateNodeExecStatusParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.statuses = append(r.statuses, p)
	if _, ok := r.keyOf[p.NodeExecutionID]; !ok {
		return fmt.Errorf("node execution not found: %s", p.NodeExecutionID)
	}
	return nil
}

func (r *nodeRows) updateRunStatus(_ context.Context, p activity.UpdateRunStatusParams) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.runStatuses = append(r.runStatuses, p.Status)
	return nil
}

// createAttempts is the iteration of every CreateNodeExecution attempt for node, retries included.
func (r *nodeRows) createAttempts(node uuid.UUID) []int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]int(nil), r.attempts[node]...)
}

func (r *nodeRows) ranWith(node uuid.UUID) []uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]uuid.UUID(nil), r.ran[node]...)
}

func (r *nodeRows) row(node uuid.UUID, iteration int) uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.rows[rowKey{node, iteration}]
}

func (r *nodeRows) model(node uuid.UUID, iteration int) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.models[rowKey{node, iteration}]
}

func (r *nodeRows) finishOrder() []uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]uuid.UUID(nil), r.finished...)
}

// statusesOf is every status written for exec, in order.
func (r *nodeRows) statusesOf(exec uuid.UUID) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var statuses []string
	for _, p := range r.statuses {
		if p.NodeExecutionID == exec {
			statuses = append(statuses, p.Status)
		}
	}
	return statuses
}

// decisionReadsOf is every execution of node whose decision was read, in order.
func (r *nodeRows) decisionReadsOf(node uuid.UUID) []uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	var execs []uuid.UUID
	for _, exec := range r.decisionReads {
		if r.keyOf[exec].node == node {
			execs = append(execs, exec)
		}
	}
	return execs
}

func (r *nodeRows) writtenDecisions() []uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]uuid.UUID(nil), r.decisionWrites...)
}

func (r *nodeRows) deletedJobs() []uuid.UUID {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]uuid.UUID(nil), r.jobsDeleted...)
}

// logsOf is exec's execution log, as "level: message" in the order it was written.
func (r *nodeRows) logsOf(exec uuid.UUID) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var lines []string
	for _, p := range r.logs {
		if p.NodeExecutionID == exec {
			lines = append(lines, p.Level+": "+p.Message)
		}
	}
	return lines
}

func (r *nodeRows) failures(exec uuid.UUID) []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var msgs []string
	for _, p := range r.statuses {
		if p.NodeExecutionID == exec && p.Status == "failed" && p.ErrorMessage != nil {
			msgs = append(msgs, *p.ErrorMessage)
		}
	}
	return msgs
}

func (r *nodeRows) finalRunStatus() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.runStatuses) == 0 {
		return ""
	}
	return r.runStatuses[len(r.runStatuses)-1]
}

// fakeNodeRows stubs every activity a run of snapshot reaches, backed by one nodeRows. held
// delays a node's agent step by the given workflow-clock duration.
func (s *DAGExecutorTestSuite) fakeNodeRows(runID uuid.UUID, snapshot string, held map[uuid.UUID]time.Duration) *nodeRows {
	r := &nodeRows{
		preset:    map[uuid.UUID]uuid.UUID{},
		rows:      map[rowKey]uuid.UUID{},
		keyOf:     map[uuid.UUID]rowKey{},
		attempts:  map[uuid.UUID][]int{},
		ran:       map[uuid.UUID][]uuid.UUID{},
		models:    map[rowKey]string{},
		decisions: map[rowKey]string{},
		failing:   map[rowKey]bool{},
	}
	s.env.OnActivity("GetGraphRuntime", mock.Anything, runID).Return(snapshot, nil)
	s.env.OnActivity("UpdateWorkflowRunStatus", mock.Anything, mock.Anything).Return(r.updateRunStatus)
	s.env.OnActivity("CreateNodeExecution", mock.Anything, mock.Anything).Return(r.create)
	s.env.OnActivity("UpdateNodeExecutionStatus", mock.Anything, mock.Anything).Return(r.updateStatus).Maybe()
	s.onGateOpen = func(ctx context.Context, p activity.OpenHumanGateParams) error {
		return r.updateStatus(ctx, activity.UpdateNodeExecStatusParams{
			RunID: p.RunID, NodeExecutionID: p.NodeExecutionID, Status: "awaiting_human", FinalizeMode: p.FinalizeMode,
		})
	}
	s.env.OnActivity("GetNodeDecision", mock.Anything, mock.Anything).Return(r.decision).Maybe()
	// Registered before the catch-all below: testify takes the first matching expectation.
	for node, d := range held {
		node := node
		s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.MatchedBy(func(p activity.ExecuteAINodeFromSnapshotParams) bool {
			return p.Identity.TemplateNodeID == node
		})).After(d).Return(r.execute)
	}
	s.env.OnActivity("ExecuteAINodeFromSnapshot", mock.Anything, mock.Anything).Return(r.execute).Maybe()

	s.env.OnActivity("InitRunLog", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("AppendRunLog", mock.Anything, mock.Anything).Return(r.appendRunLog).Maybe()
	s.env.OnActivity("WriteExecutionLog", mock.Anything, mock.Anything).Return(r.writeLog).Maybe()
	s.env.OnActivity("SetTraversedEdges", mock.Anything, mock.Anything).Return(nil).Maybe()
	s.env.OnActivity("SetNodeDecision", mock.Anything, mock.Anything).Return(r.setDecision).Maybe()
	s.env.OnActivity("LoadPredecessorInputs", mock.Anything, mock.Anything).Return(map[string]string{}, nil).Maybe()
	s.env.OnActivity("LoadRequiredInputArtifacts", mock.Anything, mock.Anything).Return(activity.LoadRequiredInputArtifactsResult{}, nil).Maybe()
	s.env.OnActivity("LoadReviewHistoryJSON", mock.Anything, mock.Anything).Return("[]", nil).Maybe()
	s.env.OnActivity("FetchPodLogs", mock.Anything, mock.Anything).Return("", nil).Maybe()
	s.env.OnActivity("DeleteAgentJob", mock.Anything, mock.Anything).Return(r.deleteJob).Maybe()
	s.env.OnActivity("CleanupRunBranches", mock.Anything, mock.Anything).Return(activity.BranchCleanupResult{}, nil).Maybe()
	return r
}

// withSupervisorEdges adds the edges a template's Supervisor is given when the template is saved:
// an `escalate` edge from every agent node to it, and a `route:<label>` edge from it to every
// other node but End.
func (s *DAGExecutorTestSuite) withSupervisorEdges(snapshot string) string {
	var doc map[string]interface{}
	s.Require().NoError(json.Unmarshal([]byte(snapshot), &doc))
	nodes, _ := doc["nodes"].([]interface{})
	edges, _ := doc["edges"].([]interface{})
	marked := func(n map[string]interface{}, key string) bool {
		co, _ := n["configOverrides"].(map[string]interface{})
		return co[key] == true
	}

	hub := ""
	for _, raw := range nodes {
		if n := raw.(map[string]interface{}); marked(n, RoutingHubKey) {
			hub = n["templateNodeId"].(string)
		}
	}
	s.Require().NotEmpty(hub, "the snapshot declares no Supervisor")
	for _, raw := range nodes {
		n := raw.(map[string]interface{})
		id := n["templateNodeId"].(string)
		if id == hub {
			continue
		}
		if t := n["executorType"]; t == "ai" || t == "both" {
			edges = append(edges, map[string]interface{}{
				"sourceNodeId": id, "targetNodeId": hub, "condition": EscalateDecision, "kind": "escalate"})
		}
		if !marked(n, EndKey) {
			edges = append(edges, map[string]interface{}{
				"sourceNodeId": hub, "targetNodeId": id, "condition": "route:" + n["label"].(string), "kind": "re_route"})
		}
	}
	doc["edges"] = edges
	out, err := json.Marshal(doc)
	s.Require().NoError(err)
	return string(out)
}

// diamond is start → {a, b} → join, every edge unconditional and every node an AI node.
type diamond struct {
	runID, start, a, b, join uuid.UUID
	// edges are start→a, start→b, a→join and b→join, in snapshot order.
	edges [4]uuid.UUID
	rows  *nodeRows
}

func (s *DAGExecutorTestSuite) newDiamond() diamond {
	d := diamond{runID: s.dagRunID(), start: uuid.New(), a: uuid.New(), b: uuid.New(), join: uuid.New(),
		edges: [4]uuid.UUID{uuid.New(), uuid.New(), uuid.New(), uuid.New()}}
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + d.start.String() + `", "label": "start", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true},
			{"templateNodeId": "` + d.a.String() + `", "label": "a", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + d.b.String() + `", "label": "b", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + d.join.String() + `", "label": "join", "executorType": "ai", "timeoutSeconds": 1800}
		],
		"edges": [
			{"templateEdgeId": "` + d.edges[0].String() + `", "sourceNodeId": "` + d.start.String() + `", "targetNodeId": "` + d.a.String() + `", "kind": "forward"},
			{"templateEdgeId": "` + d.edges[1].String() + `", "sourceNodeId": "` + d.start.String() + `", "targetNodeId": "` + d.b.String() + `", "kind": "forward"},
			{"templateEdgeId": "` + d.edges[2].String() + `", "sourceNodeId": "` + d.a.String() + `", "targetNodeId": "` + d.join.String() + `", "kind": "forward"},
			{"templateEdgeId": "` + d.edges[3].String() + `", "sourceNodeId": "` + d.b.String() + `", "targetNodeId": "` + d.join.String() + `", "kind": "forward"}
		]
	}`
	d.rows = s.fakeNodeRows(d.runID, snapshot, nil)
	return d
}

func (s *DAGExecutorTestSuite) runDAG(runID uuid.UUID) {
	s.env.ExecuteWorkflow(DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1, WorkerTaskQueue: testWorkerQueue,
	})
	s.True(s.env.IsWorkflowCompleted())
	s.NoError(s.env.GetWorkflowError())
}

// TestFanInJoinIsCreatedAndRunOnce: each of the join's two predecessors fires its edge to the
// join, and only the first may create the join's execution. The table refuses a second create
// at the same iteration, and a join left without its row runs under a nil execution id that
// fails the run.
func (s *DAGExecutorTestSuite) TestFanInJoinIsCreatedAndRunOnce() {
	d := s.newDiamond()

	s.runDAG(d.runID)

	s.Equal([]int{1}, d.rows.createAttempts(d.join), "the join's execution is created once")
	s.Equal([]uuid.UUID{d.rows.row(d.join, 1)}, d.rows.ranWith(d.join), "the join runs once, as the row it was created with")
	s.Equal("completed", d.rows.finalRunStatus())
}

// TestEdgeStatesAreReportedWhenTheyChange: the run reports its edge states each time a completion
// changes them, and only then, ending with every edge of the finished diamond arrived.
func (s *DAGExecutorTestSuite) TestEdgeStatesAreReportedWhenTheyChange() {
	d := s.newDiamond()

	s.runDAG(d.runID)

	reports := s.reportedEdgeStates()
	s.Require().NotEmpty(reports)
	for i, report := range reports {
		s.Equal(d.runID, report.RunID)
		if i > 0 {
			s.NotEqual(reports[i-1].Edges, report.Edges, "report %d repeats the one before it", i)
		}
	}
	var allArrived []state.EdgeStateEntry
	for _, id := range d.edges {
		allArrived = append(allArrived, state.EdgeStateEntry{TemplateEdgeID: id, State: "arrived"})
	}
	s.Equal(allArrived, reports[len(reports)-1].Edges)
	s.Equal("completed", d.rows.finalRunStatus())
}

// TestAFailedEdgeStateReportLeavesTheRunGoing: edge states are only displayed, so a report the API
// refuses is logged and the run completes as it would have.
func (s *DAGExecutorTestSuite) TestAFailedEdgeStateReportLeavesTheRunGoing() {
	d := s.newDiamond()
	s.edgeReportErr = temporal.NewNonRetryableApplicationError("api error 500", "APIError", nil)

	s.runDAG(d.runID)

	s.NotEmpty(s.reportedEdgeStates())
	s.Equal([]uuid.UUID{d.rows.row(d.join, 1)}, d.rows.ranWith(d.join))
	s.Equal("completed", d.rows.finalRunStatus())
}

// TestFanInJoinInsideALoopIsCreatedOncePerPass: a join re-activated by a loop is pending at
// iteration 2 when its second predecessor fires. That activation must leave it alone too; it
// would otherwise create iteration 1 again, a row the first pass already holds.
func (s *DAGExecutorTestSuite) TestFanInJoinInsideALoopIsCreatedOncePerPass() {
	runID := s.dagRunID()
	start, a, b, join, end := uuid.New(), uuid.New(), uuid.New(), uuid.New(), uuid.New()
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + start.String() + `", "label": "start", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true},
			{"templateNodeId": "` + a.String() + `", "label": "a", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + b.String() + `", "label": "b", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + join.String() + `", "label": "join", "executorType": "ai", "timeoutSeconds": 1800},
			` + endNodeJSON(end) + `
		],
		"edges": [
			{"sourceNodeId": "` + start.String() + `", "targetNodeId": "` + a.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + start.String() + `", "targetNodeId": "` + b.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + a.String() + `", "targetNodeId": "` + join.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + b.String() + `", "targetNodeId": "` + join.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + join.String() + `", "targetNodeId": "` + a.String() + `", "condition": "rejected", "kind": "send_back"},
			{"sourceNodeId": "` + join.String() + `", "targetNodeId": "` + b.String() + `", "condition": "rejected", "kind": "send_back"},
			{"sourceNodeId": "` + join.String() + `", "targetNodeId": "` + end.String() + `", "condition": "approved", "kind": "end"}
		]
	}`
	rows := s.fakeNodeRows(runID, snapshot, nil)
	rows.decisions[rowKey{join, 1}] = "rejected"
	rows.decisions[rowKey{join, 2}] = "approved"

	s.runDAG(runID)

	s.Equal([]int{1, 2}, rows.createAttempts(a), "a loops once")
	s.Equal([]int{1, 2}, rows.createAttempts(b), "b loops once")
	s.Equal([]int{1, 2}, rows.createAttempts(join), "the join is created once per pass")
	s.Equal([]uuid.UUID{rows.row(join, 1), rows.row(join, 2)}, rows.ranWith(join))
	s.Equal("completed", rows.finalRunStatus())
}

// TestSupervisorRouteToAPendingTargetWaitsForItsRunningPredecessor: final_approval is already
// pending, activated by code_review and waiting on test, when the Supervisor routes to it. The route
// creates nothing and releases nothing: final_approval still waits for test, which this graph holds
// running for an hour.
func (s *DAGExecutorTestSuite) TestSupervisorRouteToAPendingTargetWaitsForItsRunningPredecessor() {
	runID := s.dagRunID()
	implement, codeReview, test, triage := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	finalApproval, supervisor, end := uuid.New(), uuid.New(), uuid.New()
	execSupervisor := uuid.New()
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + implement.String() + `", "label": "implement", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true},
			{"templateNodeId": "` + codeReview.String() + `", "label": "code_review", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + test.String() + `", "label": "test", "executorType": "ai", "timeoutSeconds": 7200},
			{"templateNodeId": "` + triage.String() + `", "label": "triage", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + finalApproval.String() + `", "label": "final_approval", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + supervisor.String() + `", "label": "supervisor", "executorType": "human", "timeoutSeconds": 3600, "configOverrides": {"routing_hub": true}},
			` + endNodeJSON(end) + `
		],
		"edges": [
			{"sourceNodeId": "` + implement.String() + `", "targetNodeId": "` + codeReview.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + implement.String() + `", "targetNodeId": "` + test.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + implement.String() + `", "targetNodeId": "` + triage.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + codeReview.String() + `", "targetNodeId": "` + finalApproval.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + test.String() + `", "targetNodeId": "` + finalApproval.String() + `", "condition": "approved", "kind": "forward"},
			{"sourceNodeId": "` + test.String() + `", "targetNodeId": "` + end.String() + `", "condition": "no_decision", "kind": "end"}
		]
	}`
	snapshot = s.withSupervisorEdges(snapshot)
	// Workflow-clock order: code_review activates final_approval at once; triage escalates a
	// minute later; test finishes an hour in.
	rows := s.fakeNodeRows(runID, snapshot, map[uuid.UUID]time.Duration{
		triage: time.Minute,
		test:   time.Hour,
	})
	rows.preset[supervisor] = execSupervisor
	rows.decisions[rowKey{triage, 1}] = "escalate"
	rows.decisions[rowKey{supervisor, 1}] = "route:final_approval"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:final_approval",
		})
	}, 0)

	s.runDAG(runID)

	s.Equal([]int{1}, rows.createAttempts(finalApproval), "the route reuses the pending execution")
	s.Equal([]uuid.UUID{rows.row(finalApproval, 1)}, rows.ranWith(finalApproval))
	order := rows.finishOrder()
	s.Less(indexOf(order, test), indexOf(order, finalApproval), "final_approval waits for test")
	s.Equal("completed", rows.finalRunStatus())
}

func indexOf(ids []uuid.UUID, id uuid.UUID) int {
	for i, v := range ids {
		if v == id {
			return i
		}
	}
	return -1
}

// refusedTargetRun is A → B, where B's first create is refused and A is retried an hour in.
func (s *DAGExecutorTestSuite) refusedTargetRun() (runID, nodeA, nodeB uuid.UUID, rows *nodeRows) {
	runID = s.dagRunID()
	nodeA, nodeB = uuid.New(), uuid.New()
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + nodeA.String() + `", "label": "A", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true},
			{"templateNodeId": "` + nodeB.String() + `", "label": "B", "executorType": "ai", "timeoutSeconds": 1800}
		],
		"edges": [
			{"sourceNodeId": "` + nodeA.String() + `", "targetNodeId": "` + nodeB.String() + `", "kind": "forward"}
		]
	}`
	rows = s.fakeNodeRows(runID, snapshot, nil)
	refused := false
	rows.refuse = func(p activity.CreateNodeExecParams) error {
		if p.TemplateNodeID != nodeB || refused {
			return nil
		}
		refused = true
		return temporal.NewNonRetryableApplicationError("organization quota exceeded", "QUOTA_EXCEEDED", nil)
	}
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalRetryNode, RetryNodeSignal{TemplateNodeID: nodeA.String()})
	}, time.Hour)
	return runID, nodeA, nodeB, rows
}

// TestRefusedTargetCreateFailsTheCompletingNode: when a target's execution cannot be created,
// the node whose edge fired is failed with the reason, so an operator can retry it. The target
// is never dispatched without a row, and retrying the node activates the target.
func (s *DAGExecutorTestSuite) TestRefusedTargetCreateFailsTheCompletingNode() {
	runID, nodeA, nodeB, rows := s.refusedTargetRun()

	s.runDAG(runID)

	failures := rows.failures(rows.row(nodeA, 1))
	s.Require().Len(failures, 1, "A is failed once, for B")
	s.Contains(failures[0], "B")
	s.Contains(failures[0], "organization quota exceeded")
	s.NotContains(rows.ranWith(nodeB), uuid.Nil, "B is never dispatched without its row")
	s.Equal([]int{1, 2}, rows.createAttempts(nodeA), "A is retried")
	s.Equal([]uuid.UUID{rows.row(nodeB, 1)}, rows.ranWith(nodeB), "the retried A activates B")
	s.Contains(rows.runStatuses, "awaiting_retry")
	s.Equal("completed", rows.finalRunStatus())
}

// TestRefusedTargetCreateRecordsTheFailureInTheRunLog: A's completion is already in the run
// log, routed to B, when B's create is refused. Later agents read that log, so A's failure
// must follow it there.
func (s *DAGExecutorTestSuite) TestRefusedTargetCreateRecordsTheFailureInTheRunLog() {
	runID, _, _, rows := s.refusedTargetRun()

	s.runDAG(runID)

	entries := rows.runLogOf("A")
	s.Require().Len(entries, 3, "completed, failed, then the retry's completed: %v", entries)
	s.Equal("completed: ", entries[0])
	s.True(strings.HasPrefix(entries[1], "failed: failed to activate B: "), entries[1])
	s.Contains(entries[1], "organization quota exceeded")
	s.Equal("completed: ", entries[2])
}

// failedTarget is entry → {target, triage}. target runs as soon as entry completes and fails;
// triage holds two minutes, so a decision it reaches comes later. target is also a self-looping
// review node (--rejected--> target) whose model depends on its review pass.
type failedTarget struct {
	runID, entry, target, triage, supervisor uuid.UUID
	rows                                     *nodeRows
}

func (s *DAGExecutorTestSuite) newFailedTarget() failedTarget {
	f := failedTarget{runID: s.dagRunID(), entry: uuid.New(), target: uuid.New(), triage: uuid.New(),
		supervisor: uuid.New()}
	end := uuid.New()
	snapshot := `{
		"nodes": [
			{"templateNodeId": "` + f.entry.String() + `", "label": "entry", "executorType": "ai", "timeoutSeconds": 1800, "isEntrypoint": true},
			{"templateNodeId": "` + f.target.String() + `", "label": "target", "executorType": "ai", "timeoutSeconds": 1800, "model": "static-model", "configOverrides": {"model_first_iteration": "first-pass-model", "model_subsequent_iteration": "later-pass-model"}},
			{"templateNodeId": "` + f.triage.String() + `", "label": "triage", "executorType": "ai", "timeoutSeconds": 1800},
			{"templateNodeId": "` + f.supervisor.String() + `", "label": "supervisor", "executorType": "human", "timeoutSeconds": 3600, "configOverrides": {"routing_hub": true}},
			` + endNodeJSON(end) + `
		],
		"edges": [
			{"sourceNodeId": "` + f.entry.String() + `", "targetNodeId": "` + f.target.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + f.entry.String() + `", "targetNodeId": "` + f.triage.String() + `", "kind": "forward"},
			{"sourceNodeId": "` + f.target.String() + `", "targetNodeId": "` + f.target.String() + `", "condition": "rejected", "kind": "send_back"},
			{"sourceNodeId": "` + f.target.String() + `", "targetNodeId": "` + end.String() + `", "condition": "no_decision", "kind": "end"}
		]
	}`
	snapshot = s.withSupervisorEdges(snapshot)
	f.rows = s.fakeNodeRows(f.runID, snapshot, map[uuid.UUID]time.Duration{f.triage: 2 * time.Minute})
	f.rows.failing[rowKey{f.target, 1}] = true
	return f
}

// routeToFailedTarget has triage escalate two minutes in and the Supervisor route to target.
func (s *DAGExecutorTestSuite) routeToFailedTarget(f failedTarget) {
	execSupervisor := uuid.New()
	f.rows.preset[f.supervisor] = execSupervisor
	f.rows.decisions[rowKey{f.triage, 1}] = "escalate"
	f.rows.decisions[rowKey{f.supervisor, 1}] = "route:target"
	s.env.RegisterDelayedCallback(func() {
		s.env.SignalWorkflow(SignalHumanDecisionPrefix+execSupervisor.String(), HumanDecisionSignal{
			NodeExecutionID: execSupervisor.String(),
			Decision:        "route:target",
		})
	}, 0)
}

// TestSupervisorRouteToAFailedTargetRunsItAgain: triage escalates after target failed, and the
// Supervisor routes to target. The route runs it again as an operator retry would: at the next
// iteration but the same review pass.
func (s *DAGExecutorTestSuite) TestSupervisorRouteToAFailedTargetRunsItAgain() {
	f := s.newFailedTarget()
	s.routeToFailedTarget(f)

	s.runDAG(f.runID)

	s.Empty(f.rows.failures(f.rows.row(f.supervisor, 1)), "the Supervisor is not failed for routing to a failed node")
	s.Equal([]int{1, 2}, f.rows.createAttempts(f.target), "the route creates the next iteration")
	s.Equal([]uuid.UUID{f.rows.row(f.target, 1), f.rows.row(f.target, 2)}, f.rows.ranWith(f.target))
	s.Equal("first-pass-model", f.rows.model(f.target, 1))
	s.Equal("first-pass-model", f.rows.model(f.target, 2), "a re-run of the first review pass is not a second pass")
	s.NotContains(f.rows.runStatuses, "awaiting_retry")
	s.Equal("completed", f.rows.finalRunStatus())
}

// TestSupervisorRouteToAFailedLaterReviewPassKeepsIt: target's first pass completes "rejected",
// so its self-loop runs a second review pass, which fails. The Supervisor's re-run of it is still
// the second pass, not a first one.
func (s *DAGExecutorTestSuite) TestSupervisorRouteToAFailedLaterReviewPassKeepsIt() {
	f := s.newFailedTarget()
	f.rows.failing[rowKey{f.target, 1}] = false
	f.rows.failing[rowKey{f.target, 2}] = true
	f.rows.decisions[rowKey{f.target, 1}] = "rejected"
	s.routeToFailedTarget(f)

	s.runDAG(f.runID)

	s.Equal([]int{1, 2, 3}, f.rows.createAttempts(f.target), "the self-loop, then the route")
	s.Equal("first-pass-model", f.rows.model(f.target, 1))
	s.Equal("later-pass-model", f.rows.model(f.target, 2))
	s.Equal("later-pass-model", f.rows.model(f.target, 3), "a re-run of the second review pass is still the second")
	s.Equal("completed", f.rows.finalRunStatus())
}
