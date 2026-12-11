package callback

import (
	"context"
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

// DeleteAgentJob can run on a replica that never cached the node's hash. The node's secret must
// still stop working there, although a resolver can recover its hash for a while.
func TestFinish_revokesAnExecutionWithNoCachedHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	resolver := &stubLookup{hash: executor.HashSecret("s")}

	cache.Finish(execID)

	assert.False(t, verifySecret(context.Background(), cache, resolver, runID, execID, "s"))
	assert.Zero(t, resolver.calls, "a revoked execution is refused before any lookup")
}

func TestFinish_aLookupInFlightCannotCacheAnUncachedExecutionsHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	resolver := &blockingResolver{hash: executor.HashSecret("s"), entered: make(chan struct{}), release: make(chan struct{})}
	heartbeat := NewHeartbeatHandler(cache, resolver, &mockHeartbeater{})

	early := make(chan int)
	go func() { early <- serve(heartbeat, heartbeatReq(execID, runID, "s")) }()
	<-resolver.entered
	cache.Finish(execID)
	close(resolver.release)

	assert.Equal(t, http.StatusUnauthorized, <-early)
	_, cached := cache.Get(execID)
	assert.False(t, cached)
	assert.Equal(t, http.StatusUnauthorized, serve(heartbeat, heartbeatReq(execID, runID, "s")))
}

func TestFinish_onlyALaunchOrHandoverClearsTheRevocation(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	cache := NewHashCache()
	cache.Finish(execID)

	cache.Put(execID, executor.HashSecret("relaunched"))

	require.True(t, verifySecret(context.Background(), cache, nil, runID, execID, "relaunched"))
}
