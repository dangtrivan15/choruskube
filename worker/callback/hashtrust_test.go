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

// stubLookup answers every lookup with hash, or with err when it is set.
type stubLookup struct {
	hash  string
	err   error
	calls int
}

func (s *stubLookup) ResolveJobSecretHash(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	s.calls++
	return s.hash, s.err
}

func clockedCache(start time.Time) (*HashCache, *time.Time) {
	now := start
	cache := NewHashCache()
	cache.now = func() time.Time { return now }
	return cache, &now
}

// A replica that cached a node's hash, but never saw the node finish, must stop accepting its secret
// once the api-server no longer counts the node as live.
func TestCachedHash_isCheckedAgainAfterAMinute(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache, now := clockedCache(time.Now())
	cache.Put(execID, executor.HashSecret("s"))
	finished := &stubLookup{err: fmt.Errorf("%w: execution is completed", workload.ErrNotLive)}

	*now = now.Add(30 * time.Second)
	assert.True(t, verifySecret(context.Background(), cache, finished, runID, execID, "s"), "within a minute the cache answers")
	assert.Zero(t, finished.calls)

	*now = now.Add(31 * time.Second)
	assert.False(t, verifySecret(context.Background(), cache, finished, runID, execID, "s"))
	assert.Equal(t, 1, finished.calls)
}

// An api-server outage must not fail a live node: its last verified hash keeps working until the
// api-server can answer again.
func TestCachedHash_outageKeepsTheLastVerifiedHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache, now := clockedCache(time.Now())
	cache.Put(execID, executor.HashSecret("s"))
	unreachable := &stubLookup{err: errors.New("dial tcp: connection refused")}

	*now = now.Add(2 * time.Minute)

	assert.True(t, verifySecret(context.Background(), cache, unreachable, runID, execID, "s"))
	assert.False(t, verifySecret(context.Background(), cache, unreachable, runID, execID, "wrong"))
}

func TestCachedHash_aConfirmedHashIsTrustedForAnotherMinute(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache, now := clockedCache(time.Now())
	cache.Put(execID, executor.HashSecret("s"))
	live := &stubLookup{hash: executor.HashSecret("s")}

	*now = now.Add(2 * time.Minute)
	require.True(t, verifySecret(context.Background(), cache, live, runID, execID, "s"))
	*now = now.Add(30 * time.Second)
	require.True(t, verifySecret(context.Background(), cache, live, runID, execID, "s"))

	assert.Equal(t, 1, live.calls)
}

// A retried activity relaunches the same execution with a new secret, possibly on another replica,
// while this one still remembers the first attempt finishing. Only the finished secret is refused.
func TestFinishedNode_aRelaunchElsewhereIsServedHere(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret("first"))
	cache.Finish(execID)
	relaunched := &stubLookup{hash: executor.HashSecret("second")}

	assert.True(t, verifySecret(context.Background(), cache, relaunched, runID, execID, "second"))
	assert.False(t, verifySecret(context.Background(), cache, relaunched, runID, execID, "first"))
}

// A callback refused as already finalized proves its secret belongs to a finished node.
func TestHandler_FinalizedCallbackRefusesItsSecretFromThenOn(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret("s"))
	resolver := &stubLookup{hash: executor.HashSecret("s")}

	w := serve(NewHandler(cache, resolver, &mockCompleter{}, &mockStatusClient{getStatus: "completed"}),
		callbackReq(t, execID, "s", map[string]any{
			"node_execution_id": execID.String(), "run_id": runID.String(), "status": "completed", "result": "late",
		}))
	require.Equal(t, http.StatusConflict, w)

	assert.Equal(t, http.StatusUnauthorized, serve(NewHeartbeatHandler(cache, resolver, &mockHeartbeater{}), heartbeatReq(execID, runID, "s")))
}
