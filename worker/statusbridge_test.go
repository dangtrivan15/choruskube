package worker

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/activity"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// A callback can land on a Worker process that never launched its node: another replica, or this
// one after a restart. It must still record the finish on the node's warm pod, or nothing can claim
// the pod for the run's next node.
func TestStatusBridge_FinishesTheSessionOfANodeLaunchedElsewhere(t *testing.T) {
	runID, execID, sessionID := uuid.New(), uuid.New(), uuid.New()
	var mu sync.Mutex
	var finished []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		switch r.Method + " " + r.URL.Path {
		case "GET /worker/runs/" + runID.String() + "/node-executions/" + execID.String() + "/agent-session":
			_, _ = io.WriteString(w, `{"id":"`+sessionID.String()+`"}`)
		case "POST /worker/runs/" + runID.String() + "/agent-sessions/" + sessionID.String() + "/finished":
			body, _ := io.ReadAll(r.Body)
			finished = append(finished, string(body))
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(srv.Close)
	api := workload.NewClient(srv.URL, func() string { return "cred" }, nil)
	bridge := &statusBridge{
		pending:         activity.NewPendingCache(),
		workloadClients: &fleetSupervisor{wkClients: map[string]*workload.Client{}},
		api:             api,
	}

	bridge.FinishedSession(context.Background(), runID, execID, true)

	mu.Lock()
	defer mu.Unlock()
	require.Len(t, finished, 1)
	assert.JSONEq(t, `{"nodeExecutionId":"`+execID.String()+`","ok":true}`, finished[0])
}
