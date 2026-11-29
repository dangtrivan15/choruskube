package workflow

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
	"go.temporal.io/sdk/client"
	"go.temporal.io/sdk/testsuite"
	"go.temporal.io/sdk/worker"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/activity"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

const replayFixturePath = "testdata/held-claim-gave-up-then-signal.json"

// TestReplay_HeldClaimGaveUpThenSignal replays a history recorded from pre-change main against
// the current workflow code: a held-approval claim exhausts its retries at gate open, the gate
// logs the warning and waits (DefaultVersion of heldClaimFailsNodeChange), and a
// human-decision-{execID} signal with no approval id decides it. This is the repo's first replay
// test over a recorded history -- proving the fixture still replays is what guarantees a run that
// opened this gate before the change stays replayable after it.
func TestReplay_HeldClaimGaveUpThenSignal(t *testing.T) {
	replayer := worker.NewWorkflowReplayer()
	replayer.RegisterWorkflow(DAGExecutorWorkflow)

	err := replayer.ReplayWorkflowHistoryFromJSONFile(nil, replayFixturePath)
	require.NoError(t, err)
}

// TestRecordHeldClaimGaveUpThenSignalFixture regenerates testdata/held-claim-gave-up-then-signal.json
// by running DAGExecutorWorkflow for real, through a one-human-gate graph, against a Temporal dev
// server -- with every activity the run touches stubbed behind a fake API server and an in-memory
// object store, so no live api-server or object storage is needed. Skipped unless
// RECORD_REPLAY_FIXTURE=1: it needs a `temporal` CLI (TEMPORAL_CLI_PATH, or one on PATH) and takes
// real wall-clock time waiting out ClaimHeldApproval's retries.
//
// Regenerate only from a checkout of this Task's base commit (before heldClaimFailsNodeChange and
// its sibling fixes existed) -- the fixture's value is that it was produced by the OLD code; a
// fixture regenerated from the new code would replay trivially and prove nothing.
func TestRecordHeldClaimGaveUpThenSignalFixture(t *testing.T) {
	if os.Getenv("RECORD_REPLAY_FIXTURE") == "" {
		t.Skip("set RECORD_REPLAY_FIXTURE=1 to regenerate " + replayFixturePath)
	}

	temporalCLI := os.Getenv("TEMPORAL_CLI_PATH")
	if temporalCLI == "" {
		temporalCLI = "temporal"
	}

	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()

	server, err := testsuite.StartDevServer(ctx, testsuite.DevServerOptions{
		ExistingPath: temporalCLI,
		ClientOptions: &client.Options{
			Namespace: "default",
		},
	})
	require.NoError(t, err)
	defer server.Stop()

	runID := uuid.New()
	templateNodeID := uuid.New()

	gateExecIDCh := make(chan uuid.UUID, 1)
	fakeAPI := newFakeOrchestratorAPI(t, runID, templateNodeID, gateExecIDCh)
	apiServer := httptest.NewServer(fakeAPI)
	defer apiServer.Close()

	acts := activity.NewActivities(apiclient.NewClient(apiServer.URL), nil, newFakeFixtureObjectStore())

	devClient := server.Client()
	w := worker.New(devClient, TaskQueue, worker.Options{})
	w.RegisterWorkflow(DAGExecutorWorkflow)
	w.RegisterActivity(acts)
	require.NoError(t, w.Start())
	defer w.Stop()

	workflowID := "choruskube-run-" + runID.String()
	we, err := devClient.ExecuteWorkflow(ctx, client.StartWorkflowOptions{
		ID:        workflowID,
		TaskQueue: TaskQueue,
	}, DAGExecutorWorkflow, DAGExecutorParams{
		RunID:           runID,
		GraphVersion:    1,
		WorkerTaskQueue: TaskQueue,
	})
	require.NoError(t, err)

	// The signal is safe to send as soon as the gate's execution id exists: Temporal buffers a
	// signal sent before its channel is read and delivers it in history order, so this does not
	// need to wait for ClaimHeldApproval's retries to exhaust first.
	gateExecID := <-gateExecIDCh
	require.NoError(t, devClient.SignalWorkflow(ctx, workflowID, we.GetRunID(), SignalHumanDecisionPrefix+gateExecID.String(),
		HumanDecisionSignal{
			NodeExecutionID: gateExecID.String(),
			Decision:        "approved",
			Feedback:        "looks good",
		}))

	require.NoError(t, we.Get(ctx, nil))

	showCmd := exec.CommandContext(ctx, temporalCLI, "workflow", "show",
		"--address", server.FrontendHostPort(),
		"--namespace", "default",
		"--workflow-id", workflowID,
		"--output", "json")
	out, err := showCmd.Output()
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(replayFixturePath, out, 0o644))
}

// fakeOrchestratorAPI stands in for the api-server's /internal/runs/** surface, just enough for
// one human-gate run: it answers GetGraphRuntime with a single-entrypoint, no-edges human gate,
// fails every ClaimHeldApproval call, and otherwise accepts every write. Recording needs no more
// fidelity than this -- the fixture only has to be a real history the production code produced,
// not a faithful stand-in for the API server's business logic.
type fakeOrchestratorAPI struct {
	t              *testing.T
	runID          uuid.UUID
	templateNodeID uuid.UUID
	execIDOnce     sync.Once
	gateExecIDCh   chan<- uuid.UUID

	mu        sync.Mutex
	decisions map[string]string
}

func newFakeOrchestratorAPI(t *testing.T, runID, templateNodeID uuid.UUID, gateExecIDCh chan<- uuid.UUID) *fakeOrchestratorAPI {
	return &fakeOrchestratorAPI{
		t:              t,
		runID:          runID,
		templateNodeID: templateNodeID,
		gateExecIDCh:   gateExecIDCh,
		decisions:      map[string]string{},
	}
}

func (f *fakeOrchestratorAPI) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	path := r.URL.Path
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(path, "/graph-runtime"):
		f.writeGraphRuntime(w)
	case r.Method == http.MethodPost && strings.HasSuffix(path, "/node-executions"):
		f.createNodeExecution(w)
	case r.Method == http.MethodPost && strings.HasSuffix(path, "/gate-finalize/held"):
		http.Error(w, "simulated: claim held approval failed", http.StatusInternalServerError)
	case r.Method == http.MethodPut && strings.HasSuffix(path, "/decision"):
		f.setNodeDecision(w, r, path)
	case r.Method == http.MethodGet && strings.HasSuffix(path, "/decision"):
		f.getNodeDecision(w, path)
	case r.Method == http.MethodGet && strings.HasSuffix(path, "/branch-cleanup-plan"):
		fmt.Fprint(w, `{"repos":[]}`)
	case r.Method == http.MethodPut && strings.Contains(path, "/node-executions/") && strings.HasSuffix(path, "/status"):
		w.WriteHeader(http.StatusOK)
		fmt.Fprint(w, `{}`)
	case r.Method == http.MethodPut && strings.HasSuffix(path, "/status"):
		w.WriteHeader(http.StatusNoContent)
	case r.Method == http.MethodPost && strings.HasSuffix(path, "/logs"):
		w.WriteHeader(http.StatusCreated)
	case r.Method == http.MethodPut && strings.HasSuffix(path, "/traversed-edges"):
		w.WriteHeader(http.StatusNoContent)
	default:
		f.t.Logf("fakeOrchestratorAPI: unhandled %s %s", r.Method, path)
		w.WriteHeader(http.StatusNoContent)
	}
}

func (f *fakeOrchestratorAPI) writeGraphRuntime(w http.ResponseWriter) {
	snap := state.GraphRuntimeSnapshot{
		Nodes: []state.SnapshotNode{{
			TemplateNodeID:  f.templateNodeID,
			Label:           "final_approval",
			ExecutorType:    "human",
			ConfigOverrides: map[string]interface{}{},
			IsEntrypoint:    true,
			TimeoutSeconds:  3600,
		}},
		Edges: []state.SnapshotEdge{},
	}
	data, err := json.Marshal(snap)
	require.NoError(f.t, err)
	w.Write(data)
}

func (f *fakeOrchestratorAPI) createNodeExecution(w http.ResponseWriter) {
	execID := uuid.New()
	f.execIDOnce.Do(func() { f.gateExecIDCh <- execID })
	w.WriteHeader(http.StatusCreated)
	fmt.Fprintf(w, `{"id":%q,"templateNodeId":%q,"status":"pending","iteration":1,"graphVersion":1,"artifactRefs":"{}"}`,
		execID, f.templateNodeID)
}

func (f *fakeOrchestratorAPI) setNodeDecision(w http.ResponseWriter, r *http.Request, path string) {
	var body struct {
		Decision string `json:"decision"`
	}
	require.NoError(f.t, json.NewDecoder(r.Body).Decode(&body))
	f.mu.Lock()
	f.decisions[path] = body.Decision
	f.mu.Unlock()
	w.WriteHeader(http.StatusOK)
	fmt.Fprint(w, `{}`)
}

func (f *fakeOrchestratorAPI) getNodeDecision(w http.ResponseWriter, path string) {
	f.mu.Lock()
	decision, ok := f.decisions[path]
	f.mu.Unlock()
	if !ok {
		fmt.Fprint(w, `{"decision":null}`)
		return
	}
	fmt.Fprintf(w, `{"decision":%q}`, decision)
}

// fakeFixtureObjectStore is an in-memory stand-in for object storage, for InitRunLog/AppendRunLog
// during fixture recording -- its content never reaches the replay fixture, only the activity
// calls that write it do.
type fakeFixtureObjectStore struct {
	mu      sync.Mutex
	objects map[string][]byte
}

func newFakeFixtureObjectStore() *fakeFixtureObjectStore {
	return &fakeFixtureObjectStore{objects: make(map[string][]byte)}
}

func (f *fakeFixtureObjectStore) PutObject(_ context.Context, key string, data []byte) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.objects[key] = data
	return nil
}

func (f *fakeFixtureObjectStore) GetObject(_ context.Context, key string) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.objects[key], nil
}
