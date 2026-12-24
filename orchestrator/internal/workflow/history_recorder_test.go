package workflow

import (
	"bytes"
	"context"
	"os"
	"reflect"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	historypb "go.temporal.io/api/history/v1"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/worker"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
)

// The run, gate and execution the replay fixtures were recorded with.
var (
	recordedRunID    = uuid.MustParse("6f1c2a52-6a77-4c1e-9a43-0c3b8f6f2d10")
	recordedGateNode = uuid.MustParse("1d7f4b0e-3c2a-4e7b-8f6a-2b9c5d1e0a41")
	recordedGateExec = uuid.MustParse("b2e8c4d6-9f1a-4a3b-8c7d-5e6f0a1b2c93")
)

// TestRecordWorkflowHistory records a real history of this tree's workflow, one human gate approved
// by its signal, against a Temporal dev server it downloads; it runs only when
// CHORUSKUBE_RECORD_HISTORY names the file to write. Every activity answers a zero value but the few
// the gate's path reads.
func TestRecordWorkflowHistory(t *testing.T) {
	out := os.Getenv("CHORUSKUBE_RECORD_HISTORY")
	if out == "" {
		t.Skip("set CHORUSKUBE_RECORD_HISTORY to record a replay fixture")
	}
	ctx := context.Background()
	srv, err := testsuite.StartDevServer(ctx, testsuite.DevServerOptions{LogLevel: "error"})
	require.NoError(t, err)
	defer func() { _ = srv.Stop() }()
	c, err := client.Dial(client.Options{HostPort: srv.FrontendHostPort(), Identity: "recorder"})
	require.NoError(t, err)
	defer c.Close()

	const queue = "record-history"
	w := worker.New(c, queue, worker.Options{})
	w.RegisterWorkflow(DAGExecutorWorkflow)
	gateAwaiting := make(chan struct{}, 1)
	registerStubActivities(w, map[string]func(args []reflect.Value) any{
		"GetGraphRuntime": func([]reflect.Value) any {
			return `{"nodes":[{"templateNodeId":"` + recordedGateNode.String() +
				`","label":"Approve","executorType":"human","timeoutSeconds":3600,"isEntrypoint":true}],"edges":[]}`
		},
		"CreateNodeExecution": func([]reflect.Value) any { return recordedGateExec },
		"GetNodeDecision":     func([]reflect.Value) any { return "approved" },
		"CheckNodePlacement":  func([]reflect.Value) any { return activity.CheckNodePlacementResult{Allowed: true} },
		"UpdateWorkflowRunStatus": func(args []reflect.Value) any {
			if args[1].Interface().(activity.UpdateRunStatusParams).Status == "awaiting_human" {
				select {
				case gateAwaiting <- struct{}{}:
				default:
				}
			}
			return nil
		},
	})
	require.NoError(t, w.Start())
	defer w.Stop()

	run, err := c.ExecuteWorkflow(ctx, client.StartWorkflowOptions{
		ID: dagTestWorkflowIDPrefix + recordedRunID.String(), TaskQueue: queue,
	}, DAGExecutorWorkflow, DAGExecutorParams{RunID: recordedRunID, GraphVersion: 1, WorkerTaskQueue: queue})
	require.NoError(t, err)
	select {
	case <-gateAwaiting:
	case <-time.After(30 * time.Second):
		t.Fatal("the gate never opened")
	}
	require.NoError(t, c.SignalWorkflow(ctx, run.GetID(), run.GetRunID(),
		SignalHumanDecisionPrefix+recordedGateExec.String(),
		HumanDecisionSignal{NodeExecutionID: recordedGateExec.String(), Decision: "approved", Feedback: "Looks good"}))
	waitCtx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	require.NoError(t, run.Get(waitCtx, nil))

	h := &historypb.History{}
	for iter := c.GetWorkflowHistory(ctx, run.GetID(), run.GetRunID(), false, 0); iter.HasNext(); {
		e, err := iter.Next()
		require.NoError(t, err)
		h.Events = append(h.Events, e)
	}
	b, err := protojson.MarshalOptions{Indent: "  "}.Marshal(h)
	require.NoError(t, err)
	// The sticky task queue's name carries this machine's hostname; the fixture is committed.
	if host, err := os.Hostname(); err == nil && host != "" {
		b = bytes.ReplaceAll(b, []byte(host), []byte("recorder"))
	}
	require.NoError(t, os.WriteFile(out, append(b, '\n'), 0o644))
}

// registerStubActivities registers, under its own name, a stand-in for every activity the workflow
// can call: it answers a zero value, or what overrides returns for its name given its arguments.
func registerStubActivities(w worker.Worker, overrides map[string]func(args []reflect.Value) any) {
	ctxType := reflect.TypeOf((*context.Context)(nil)).Elem()
	errType := reflect.TypeOf((*error)(nil)).Elem()
	at := reflect.TypeOf((*activity.Activities)(nil))
	for i := 0; i < at.NumMethod(); i++ {
		m := at.Method(i)
		mt := m.Type
		if mt.NumIn() < 2 || mt.In(1) != ctxType || mt.NumOut() == 0 || mt.Out(mt.NumOut()-1) != errType {
			continue
		}
		in := make([]reflect.Type, 0, mt.NumIn()-1)
		for j := 1; j < mt.NumIn(); j++ {
			in = append(in, mt.In(j))
		}
		outs := make([]reflect.Type, 0, mt.NumOut())
		for j := 0; j < mt.NumOut(); j++ {
			outs = append(outs, mt.Out(j))
		}
		override := overrides[m.Name]
		fn := reflect.MakeFunc(reflect.FuncOf(in, outs, false), func(args []reflect.Value) []reflect.Value {
			res := make([]reflect.Value, len(outs))
			for j, o := range outs {
				res[j] = reflect.Zero(o)
			}
			if override != nil {
				if v := override(args); v != nil && len(outs) == 2 {
					res[0] = reflect.ValueOf(v).Convert(outs[0])
				}
			}
			return res
		})
		w.RegisterActivityWithOptions(fn.Interface(), temporalactivity.RegisterOptions{Name: m.Name})
	}
}
