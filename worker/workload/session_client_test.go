package workload

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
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

func TestSessionClient_WireContract(t *testing.T) {
	run, exec, sid := uuid.New(), uuid.New(), uuid.New()
	var gotBody map[string]any
	var getBody string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(getBody))
			return
		}
		gotBody = nil
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		if strings.HasSuffix(r.URL.Path, "/claim") || strings.HasSuffix(r.URL.Path, "/agent-sessions") {
			_, _ = w.Write([]byte(`{"id":"` + sid.String() + `"}`))
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	c := NewClient(srv.URL, func() string { return "t" }, nil)
	ctx := context.Background()

	// Keys exactly as the api-server's SessionResponse serializes them.
	getBody = `{"state":"busy","podName":"p","hello":true,"boundNodeExecutionId":"` + exec.String() +
		`","work":{"config":{},"env":{}},"workAcknowledged":true,"workSecretHash":"h","tokenHash":"t","runFinished":true,"deadlineAt":"2026-12-11T10:00:00Z"}`
	s, err := c.GetSession(ctx, run, sid)
	require.NoError(t, err)
	require.NotNil(t, s.BoundNodeExecutionID)
	assert.Equal(t, exec, *s.BoundNodeExecutionID)
	assert.Equal(t, "busy", s.State)
	assert.Equal(t, "p", s.PodName)
	assert.True(t, s.Hello)
	assert.JSONEq(t, `{"config":{},"env":{}}`, string(s.Work))
	assert.True(t, s.WorkAcknowledged)
	assert.Equal(t, "h", s.WorkSecretHash)
	assert.Equal(t, "t", s.TokenHash)
	assert.True(t, s.RunFinished)
	assert.Equal(t, 2026, s.DeadlineAt.Year())

	_, _, err = c.ClaimSession(ctx, run, "spec", exec, SessionWork{Config: map[string]interface{}{}, Env: map[string]string{}})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"launchSpec", "nodeExecutionId", "work"}, keys(gotBody))
	assert.ElementsMatch(t, []string{"config", "env"}, keys(gotBody["work"].(map[string]any)))

	_, err = c.AckSession(ctx, run, sid, "th", exec, "jh")
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"tokenHash", "nodeExecutionId", "jobSecretHash"}, keys(gotBody))

	_, err = c.CreateSession(ctx, run, CreateSessionParams{})
	require.NoError(t, err)
	assert.ElementsMatch(t, []string{"launchSpec", "tokenHash", "firstNodeExecutionId", "deadlineAt"}, keys(gotBody))
}

func keys(m map[string]any) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	return out
}

func TestJobSecretHash_OnlyForAnExecutionThatIsStillRunning(t *testing.T) {
	status := "running"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]string{"id": uuid.NewString(), "status": status, "jobSecretHash": "h"})
	}))
	defer srv.Close()
	c := NewClient(srv.URL, func() string { return "t" }, nil)

	for _, st := range []string{"pending", "running"} {
		status = st
		hash, err := c.JobSecretHash(context.Background(), uuid.New(), uuid.New())
		require.NoError(t, err, st)
		assert.Equal(t, "h", hash)
	}
	for _, st := range []string{"completed", "failed", "invalidated", "paused", "awaiting_human"} {
		status = st
		_, err := c.JobSecretHash(context.Background(), uuid.New(), uuid.New())
		assert.Error(t, err, st)
	}
}
