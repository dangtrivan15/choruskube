package callback

import (
	"bytes"
	"context"
	"errors"
	"log"
	"log/slog"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

const verifierTestSecret = "job-secret-3f9c1e7a"

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *lockedBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// captureSlog routes slog's default logger into a buffer for the rest of the test. slog.SetDefault
// also redirects the log package, so its writer and flags are restored too.
func captureSlog(t *testing.T) *lockedBuffer {
	t.Helper()
	buf := &lockedBuffer{}
	prev, prevOut, prevFlags := slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(buf, nil)))
	t.Cleanup(func() {
		slog.SetDefault(prev)
		log.SetOutput(prevOut)
		log.SetFlags(prevFlags)
	})
	return buf
}

func TestSecretVerifier_cachedHash(t *testing.T) {
	exec := uuid.New()
	cache := NewHashCache()
	cache.Put(exec, executor.HashSecret(verifierTestSecret))
	v := NewSecretVerifier(cache, nil)

	ok, err := v.VerifySecret(context.Background(), uuid.New(), exec, verifierTestSecret)
	require.NoError(t, err)
	assert.True(t, ok)

	ok, err = v.VerifySecret(context.Background(), uuid.New(), exec, "not-the-secret")
	require.NoError(t, err)
	assert.False(t, ok, "a wrong secret is an answer, not a failure to check")

	ok, err = v.VerifySecret(context.Background(), uuid.New(), uuid.New(), verifierTestSecret)
	require.NoError(t, err)
	assert.False(t, ok, "with no resolver, an execution the cache does not hold is unknown")
}

// A Worker that lost the hash recovers it for the run and execution named; a recovered hash that
// does not match is still a wrong secret.
func TestSecretVerifier_resolvesAMissingHash(t *testing.T) {
	run, exec := uuid.New(), uuid.New()
	var gotRun, gotExec uuid.UUID
	cache := NewHashCache()
	v := NewSecretVerifier(cache, &mockExecutor{resolveJobSecretHashFn: func(_ context.Context, r, e uuid.UUID) (string, error) {
		gotRun, gotExec = r, e
		return executor.HashSecret(verifierTestSecret), nil
	}})

	ok, err := v.VerifySecret(context.Background(), run, exec, verifierTestSecret)
	require.NoError(t, err)
	assert.True(t, ok)
	assert.Equal(t, []uuid.UUID{run, exec}, []uuid.UUID{gotRun, gotExec})
	_, cached := cache.Get(exec)
	assert.True(t, cached)

	mismatch := NewSecretVerifier(NewHashCache(), &mockExecutor{resolveJobSecretHashFn: func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return executor.HashSecret("another-execution-secret"), nil
	}})
	ok, err = mismatch.VerifySecret(context.Background(), run, exec, verifierTestSecret)
	require.NoError(t, err)
	assert.False(t, ok)
}

// A hash that could not be recovered is an error, which the model proxy answers with a retryable
// 503; the log line it leaves names the execution and never the secret.
func TestSecretVerifier_resolverError_isAnError_loggedWithoutTheSecret(t *testing.T) {
	logs := captureSlog(t)
	exec := uuid.New()
	v := NewSecretVerifier(NewHashCache(), &mockExecutor{resolveJobSecretHashFn: func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return "", errors.New("list secrets: the server is currently unable to handle the request")
	}})

	ok, err := v.VerifySecret(context.Background(), uuid.New(), exec, verifierTestSecret)

	require.Error(t, err)
	assert.False(t, ok)
	out := logs.String()
	assert.Contains(t, out, "failed to resolve job secret hash")
	assert.Contains(t, out, exec.String())
	assert.NotContains(t, out, verifierTestSecret)
	assert.NotContains(t, err.Error(), verifierTestSecret)
}
