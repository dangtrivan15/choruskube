package callback

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

var (
	errFinished    = fmt.Errorf("%w: execution is completed", workload.ErrNotLive)
	errUnreachable = errors.New("dial tcp: connection refused")
)

// Once the api-server has refused a cached hash, a later outage must not bring it back.
func TestCachedHash_refusedByTheAPIServerIsNotAcceptedDuringALaterOutage(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache, now := clockedCache(time.Now())
	cache.Put(execID, executor.HashSecret("s"))
	*now = now.Add(2 * time.Minute)

	require.False(t, verifySecret(context.Background(), cache, &stubLookup{err: errFinished}, runID, execID, "s"))

	assert.False(t, verifySecret(context.Background(), cache, &stubLookup{err: errUnreachable}, runID, execID, "s"))
}

// Anyone can present a wrong secret and a run id the api-server refuses. That must not drop a live
// node's hash, which would then fail the node during the next outage.
func TestCachedHash_aWrongSecretCannotDropALiveNodesHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache, now := clockedCache(time.Now())
	cache.Put(execID, executor.HashSecret("s"))
	*now = now.Add(2 * time.Minute)
	wrongRun := &stubLookup{err: fmt.Errorf("%w: api error 404", workload.ErrNotLive)}

	require.False(t, verifySecret(context.Background(), cache, wrongRun, uuid.New(), execID, "guess"))

	assert.True(t, verifySecret(context.Background(), cache, &stubLookup{err: errUnreachable}, runID, execID, "s"))
}

// A launch or handover that stores a hash while a lookup is in flight wins over the hash the lookup
// recovers.
func TestFill_aFreshPutBeatsTheResolvedHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	resolver := &blockingResolver{hash: executor.HashSecret("old"), entered: make(chan struct{}), release: make(chan struct{})}

	done := make(chan bool)
	go func() { done <- verifySecret(context.Background(), cache, resolver, runID, execID, "old") }()
	<-resolver.entered
	cache.Put(execID, executor.HashSecret("new"))
	close(resolver.release)

	assert.False(t, <-done)
	h, _ := cache.Get(execID)
	assert.Equal(t, executor.HashSecret("new"), h)
	assert.True(t, verifySecret(context.Background(), cache, resolver, runID, execID, "new"))
}

// A park or an empty result that failed to reach Temporal is retried by the pod with the same secret,
// so the secret must still work.
func TestHandler_ParkOrEmptyResultThatFailedToReachTemporalKeepsTheSecret(t *testing.T) {
	temporalDown := errors.New("temporal down")
	for name, body := range map[string]map[string]any{
		"rate limited": {"status": "rate_limited", "resume_at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)},
		"empty result": {"status": "completed", "result": ""},
	} {
		t.Run(name, func(t *testing.T) {
			execID, runID := uuid.New(), uuid.New()
			cache := NewHashCache()
			cache.Put(execID, executor.HashSecret("s"))
			completer := &mockCompleter{
				completeFn: func(context.Context, CompletionRequest) error { return temporalDown },
				failFn:     func(context.Context, uuid.UUID, uuid.UUID, error) error { return temporalDown },
			}
			body["node_execution_id"], body["run_id"] = execID.String(), runID.String()
			serve(NewHandler(cache, nil, completer, nil), callbackReq(t, execID, "s", body))

			assert.Equal(t, http.StatusOK, serve(NewHeartbeatHandler(cache, nil, &mockHeartbeater{}), heartbeatReq(execID, runID, "s")))
		})
	}
}
