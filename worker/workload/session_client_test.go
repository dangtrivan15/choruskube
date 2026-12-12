package workload

import (
	"context"
	"encoding/json"
	"errors"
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
		assert.ErrorIs(t, err, ErrNotLive, st)
	}
}

// Only the API server's own answer is ErrNotLive: a caller keeps a hash it already verified while
// the API server cannot be asked.
func TestJobSecretHash_TellsARefusalFromAnUnansweredCall(t *testing.T) {
	for code, notLive := range map[int]bool{
		http.StatusNotFound: true, http.StatusForbidden: true,
		http.StatusInternalServerError: false, http.StatusBadGateway: false, http.StatusUnauthorized: false,
		http.StatusTooManyRequests: false,
	} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			http.Error(w, http.StatusText(code), code)
		}))
		_, err := NewClient(srv.URL, func() string { return "t" }, nil).JobSecretHash(context.Background(), uuid.New(), uuid.New())
		srv.Close()
		require.Error(t, err, code)
		assert.Equal(t, notLive, errors.Is(err, ErrNotLive), "%d", code)
	}
}

// pulledNodeServer serves a node execution whose own hash is execHash, and the session bound to it.
// session nil means the execution is on no session.
type pulledNodeServer struct {
	run, exec, sid uuid.UUID
	status         string
	execHash       string
	session        map[string]any
	sessionReads   int
}

func (p *pulledNodeServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	execPath := "/worker/runs/" + p.run.String() + "/node-executions/" + p.exec.String()
	switch r.URL.Path {
	case execPath:
		_ = json.NewEncoder(w).Encode(map[string]string{"id": p.exec.String(), "status": p.status, "jobSecretHash": p.execHash})
	case execPath + "/agent-session":
		if p.session == nil {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]string{"id": p.sid.String()})
	case "/worker/runs/" + p.run.String() + "/agent-sessions/" + p.sid.String():
		p.sessionReads++
		_ = json.NewEncoder(w).Encode(p.session)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// A pulled node's hash reaches its execution only with the claiming Worker's workload/complete; until
// then another replica, or a restarted Worker, finds it on the session the node acknowledged.
func TestJobSecretHash_FallsBackToTheAcknowledgedSessionOfAPulledNode(t *testing.T) {
	run, exec := uuid.New(), uuid.New()
	acked := func() map[string]any {
		return map[string]any{"state": "busy", "boundNodeExecutionId": exec.String(), "workAcknowledged": true, "workSecretHash": "pod-minted"}
	}
	newServer := func(mutate func(p *pulledNodeServer)) *pulledNodeServer {
		p := &pulledNodeServer{run: run, exec: exec, sid: uuid.New(), status: "running", session: acked()}
		if mutate != nil {
			mutate(p)
		}
		return p
	}
	hashFrom := func(p *pulledNodeServer) (string, error) {
		srv := httptest.NewServer(p)
		defer srv.Close()
		return NewClient(srv.URL, func() string { return "t" }, nil).JobSecretHash(context.Background(), run, exec)
	}

	for _, st := range []string{"pending", "running"} {
		hash, err := hashFrom(newServer(func(p *pulledNodeServer) { p.status = st }))
		require.NoError(t, err, st)
		assert.Equal(t, "pod-minted", hash, st)
	}

	recorded := newServer(func(p *pulledNodeServer) { p.execHash = "recorded" })
	hash, err := hashFrom(recorded)
	require.NoError(t, err)
	assert.Equal(t, "recorded", hash, "the execution's own hash wins once it is recorded")
	assert.Zero(t, recorded.sessionReads)

	refused := map[string]func(p *pulledNodeServer){
		"a finished execution":            func(p *pulledNodeServer) { p.status = "completed" },
		"a failed execution":              func(p *pulledNodeServer) { p.status = "failed" },
		"a paused execution":              func(p *pulledNodeServer) { p.status = "paused" },
		"an unacknowledged session":       func(p *pulledNodeServer) { p.session["workAcknowledged"] = false },
		"a session bound to another node": func(p *pulledNodeServer) { p.session["boundNodeExecutionId"] = uuid.NewString() },
		"a session no longer busy":        func(p *pulledNodeServer) { p.session["state"] = "cleaning" },
		"an ended session":                func(p *pulledNodeServer) { p.session["state"] = "ended" },
		"a session without a hash":        func(p *pulledNodeServer) { p.session["workSecretHash"] = "" },
		"an execution on no session":      func(p *pulledNodeServer) { p.session = nil },
	}
	for name, mutate := range refused {
		p := newServer(mutate)
		_, err := hashFrom(p)
		assert.Error(t, err, name)
	}
}

func TestFinishedSession_WireContractAndConflict(t *testing.T) {
	run, exec, sid := uuid.New(), uuid.New(), uuid.New()
	var gotPath string
	var gotBody map[string]any
	status := http.StatusNoContent
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotBody = r.URL.Path, nil
		_ = json.NewDecoder(r.Body).Decode(&gotBody)
		w.WriteHeader(status)
	}))
	defer srv.Close()
	c := NewClient(srv.URL, func() string { return "t" }, nil)

	for _, ok := range []bool{true, false} {
		applied, err := c.FinishedSession(context.Background(), run, sid, exec, ok)
		require.NoError(t, err)
		assert.True(t, applied)
		assert.True(t, strings.HasSuffix(gotPath, "/"+sid.String()+"/finished"), gotPath)
		assert.Equal(t, map[string]any{"nodeExecutionId": exec.String(), "ok": ok}, gotBody)
	}

	status = http.StatusConflict
	applied, err := c.FinishedSession(context.Background(), run, sid, exec, true)
	require.NoError(t, err)
	assert.False(t, applied, "409 is a transition that did not apply, not an error")
}
