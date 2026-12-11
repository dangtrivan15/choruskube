package callback

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

func TestHandler_ValidSecret_CompletesActivity(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "test-secret-value"
	hash := executor.HashSecret(secret)

	cache := NewHashCache()
	cache.Put(execID, hash)

	var completed bool
	completer := &mockCompleter{
		completeFn: func(ctx context.Context, req CompletionRequest) error {
			completed = true
			return nil
		},
	}

	handler := NewHandler(cache, nil, completer, nil)

	body, _ := json.Marshal(map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "done",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+secret)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.True(t, completed)
}

// TestHandler_ArtifactRefsObjectShape_Decodes pins the actual wire shape entrypoint.sh sends:
// artifact_refs is always a JSON object (e.g. {"output": "runs/.../out/"}, or {} for a node
// with no outputs), never an array. A CompletionRequest field typed to decode only an array
// would 400 every completed callback that carries artifacts.
func TestHandler_ArtifactRefsObjectShape_Decodes(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "test-secret-value"
	hash := executor.HashSecret(secret)

	cache := NewHashCache()
	cache.Put(execID, hash)

	var captured CompletionRequest
	completer := &mockCompleter{
		completeFn: func(ctx context.Context, req CompletionRequest) error {
			captured = req
			return nil
		},
	}
	handler := NewHandler(cache, nil, completer, nil)

	body, _ := json.Marshal(map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "done",
		"artifact_refs":     map[string]string{"output": "runs/x/out/"},
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+secret)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	assert.Equal(t, http.StatusOK, w.Code, "body=%s", w.Body.String())
	assert.JSONEq(t, `{"output":"runs/x/out/"}`, string(captured.ArtifactRefs))
}

func TestHandler_InvalidSecret_Returns401(t *testing.T) {
	execID := uuid.New()
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret("correct-secret"))

	handler := NewHandler(cache, nil, &mockCompleter{}, nil)

	body, _ := json.Marshal(map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            uuid.New().String(),
		"status":            "completed",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer wrong-secret")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	assert.Equal(t, http.StatusUnauthorized, w.Code)
}

func TestHandler_CacheMiss_ResolvesFromExecutor(t *testing.T) {
	execID := uuid.New()
	secret := "resolv-secret"
	hash := executor.HashSecret(secret)

	runID := uuid.New()
	cache := NewHashCache() // empty — no entry for execID

	resolverCalled := false
	var gotRunID uuid.UUID
	mockExec := &mockExecutor{
		resolveJobSecretHashFn: func(ctx context.Context, rid, id uuid.UUID) (string, error) {
			resolverCalled = true
			gotRunID = rid
			assert.Equal(t, execID, id)
			return hash, nil
		},
	}

	handler := NewHandler(cache, mockExec, &mockCompleter{
		completeFn: func(ctx context.Context, req CompletionRequest) error { return nil },
	}, &mockStatusClient{getStatus: "running"})

	body, _ := json.Marshal(map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "ok",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+secret)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.True(t, resolverCalled)
	assert.Equal(t, runID, gotRunID, "the callback's run_id must reach the resolver so it can resolve the namespace")
	// Cached for the request, then dropped with the finished node.
	_, ok := cache.Get(execID)
	assert.False(t, ok)
	_ = hash
}

type mockCompleter struct {
	completeFn func(context.Context, CompletionRequest) error
	failFn     func(context.Context, uuid.UUID, uuid.UUID, error) error
	completeCt int
	failCt     int
	failedRun  uuid.UUID
}

func (m *mockCompleter) Complete(ctx context.Context, req CompletionRequest) error {
	m.completeCt++
	if m.completeFn != nil {
		return m.completeFn(ctx, req)
	}
	return nil
}

func (m *mockCompleter) Fail(ctx context.Context, runID, executionID uuid.UUID, reason error) error {
	m.failCt++
	m.failedRun = runID
	if m.failFn != nil {
		return m.failFn(ctx, runID, executionID, reason)
	}
	return nil
}

type mockStatusClient struct {
	getStatus   string
	getErr      error
	updateCalls []updateCall
	logCalls    []logCall
}

type updateCall struct {
	runID, execID                                       uuid.UUID
	status, result, artifactRefs, podName, errorMessage string
}

type logCall struct {
	runID, execID  uuid.UUID
	level, message string
}

func (m *mockStatusClient) GetNodeExecution(_ context.Context, runID, execID uuid.UUID) (NodeExecutionStatus, error) {
	return NodeExecutionStatus{Status: m.getStatus}, m.getErr
}

func (m *mockStatusClient) UpdateNodeExecution(_ context.Context, runID, execID uuid.UUID, status, result, artifactRefs, podName, errorMessage string) error {
	m.updateCalls = append(m.updateCalls, updateCall{runID, execID, status, result, artifactRefs, podName, errorMessage})
	return nil
}

func (m *mockStatusClient) WriteExecutionLog(_ context.Context, runID, execID uuid.UUID, level, message string) {
	m.logCalls = append(m.logCalls, logCall{runID, execID, level, message})
}

type mockExecutor struct {
	resolveJobSecretHashFn func(ctx context.Context, runID, execID uuid.UUID) (string, error)
}

func (m *mockExecutor) ResolveJobSecretHash(ctx context.Context, runID, execID uuid.UUID) (string, error) {
	return m.resolveJobSecretHashFn(ctx, runID, execID)
}

// --- Tests for the 5 new behaviors ---

// helper to build a valid request against a handler whose cache already holds the secret.
func callbackReq(t *testing.T, execID uuid.UUID, secret string, bodyMap map[string]any) *http.Request {
	t.Helper()
	b, _ := json.Marshal(bodyMap)
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(b))
	req.Header.Set("Authorization", "Bearer "+secret)
	return req
}

func TestHandler_NormalCompletion_BreadcrumbBeforeComplete_NoRedundantUpdate(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	sc := &mockStatusClient{getStatus: "running"}
	// completer.Complete drops the pending entry that every status write resolves its client
	// through, so a write issued after it fails with "no pending entry". The breadcrumb must
	// therefore be written before Complete -- the production ordering bug this guards against.
	completer := &mockCompleter{completeFn: func(context.Context, CompletionRequest) error {
		if len(sc.logCalls) == 0 {
			t.Errorf("execution-log breadcrumb must be written before completer.Complete")
		}
		return nil
	}}
	handler := NewHandler(cache, nil, completer, sc)

	w := httptest.NewRecorder()
	handler.ServeHTTP(w, callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "done",
	}))

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, 1, completer.completeCt)
	// The orchestrator's UpdateNodeExecutionStatus authoritatively persists status/result/
	// artifactRefs on completion; the worker must not issue a second, redundant write.
	assert.Empty(t, sc.updateCalls, "normal completion must not redundantly UpdateNodeExecution")
	if assert.Len(t, sc.logCalls, 1) {
		assert.Contains(t, sc.logCalls[0].message, "Callback received")
	}
}

func TestHandler_MissingRunID_Returns400(t *testing.T) {
	execID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	handler := NewHandler(cache, nil, &mockCompleter{}, nil)

	body, _ := json.Marshal(map[string]any{
		"node_execution_id": execID.String(),
		"status":            "completed",
		"result":            "ok",
		// no run_id
	})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/callback", bytes.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+secret)
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)

	assert.Equal(t, http.StatusBadRequest, w.Code)
}

func TestHandler_FinalizedCheck_Returns409(t *testing.T) {
	for _, status := range []string{"completed", "failed", "invalidated", "paused"} {
		t.Run(status, func(t *testing.T) {
			execID := uuid.New()
			runID := uuid.New()
			secret := "s"
			cache := NewHashCache()
			cache.Put(execID, executor.HashSecret(secret))

			completer := &mockCompleter{}
			sc := &mockStatusClient{getStatus: status}
			handler := NewHandler(cache, nil, completer, sc)

			r := callbackReq(t, execID, secret, map[string]any{
				"node_execution_id": execID.String(),
				"run_id":            runID.String(),
				"status":            "completed",
				"result":            "done",
			})
			w := httptest.NewRecorder()
			handler.ServeHTTP(w, r)

			assert.Equal(t, http.StatusConflict, w.Code)
			assert.Equal(t, 0, completer.completeCt, "completer must NOT be called when finalized")
			assert.Equal(t, 0, completer.failCt, "fail must NOT be called when finalized")
		})
	}
}

func TestHandler_EmptyResult_FailsActivity(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	completer := &mockCompleter{}
	sc := &mockStatusClient{getStatus: "running"}
	handler := NewHandler(cache, nil, completer, sc)

	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "   ", // blank
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, 1, completer.failCt, "empty result must call Fail")
	assert.Equal(t, 0, completer.completeCt, "empty result must NOT call Complete")

	// DB must be updated to failed
	if assert.Len(t, sc.updateCalls, 1) {
		assert.Equal(t, "failed", sc.updateCalls[0].status)
		assert.Equal(t, "completed with empty result", sc.updateCalls[0].errorMessage)
	}

	var resp map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	assert.Equal(t, "rejected", resp["status"])
}

func TestHandler_RateLimited_CompletesWithPark(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	var captured CompletionRequest
	completer := &mockCompleter{
		completeFn: func(_ context.Context, req CompletionRequest) error {
			captured = req
			return nil
		},
	}
	sc := &mockStatusClient{getStatus: "running"}
	handler := NewHandler(cache, nil, completer, sc)

	resumeAt := time.Now().Add(30 * time.Minute).UTC()
	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id":     execID.String(),
		"run_id":                runID.String(),
		"status":                "rate_limited",
		"resume_at":             resumeAt.Format(time.RFC3339),
		"session_id":            "sess-123",
		"session_artifact_path": "/transcript/path",
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, 1, completer.completeCt)
	assert.Equal(t, "rate_limited", captured.Status)
	assert.Equal(t, "sess-123", captured.SessionID)
	assert.Equal(t, "/transcript/path", captured.SessionArtifactPath)
	assert.WithinDuration(t, resumeAt, captured.ResumeAt, time.Second)

	// pod_name must be cleared via update with "running" status
	if assert.Len(t, sc.updateCalls, 1) {
		assert.Equal(t, "running", sc.updateCalls[0].status)
	}

	var resp map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &resp)
	assert.Equal(t, "parked", resp["status"])

	if assert.Len(t, sc.logCalls, 1) {
		assert.Regexp(t, `^Model quota exhausted\. Resuming automatically at \d\d:\d\d UTC \(in ~.+\)\. No action needed\.$`, sc.logCalls[0].message)
	}
}

func TestHandler_RateLimited_MissingResumeAt_Returns400(t *testing.T) {
	execID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	handler := NewHandler(cache, nil, &mockCompleter{}, &mockStatusClient{getStatus: "running"})

	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            uuid.New().String(),
		"status":            "rate_limited",
		// no resume_at
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusBadRequest, w.Code)
}

func TestHandler_DBWritesAfterNormalCompletion(t *testing.T) {
	execID := uuid.New()
	runID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	var got CompletionRequest
	completer := &mockCompleter{
		completeFn: func(_ context.Context, req CompletionRequest) error { got = req; return nil },
	}
	sc := &mockStatusClient{getStatus: "running"}
	handler := NewHandler(cache, nil, completer, sc)

	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            runID.String(),
		"status":            "completed",
		"result":            "some result",
		"artifact_refs":     map[string]string{"output": "runs/x/out/"},
		"error_message":     "",
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusOK, w.Code)

	// status/result/artifactRefs travel to the orchestrator via the completed activity, which
	// persists them authoritatively -- the worker does not write them a second time.
	assert.Equal(t, "completed", got.Status)
	assert.Equal(t, "some result", got.Result)
	assert.Contains(t, string(got.ArtifactRefs), "runs/x/out/")
	assert.Empty(t, sc.updateCalls, "the worker must not redundantly UpdateNodeExecution on normal completion")
	assert.Len(t, sc.logCalls, 1, "an execution-log breadcrumb must be written")
}

func TestHandler_FinalizedCheckSkippedWhenStatusClientNil(t *testing.T) {
	execID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	completer := &mockCompleter{
		completeFn: func(_ context.Context, _ CompletionRequest) error { return nil },
	}
	// No StatusClient — finalized check and DB writes must be skipped.
	handler := NewHandler(cache, nil, completer, nil)

	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            uuid.New().String(),
		"status":            "completed",
		"result":            "ok",
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, 1, completer.completeCt)
}

func TestHandler_FinalizedCheckError_ContinuesWithoutRejection(t *testing.T) {
	execID := uuid.New()
	secret := "s"
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret(secret))

	completer := &mockCompleter{
		completeFn: func(_ context.Context, _ CompletionRequest) error { return nil },
	}
	sc := &mockStatusClient{getErr: errors.New("api down")}
	handler := NewHandler(cache, nil, completer, sc)

	r := callbackReq(t, execID, secret, map[string]any{
		"node_execution_id": execID.String(),
		"run_id":            uuid.New().String(),
		"status":            "completed",
		"result":            "ok",
	})
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)

	assert.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, 1, completer.completeCt, "completion must proceed when the finalized check fails")
}

// sessionStatus is a StatusClient that also records warm-pod finishes, in order with completion.
type sessionStatus struct {
	mockStatusClient
	events   *[]string
	finished []bool
}

func (s *sessionStatus) FinishedSession(_ context.Context, _, _ uuid.UUID, ok bool) {
	s.finished = append(s.finished, ok)
	*s.events = append(*s.events, "finished")
}

func TestCallback_FinishedSession_OkAndFailure(t *testing.T) {
	cases := []struct {
		name   string
		body   map[string]any
		wantOK bool
	}{
		{"completed with a result", map[string]any{"status": "completed", "result": "done"}, true},
		{"failed", map[string]any{"status": "failed", "result": "boom"}, false},
		{"completed with an empty result", map[string]any{"status": "completed", "result": ""}, false},
		{"rate limited with a result", map[string]any{"status": "rate_limited", "result": "x", "resume_at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)}, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			execID := uuid.New()
			cache := NewHashCache()
			cache.Put(execID, executor.HashSecret("s"))
			var events []string
			status := &sessionStatus{events: &events}
			completer := &mockCompleter{
				completeFn: func(context.Context, CompletionRequest) error { events = append(events, "complete"); return nil },
				failFn: func(context.Context, uuid.UUID, uuid.UUID, error) error {
					events = append(events, "complete")
					return nil
				},
			}
			tc.body["node_execution_id"] = execID.String()
			tc.body["run_id"] = uuid.New().String()
			w := httptest.NewRecorder()
			NewHandler(cache, nil, completer, status).ServeHTTP(w, callbackReq(t, execID, "s", tc.body))

			assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
			assert.Equal(t, []bool{tc.wantOK}, status.finished)
			assert.Equal(t, []string{"finished", "complete"}, events, "the pod is told before the activity completes")
		})
	}
}

type apiHash struct {
	hash string
	err  error
	asks int
}

func (a *apiHash) JobSecretHash(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	a.asks++
	return a.hash, a.err
}

func TestVerifySecret_FallsBackToAPIHash(t *testing.T) {
	execID, runID := uuid.New(), uuid.New()
	missing := &mockExecutor{resolveJobSecretHashFn: func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return "", errors.New("no job-secret found")
	}}
	api := &apiHash{hash: executor.HashSecret("pod-minted")}
	cache := NewHashCache()
	resolver := WithAPIFallback(missing, api)

	assert.False(t, verifySecret(context.Background(), cache, resolver, runID, execID, "wrong"))
	assert.True(t, verifySecret(context.Background(), cache, resolver, runID, execID, "pod-minted"))
	assert.Equal(t, 1, api.asks, "a recovered hash is cached")

	h, ok := cache.Get(execID)
	assert.True(t, ok)
	assert.Equal(t, api.hash, h)
}

func TestVerifySecret_PrefersTheExecutorOverTheAPI(t *testing.T) {
	execID := uuid.New()
	fromExecutor := &mockExecutor{resolveJobSecretHashFn: func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return executor.HashSecret("s"), nil
	}}
	api := &apiHash{err: errors.New("unreachable")}

	assert.True(t, verifySecret(context.Background(), NewHashCache(), WithAPIFallback(fromExecutor, api), uuid.New(), execID, "s"))
	assert.Zero(t, api.asks)
}

func TestVerifySecret_FallbackRefusesAFinishedExecution(t *testing.T) {
	// A stand-in for the real lookup, which refuses unless the execution is pending or running.
	finished := &apiHash{err: errors.New("execution is completed")}
	resolver := WithAPIFallback(nil, finished)
	execID := uuid.New()
	cache := NewHashCache()

	assert.False(t, verifySecret(context.Background(), cache, resolver, uuid.New(), execID, "old-secret"))
	_, cached := cache.Get(execID)
	assert.False(t, cached)

	h := NewHandler(cache, resolver, &mockCompleter{}, nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, callbackReq(t, execID, "old-secret", map[string]any{
		"node_execution_id": execID.String(), "run_id": uuid.New().String(), "status": "completed", "result": "x",
	}))
	assert.Equal(t, http.StatusUnauthorized, w.Code)
}

func TestHandler_CompletionDropsTheCachedHash(t *testing.T) {
	cases := map[string]map[string]any{
		"completed":    {"status": "completed", "result": "done"},
		"failed":       {"status": "failed", "result": "boom"},
		"empty result": {"status": "completed", "result": ""},
		"rate limited": {"status": "rate_limited", "resume_at": time.Now().Add(time.Hour).UTC().Format(time.RFC3339)},
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			execID := uuid.New()
			cache := NewHashCache()
			cache.Put(execID, executor.HashSecret("s"))
			body["node_execution_id"] = execID.String()
			body["run_id"] = uuid.New().String()
			w := httptest.NewRecorder()
			NewHandler(cache, nil, &mockCompleter{}, nil).ServeHTTP(w, callbackReq(t, execID, "s", body))

			assert.Equal(t, http.StatusOK, w.Code, w.Body.String())
			_, ok := cache.Get(execID)
			assert.False(t, ok, "the hash must not outlive its node")
		})
	}
}

func TestHandler_FailedCompletionKeepsTheCachedHash(t *testing.T) {
	execID := uuid.New()
	cache := NewHashCache()
	cache.Put(execID, executor.HashSecret("s"))
	completer := &mockCompleter{completeFn: func(context.Context, CompletionRequest) error { return errors.New("temporal down") }}
	w := httptest.NewRecorder()
	NewHandler(cache, nil, completer, nil).ServeHTTP(w, callbackReq(t, execID, "s", map[string]any{
		"node_execution_id": execID.String(), "run_id": uuid.New().String(), "status": "completed", "result": "x",
	}))

	assert.Equal(t, http.StatusInternalServerError, w.Code)
	_, ok := cache.Get(execID)
	assert.True(t, ok, "the pod's retry must still authenticate")
}
