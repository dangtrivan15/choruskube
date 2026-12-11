package callback

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

// countingResolver can always recover the execution's hash, as the api-server can while it has not
// yet recorded the node's finish.
type countingResolver struct {
	hash  string
	calls atomic.Int32
}

func (r *countingResolver) ResolveJobSecretHash(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	r.calls.Add(1)
	return r.hash, nil
}

func heartbeatReq(execID, runID uuid.UUID, secret string) *http.Request {
	b, _ := json.Marshal(map[string]any{"node_execution_id": execID.String(), "run_id": runID.String()})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/heartbeat", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+secret)
	return req
}

func serve(h http.Handler, req *http.Request) int {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	return w.Code
}

// A warm pod serves the run's later nodes, any of which may hold an earlier node's secret: once the
// node finished here, its secret must not authenticate again through a resolver.
func TestFinishedNode_secretIsRefusedEvenWhenTheResolverRecoversIt(t *testing.T) {
	for name, body := range map[string]map[string]any{
		"completed":    {"status": "completed", "result": "done"},
		"failed":       {"status": "failed", "result": "boom"},
		"empty result": {"status": "completed", "result": ""},
		"rate limited": {"status": "rate_limited", "resume_at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)},
	} {
		t.Run(name, func(t *testing.T) {
			execID, runID := uuid.New(), uuid.New()
			cache := NewHashCache()
			cache.Put(execID, executor.HashSecret("s"))
			resolver := &countingResolver{hash: executor.HashSecret("s")}
			body["node_execution_id"], body["run_id"] = execID.String(), runID.String()
			require.Equal(t, http.StatusOK, serve(NewHandler(cache, resolver, &mockCompleter{}, nil), callbackReq(t, execID, "s", body)))

			assert.Equal(t, http.StatusUnauthorized, serve(NewHeartbeatHandler(cache, resolver, &mockHeartbeater{}), heartbeatReq(execID, runID, "s")))
			assert.False(t, verifySecret(context.Background(), cache, resolver, runID, execID, "s"))
			assert.Zero(t, resolver.calls.Load(), "a finished execution is refused before any lookup")
		})
	}
}

// blockingResolver holds its first call until released, so a test can finish the execution while
// that lookup is in flight.
type blockingResolver struct {
	hash    string
	entered chan struct{}
	release chan struct{}
	calls   atomic.Int32
}

func (r *blockingResolver) ResolveJobSecretHash(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	if r.calls.Add(1) == 1 {
		close(r.entered)
		<-r.release
	}
	return r.hash, nil
}

func TestFinishedNode_aLookupThatStartedBeforeTheFinishCannotCacheTheHashAfterIt(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	resolver := &blockingResolver{hash: executor.HashSecret("s"), entered: make(chan struct{}), release: make(chan struct{})}
	heartbeat := NewHeartbeatHandler(cache, resolver, &mockHeartbeater{})

	early := make(chan int)
	go func() { early <- serve(heartbeat, heartbeatReq(execID, runID, "s")) }()
	<-resolver.entered

	// The node's own callback resolves the hash too, then finishes the node.
	require.Equal(t, http.StatusOK, serve(NewHandler(cache, resolver, &mockCompleter{}, nil),
		callbackReq(t, execID, "s", map[string]any{
			"node_execution_id": execID.String(), "run_id": runID.String(), "status": "completed", "result": "done",
		})))
	close(resolver.release)

	assert.Equal(t, http.StatusUnauthorized, <-early, "the lookup came back after the node finished")
	_, cached := cache.Get(execID)
	assert.False(t, cached)
	assert.Equal(t, http.StatusUnauthorized, serve(heartbeat, heartbeatReq(execID, runID, "s")))
}

// Only a launch or handover of the execution on this process lifts its revocation, and the secret it
// carries is the one that works.
func TestFinishedNode_aLaunchOfTheSameExecutionIsServedAgain(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret("first"))
	cache.Finish(execID)

	cache.Put(execID, executor.HashSecret("second"))

	assert.True(t, verifySecret(context.Background(), cache, nil, runID, execID, "second"))
	assert.False(t, verifySecret(context.Background(), cache, nil, runID, execID, "first"))
}

func TestHashCache_forgetsRevokedExecutionsAndUnverifiedHashesAfterADay(t *testing.T) {
	cache, now := clockedCache(time.Now())
	done, idle, recent := uuid.New(), uuid.New(), uuid.New()
	cache.Put(done, "done-hash")
	cache.Finish(done)
	cache.Put(idle, "idle-hash")

	*now = now.Add(finishedTTL)
	cache.Put(recent, "recent-hash")

	assert.NotContains(t, cache.revoked, done, "the revoked set stays bounded")
	assert.NotContains(t, cache.store, idle, "so does the store")
	assert.Contains(t, cache.store, recent)
}
