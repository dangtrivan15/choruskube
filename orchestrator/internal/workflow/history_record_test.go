//go:build recordhistory

// Run this only with dag_executor.go at the revision a fixture must predate (git log
// testdata/histories/<fixture>.json finds it): recorded on later code, the fixture proves nothing
// about older histories, yet TestReplayRecordedHistories still passes on it.

package workflow

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"
	enumspb "go.temporal.io/api/enums/v1"
	historypb "go.temporal.io/api/history/v1"
	tactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/worker"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// recordTaskQueue is both the workflow queue and the WorkerTaskQueue: this scenario never
// reaches a step that must run on the run's own Worker, so one queue serves both.
const recordTaskQueue = "record-history-queue"

// TestRecordHistories drives one real Temporal dev server through the late-approval-on-a-
// timed-out-gate scenario: the gate opens via the async path and times out, then a late
// human-decision signal carrying a non-empty approval id arrives while the run awaits retry.
// It writes the resulting history to testdata/histories/late-approval-on-timed-out-gate.json,
// for TestReplayRecordedHistories to replay against the current code forever after.
func TestRecordHistories(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	srv, err := testsuite.StartDevServer(ctx, testsuite.DevServerOptions{})
	if err != nil {
		t.Fatalf("start dev server: %v", err)
	}
	defer func() { _ = srv.Stop() }()

	c := srv.Client()

	runID := uuid.New()
	node := uuid.New()
	exec1 := uuid.New()
	exec2 := uuid.New()
	workflowID := dagTestWorkflowIDPrefix + runID.String()

	snapshot := fmt.Sprintf(`{
		"nodes": [
			{"templateNodeId": "%s", "label": "final_approval", "executorType": "human", "timeoutSeconds": 1, "isEntrypoint": true}
		],
		"edges": []
	}`, node.String())

	// Signaled once the run status write reads "awaiting_retry" -- the cue that the gate has
	// timed out and failed its node, and the late-approval signal is now due.
	awaitingRetry := make(chan struct{}, 1)

	w := worker.New(c, recordTaskQueue, worker.Options{})
	w.RegisterWorkflow(DAGExecutorWorkflow)

	register := func(name string, fn interface{}) {
		w.RegisterActivityWithOptions(fn, tactivity.RegisterOptions{Name: name})
	}

	// Every activity this scenario's path calls, stubbed by name instead of running the real
	// *activity.Activities methods -- those hit a live API server this test never stands up.
	register("GetGraphRuntime", func(context.Context, uuid.UUID) (string, error) { return snapshot, nil })
	register("InitRunLog", func(context.Context, activity.InitRunLogParams) error { return nil })
	register("CreateNodeExecution", func(_ context.Context, p activity.CreateNodeExecParams) (uuid.UUID, error) {
		if p.Iteration == 2 {
			return exec2, nil
		}
		return exec1, nil
	})
	register("UpdateNodeExecutionStatus", func(context.Context, activity.UpdateNodeExecStatusParams) error { return nil })
	register("UpdateWorkflowRunStatus", func(_ context.Context, p activity.UpdateRunStatusParams) error {
		if p.Status == "awaiting_retry" {
			select {
			case awaitingRetry <- struct{}{}:
			default:
			}
		}
		return nil
	})
	register("WriteExecutionLog", func(context.Context, activity.WriteExecutionLogParams) error { return nil })
	register("ClaimHeldApproval", func(context.Context, activity.GateRef) (string, error) { return "", nil })
	register("AppendRunLog", func(context.Context, activity.AppendRunLogParams) error { return nil })
	register("SetNodeDecision", func(context.Context, activity.SetNodeDecisionParams) error { return nil })
	register("GetNodeDecision", func(context.Context, activity.GetNodeDecisionParams) (string, error) {
		return "approved", nil
	})
	register("SetTraversedEdges", func(context.Context, activity.SetTraversedEdgesParams) error { return nil })
	register("PlanBranchCleanup", func(context.Context, activity.BranchCleanupPlanParams) (activity.BranchCleanupPlan, error) {
		return activity.BranchCleanupPlan{}, nil
	})

	if err := w.Start(); err != nil {
		t.Fatalf("start worker: %v", err)
	}
	defer w.Stop()

	run, err := c.ExecuteWorkflow(ctx, client.StartWorkflowOptions{
		ID:        workflowID,
		TaskQueue: recordTaskQueue,
	}, DAGExecutorWorkflow, DAGExecutorParams{
		RunID: runID, GraphVersion: 1, WorkerTaskQueue: recordTaskQueue,
	})
	if err != nil {
		t.Fatalf("start workflow: %v", err)
	}

	select {
	case <-awaitingRetry:
	case <-ctx.Done():
		t.Fatalf("workflow never reached awaiting_retry: %v", ctx.Err())
	}

	if err := c.SignalWorkflow(ctx, workflowID, "", SignalHumanDecisionPrefix+exec1.String(), HumanDecisionSignal{
		NodeExecutionID: exec1.String(), Decision: "approved", Feedback: "late approval", ApprovalID: "a1",
	}); err != nil {
		t.Fatalf("signal workflow: %v", err)
	}

	if err := run.Get(ctx, nil); err != nil {
		t.Fatalf("workflow did not complete: %v", err)
	}

	iter := c.GetWorkflowHistory(ctx, workflowID, run.GetRunID(), false, enumspb.HISTORY_EVENT_FILTER_TYPE_ALL_EVENT)
	var events []*historypb.HistoryEvent
	for iter.HasNext() {
		event, err := iter.Next()
		if err != nil {
			t.Fatalf("read history: %v", err)
		}
		events = append(events, event)
	}

	data, err := protojson.MarshalOptions{Indent: "  "}.Marshal(&historypb.History{Events: events})
	if err != nil {
		t.Fatalf("marshal history: %v", err)
	}
	// The fixture lands in a public repo: the SDK writes this host's name into every identity and
	// sticky queue name, and replay reads neither.
	if host, err := os.Hostname(); err == nil && host != "" {
		data = bytes.ReplaceAll(data, []byte(host), []byte("history-recorder"))
	}

	outPath := filepath.Join("testdata", "histories", "late-approval-on-timed-out-gate.json")
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	if err := os.WriteFile(outPath, data, 0o644); err != nil {
		t.Fatalf("write history: %v", err)
	}
	t.Logf("wrote %s (%d events)", outPath, len(events))
}
