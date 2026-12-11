package callback

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

func captureLog(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	orig := log.Writer()
	log.SetOutput(&buf)
	t.Cleanup(func() { log.SetOutput(orig) })
	return &buf
}

func failingExecutor(err error) *mockExecutor {
	return &mockExecutor{resolveJobSecretHashFn: func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return "", err
	}}
}

// An executor that fails for a reason other than holding no secret is an outage someone must see,
// even when the api-server's answer hides it.
func TestAPIFallback_anExecutorFailureIsLoggedWhenTheAPIAnswers(t *testing.T) {
	logs := captureLog(t)
	broken := errors.New(`secrets "job-secret-1" is forbidden`)

	hash, err := WithAPIFallback(failingExecutor(broken), &apiHash{hash: "h"}).ResolveJobSecretHash(context.Background(), uuid.New(), uuid.New())

	require.NoError(t, err)
	assert.Equal(t, "h", hash)
	assert.Contains(t, logs.String(), "is forbidden")
}

func TestAPIFallback_whenBothFailTheExecutorsFailureIsKept(t *testing.T) {
	broken := errors.New(`secrets "job-secret-1" is forbidden`)
	unreachable := errors.New("api unreachable")

	_, err := WithAPIFallback(failingExecutor(broken), &apiHash{err: unreachable}).ResolveJobSecretHash(context.Background(), uuid.New(), uuid.New())

	assert.ErrorIs(t, err, broken)
	assert.ErrorIs(t, err, unreachable)
}

// Every node a warm pod minted its secret for has no secret the executor holds: that is the normal
// path, not a failure to report.
func TestAPIFallback_anExecutorHoldingNoSecretIsNotReported(t *testing.T) {
	logs := captureLog(t)
	none := fmt.Errorf("%w: execution x", executor.ErrNoJobSecret)
	unreachable := errors.New("api unreachable")

	_, err := WithAPIFallback(failingExecutor(none), &apiHash{err: unreachable}).ResolveJobSecretHash(context.Background(), uuid.New(), uuid.New())

	assert.Equal(t, unreachable, err)
	assert.Empty(t, logs.String())
}
