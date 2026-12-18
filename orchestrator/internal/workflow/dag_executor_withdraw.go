package workflow

import (
	"fmt"
	"slices"
	"strings"

	"github.com/google/uuid"
	"go.temporal.io/sdk/workflow"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

// supervisorOf returns the template's Supervisor and its tracker, nil until it is first activated.
func supervisorOf(snap *state.GraphRuntimeSnapshot, nodes map[uuid.UUID]*nodeTracker) (uuid.UUID, *nodeTracker) {
	hub, ok := FindRoutingHub(snap)
	if !ok {
		return uuid.Nil, nil
	}
	return hub.TemplateNodeID, nodes[hub.TemplateNodeID]
}

// withdrawEscalations says that the superseded escalations, whose nodes run again on newer input, are no longer
// the Supervisor's to answer, and withdraws its open pass once it answers none. It returns the withdrawn pass's
// execution, or uuid.Nil.
func withdrawEscalations(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, completions int, superseded []supersession,
) uuid.UUID {
	hubID, hub := supervisorOf(snap, nodes)
	if hub == nil || hub.status == "completed" {
		return uuid.Nil
	}
	words := wordWithdrawal(superseded)
	// Answered already: withdrawn, the pass would leave the approval's merges applied under an invalidated pass.
	if hub.finalizing {
		hub.supersededWhileApplying = append(hub.supersededWhileApplying, superseded...)
		warnExecution(ctx, dbCtx, params.RunID, hub.execID, words.stands())
		return uuid.Nil
	}
	if answersAny(snap, nodes, hubID, hub) {
		warnExecution(ctx, dbCtx, params.RunID, hub.execID, words.partial())
		return uuid.Nil
	}
	return withdrawPass(ctx, dbCtx, workloadCtx, params, snap, nodes, completions, words.full())
}

// withdrawKept withdraws the escalations superseded while the approval of the Supervisor's pass execID was applied,
// once that approval no longer is: refused, so the pass waits again, or failed with the pass. The pass goes with
// them if it answers none.
func withdrawKept(
	ctx, dbCtx, workloadCtx workflow.Context, params DAGExecutorParams, snap *state.GraphRuntimeSnapshot,
	nodes map[uuid.UUID]*nodeTracker, completions int, execID uuid.UUID,
) {
	hubID, hub := supervisorOf(snap, nodes)
	if hub == nil || hub.execID != execID || len(hub.supersededWhileApplying) == 0 {
		return
	}
	words := wordWithdrawal(hub.supersededWhileApplying)
	hub.supersededWhileApplying = nil
	if answersAny(snap, nodes, hubID, hub) {
		warnExecution(ctx, dbCtx, params.RunID, hub.execID, words.partial())
		return
	}
	withdrawPass(ctx, dbCtx, workloadCtx, params, snap, nodes, completions, words.full())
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
	hubID, hub := supervisorOf(snap, nodes)
	// The withdrawn pass keeps no execution, so a completion still in flight from it is ignored.
	nodes[hubID] = &nodeTracker{
		status: "completed", iteration: hub.iteration, reviewPass: hub.reviewPass, activatedAt: hub.activatedAt,
		completedAt: completions, voidedIteration: hub.voidedIteration,
	}
	stopPass(ctx, dbCtx, workloadCtx, params, snap, hub, hubID, message)
	return hub.execID
}

// supersession is an escalation the Supervisor's pass answered whose node runs again on newer input from sender.
type supersession struct{ node, sender string }

// withdrawalWords words supersessions in the Supervisor's log: the nodes and senders in the order they came, each
// named once, with the number the nodes take.
type withdrawalWords struct{ names, s, runs, it, from string }

func wordWithdrawal(superseded []supersession) withdrawalWords {
	var nodes, senders []string
	for _, sup := range superseded {
		if !slices.Contains(nodes, sup.node) {
			nodes = append(nodes, sup.node)
		}
		if !slices.Contains(senders, sup.sender) {
			senders = append(senders, sup.sender)
		}
	}
	w := withdrawalWords{names: joinLabels(nodes), runs: "runs", it: "it", from: joinLabels(senders)}
	if len(nodes) > 1 {
		w.s, w.runs, w.it = "s", "run", "they"
	}
	return w
}

func (w withdrawalWords) stands() string {
	return fmt.Sprintf("%s %s again on newer input from %s; the decision being applied stands", w.names, w.runs, w.from)
}

func (w withdrawalWords) partial() string {
	return fmt.Sprintf("Escalation%s from %s withdrawn: %s %s again on newer input from %s", w.s, w.names, w.it, w.runs, w.from)
}

func (w withdrawalWords) full() string {
	return fmt.Sprintf("Withdrawn: %s, whose escalation%s this pass answered, %s again on newer input from %s; "+
		"no escalation is left to answer", w.names, w.s, w.runs, w.from)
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
