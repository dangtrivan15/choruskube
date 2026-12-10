package workload

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSessionClient_StatusMapping(t *testing.T) {
	run, exec := uuid.New(), uuid.New()
	status := http.StatusNoContent
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
	}))
	defer srv.Close()
	c := NewClient(srv.URL, func() string { return "t" }, nil)
	ctx := context.Background()

	_, claimed, err := c.ClaimSession(ctx, run, "spec", exec, SessionWork{})
	require.NoError(t, err)
	assert.False(t, claimed, "204 means nothing to claim")

	ok, err := c.AbandonSession(ctx, run, uuid.New(), exec)
	require.NoError(t, err)
	assert.True(t, ok)

	status = http.StatusConflict
	ok, err = c.AbandonSession(ctx, run, uuid.New(), exec)
	require.NoError(t, err)
	assert.False(t, ok, "409 is a lost transition, not an error")

	status = http.StatusNotFound
	_, found, err := c.SessionByExecution(ctx, run, exec)
	require.NoError(t, err)
	assert.False(t, found)

	status = http.StatusInternalServerError
	_, err = c.AbandonSession(ctx, run, uuid.New(), exec)
	assert.Error(t, err)
}
