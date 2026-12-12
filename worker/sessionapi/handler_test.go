package sessionapi

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/workload"
)

const token = "pod-token-value"

func hashOf(s string) string {
	h := sha256.Sum256([]byte(s))
	return hex.EncodeToString(h[:])
}

type fakeReg struct {
	mu        sync.Mutex
	state     workload.SessionState
	getErr    error
	getCalls  int
	touches   int
	touchErr  error
	applied   bool
	applyErr  error
	last      string
	ackExec   uuid.UUID
	ackSecret string
	gotHash   string
}

func newReg() *fakeReg {
	return &fakeReg{applied: true, state: workload.SessionState{State: "idle", TokenHash: hashOf(token)}}
}

func (f *fakeReg) GetSession(context.Context, uuid.UUID, uuid.UUID) (*workload.SessionState, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.getCalls++
	if f.getErr != nil {
		return nil, fmt.Errorf("get agent session: %w", f.getErr)
	}
	s := f.state
	return &s, nil
}

func (f *fakeReg) rec(op, hash string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.last, f.gotHash = op, hash
	return f.applied, f.applyErr
}

func (f *fakeReg) SessionHello(_ context.Context, _, _ uuid.UUID, h string) (bool, error) {
	return f.rec("hello", h)
}
func (f *fakeReg) ReleaseSession(_ context.Context, _, _ uuid.UUID, h string) (bool, error) {
	return f.rec("release", h)
}
func (f *fakeReg) EndSession(_ context.Context, _, _ uuid.UUID, h string) (bool, error) {
	return f.rec("end", h)
}
func (f *fakeReg) AckSession(_ context.Context, _, _ uuid.UUID, h string, e uuid.UUID, s string) (bool, error) {
	f.mu.Lock()
	f.ackExec, f.ackSecret = e, s
	f.mu.Unlock()
	return f.rec("ack", h)
}
func (f *fakeReg) TouchSession(context.Context, uuid.UUID, uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.touches++
	return f.touchErr
}

type rig struct {
	h       *Handler
	reg     *fakeReg
	run, id uuid.UUID
}

func newRig(t *testing.T, mut func(*Config)) *rig {
	t.Helper()
	reg := newReg()
	cfg := Config{Registry: reg, PollTimeout: 300 * time.Millisecond, PollInterval: 10 * time.Millisecond}
	if mut != nil {
		mut(&cfg)
	}
	h, err := New(cfg)
	require.NoError(t, err)
	return &rig{h: h, reg: reg, run: uuid.New(), id: uuid.New()}
}

func (g *rig) do(method, path, bearer, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, bytes.NewBufferString(body))
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	req.Header.Set(runHeader, g.run.String())
	req.Header.Set(sessionHeader, g.id.String())
	rec := httptest.NewRecorder()
	g.h.ServeHTTP(rec, req)
	return rec
}

func TestWork_ReturnsBoundWork(t *testing.T) {
	g := newRig(t, nil)
	exec := uuid.New()
	g.reg.state.State = "busy"
	g.reg.state.BoundNodeExecutionID = &exec
	g.reg.state.Work = json.RawMessage(`{"config":{"prompt":"x"},"env":{"A":"b"}}`)

	rec := g.do("GET", "/api/v1/session/work", token, "")
	require.Equal(t, 200, rec.Code)
	var got struct {
		NodeExecutionID uuid.UUID         `json:"nodeExecutionId"`
		Config          map[string]any    `json:"config"`
		Env             map[string]string `json:"env"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &got))
	assert.Equal(t, exec, got.NodeExecutionID)
	assert.Equal(t, "x", got.Config["prompt"])
	assert.Equal(t, "b", got.Env["A"])
	assert.Equal(t, 1, g.reg.touches)
}

func TestWork_PicksUpWorkBoundWhilePolling(t *testing.T) {
	g := newRig(t, nil)
	exec := uuid.New()
	go func() {
		time.Sleep(60 * time.Millisecond)
		g.reg.mu.Lock()
		g.reg.state.State = "busy"
		g.reg.state.BoundNodeExecutionID = &exec
		g.reg.state.Work = json.RawMessage(`{"config":{},"env":{}}`)
		g.reg.mu.Unlock()
	}()
	assert.Equal(t, 200, g.do("GET", "/api/v1/session/work", token, "").Code)
}

func TestWork_AcknowledgedWorkIsNotHandedOutAgain(t *testing.T) {
	g := newRig(t, nil)
	exec := uuid.New()
	g.reg.state = workload.SessionState{State: "busy", TokenHash: hashOf(token), BoundNodeExecutionID: &exec,
		Work: json.RawMessage(`{"config":{},"env":{}}`), WorkAcknowledged: true}
	assert.Equal(t, 204, g.do("GET", "/api/v1/session/work", token, "").Code)
}

func TestWork_TimesOut204(t *testing.T) {
	g := newRig(t, nil)
	start := time.Now()
	rec := g.do("GET", "/api/v1/session/work", token, "")
	assert.Equal(t, 204, rec.Code)
	assert.GreaterOrEqual(t, time.Since(start), 300*time.Millisecond)
	assert.Greater(t, g.reg.getCalls, 3)
}

func TestWork_StopAnswersOpenAndLaterPollsAtOnce(t *testing.T) {
	g := newRig(t, func(c *Config) { c.PollTimeout = time.Minute })
	open := make(chan int)
	go func() { open <- g.do("GET", "/api/v1/session/work", token, "").Code }()
	require.Eventually(t, func() bool {
		g.reg.mu.Lock()
		defer g.reg.mu.Unlock()
		return g.reg.getCalls > 1
	}, 5*time.Second, 5*time.Millisecond, "the poll is open")

	g.h.Stop()
	g.h.Stop()

	select {
	case code := <-open:
		assert.Equal(t, 204, code)
	case <-time.After(5 * time.Second):
		t.Fatal("the open poll was not answered")
	}
	start := time.Now()
	assert.Equal(t, 204, g.do("GET", "/api/v1/session/work", token, "").Code)
	assert.Less(t, time.Since(start), 5*time.Second)
}

func TestWork_RunFinished410(t *testing.T) {
	g := newRig(t, nil)
	g.reg.state.RunFinished = true
	assert.Equal(t, 410, g.do("GET", "/api/v1/session/work", token, "").Code)
}

func TestWork_Ended410(t *testing.T) {
	g := newRig(t, nil)
	g.reg.state.State = "ended"
	assert.Equal(t, 410, g.do("GET", "/api/v1/session/work", token, "").Code)
}

func TestWork_SessionGoneMidPoll410(t *testing.T) {
	for _, status := range []int{404, 403} {
		t.Run(fmt.Sprint(status), func(t *testing.T) {
			g := newRig(t, nil)
			go func() {
				time.Sleep(60 * time.Millisecond)
				g.reg.mu.Lock()
				g.reg.getErr = &workload.APIError{StatusCode: status}
				g.reg.mu.Unlock()
			}()
			rec := g.do("GET", "/api/v1/session/work", token, "")
			assert.Equal(t, 410, rec.Code)
		})
	}
}

func TestWork_CancelledRequestReturns(t *testing.T) {
	g := newRig(t, func(c *Config) { c.PollTimeout = time.Minute })
	ctx, cancel := context.WithCancel(context.Background())
	req := httptest.NewRequest("GET", "/api/v1/session/work", nil).WithContext(ctx)
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set(runHeader, g.run.String())
	req.Header.Set(sessionHeader, g.id.String())
	done := make(chan struct{})
	go func() { g.h.ServeHTTP(httptest.NewRecorder(), req); close(done) }()
	time.Sleep(50 * time.Millisecond)
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("handler did not honour cancellation")
	}
}

func TestAuth_WrongTokenOrForeignSession401(t *testing.T) {
	g := newRig(t, nil)
	assert.Equal(t, 401, g.do("POST", "/api/v1/session/hello", "wrong", "").Code)
	assert.Equal(t, 401, g.do("POST", "/api/v1/session/hello", "", "").Code)

	for _, status := range []int{404, 403} {
		f := newRig(t, nil)
		f.reg.getErr = &workload.APIError{StatusCode: status}
		assert.Equal(t, 401, f.do("POST", "/api/v1/session/hello", token, "").Code, "foreign pair %d", status)
	}

	bad := httptest.NewRequest("POST", "/api/v1/session/hello", nil)
	bad.Header.Set("Authorization", "Bearer "+token)
	bad.Header.Set(runHeader, "not-a-uuid")
	bad.Header.Set(sessionHeader, g.id.String())
	rec := httptest.NewRecorder()
	g.h.ServeHTTP(rec, bad)
	assert.Equal(t, 401, rec.Code)
	assert.Equal(t, 0, g.reg.touches)
}

func TestAuth_EmptyRegistryHashNeverMatches(t *testing.T) {
	g := newRig(t, nil)
	g.reg.state.TokenHash = ""
	assert.Equal(t, 401, g.do("POST", "/api/v1/session/hello", token, "").Code)
}

func TestAuth_VerifiedHashIsCached(t *testing.T) {
	g := newRig(t, nil)
	for i := 0; i < 3; i++ {
		require.Equal(t, 204, g.do("POST", "/api/v1/session/hello", token, "").Code)
	}
	assert.Equal(t, 1, g.reg.getCalls)
	assert.Equal(t, hashOf(token), g.reg.gotHash)
}

func TestAuth_RegistryOutageIs503(t *testing.T) {
	g := newRig(t, nil)
	g.reg.getErr = errors.New("down")
	assert.Equal(t, 503, g.do("POST", "/api/v1/session/hello", token, "").Code)
}

func TestTouchFailureDoesNotFailRequest(t *testing.T) {
	g := newRig(t, nil)
	g.reg.touchErr = errors.New("boom")
	assert.Equal(t, 204, g.do("POST", "/api/v1/session/hello", token, "").Code)
}

func TestEnd_LosesToClaim409(t *testing.T) {
	g := newRig(t, nil)
	g.reg.applied = false
	assert.Equal(t, 409, g.do("POST", "/api/v1/session/end", token, "").Code)
	assert.Equal(t, "end", g.reg.last)
	g.reg.applied = true
	assert.Equal(t, 204, g.do("POST", "/api/v1/session/end", token, "").Code)
}

func TestRelease_RelaysConflict(t *testing.T) {
	g := newRig(t, nil)
	assert.Equal(t, 204, g.do("POST", "/api/v1/session/release", token, "").Code)
	g.reg.applied = false
	assert.Equal(t, 409, g.do("POST", "/api/v1/session/release", token, "").Code)
}

func TestAck_RelaysWithWorkerHash(t *testing.T) {
	g := newRig(t, nil)
	exec := uuid.New()
	body := fmt.Sprintf(`{"nodeExecutionId":%q,"jobSecretHash":"abc","extra":1}`, exec)
	assert.Equal(t, 204, g.do("POST", "/api/v1/session/ack", token, body).Code)
	assert.Equal(t, exec, g.reg.ackExec)
	assert.Equal(t, "abc", g.reg.ackSecret)
	assert.Equal(t, hashOf(token), g.reg.gotHash)
	g.reg.applied = false
	assert.Equal(t, 409, g.do("POST", "/api/v1/session/ack", token, body).Code)
}

func TestAck_ValidatesBody(t *testing.T) {
	g := newRig(t, nil)
	for _, body := range []string{``, `{`, `{"jobSecretHash":"abc"}`, `{"nodeExecutionId":"nope","jobSecretHash":"abc"}`,
		fmt.Sprintf(`{"nodeExecutionId":%q}`, uuid.New())} {
		assert.Equal(t, 400, g.do("POST", "/api/v1/session/ack", token, body).Code, body)
	}
}

func TestRoutingRefusals(t *testing.T) {
	g := newRig(t, nil)
	assert.Equal(t, 404, g.do("GET", "/api/v1/session/other", token, "").Code)
	assert.Equal(t, 405, g.do("GET", "/api/v1/session/hello", token, "").Code)
	assert.Equal(t, 405, g.do("POST", "/api/v1/session/work", token, "").Code)
}

func TestNeverLogsTheTokenOrAHash(t *testing.T) {
	var buf bytes.Buffer
	old := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	defer slog.SetDefault(old)

	g := newRig(t, nil)
	g.reg.touchErr = errors.New("touch down")
	g.do("POST", "/api/v1/session/hello", token, "")
	g.reg.applyErr = errors.New("registry down")
	g.do("POST", "/api/v1/session/end", token, "")
	g.do("POST", "/api/v1/session/end", "wrong-token", "")
	g.do("POST", "/api/v1/session/ack", token, fmt.Sprintf(`{"nodeExecutionId":%q,"jobSecretHash":"secrethash123"}`, uuid.New()))

	out := buf.String()
	require.NotEmpty(t, out)
	for _, s := range []string{token, "wrong-token", hashOf(token), "secrethash123"} {
		assert.False(t, strings.Contains(out, s), "log leaked %q", s)
	}
}

func TestNewNeedsRegistry(t *testing.T) {
	_, err := New(Config{})
	assert.Error(t, err)
}

func TestRelay_RegistryRefusalIs410AndOutageIs502(t *testing.T) {
	for _, status := range []int{404, 403} {
		g := newRig(t, nil)
		g.reg.applyErr = &workload.APIError{StatusCode: status}
		assert.Equal(t, 410, g.do("POST", "/api/v1/session/end", token, "").Code, "registry %d", status)
	}
	g := newRig(t, nil)
	g.reg.applyErr = errors.New("registry down")
	assert.Equal(t, 502, g.do("POST", "/api/v1/session/release", token, "").Code)
	g.reg.applyErr = &workload.APIError{StatusCode: 500}
	assert.Equal(t, 502, g.do("POST", "/api/v1/session/hello", token, "").Code)
}

// A registry that fails every read for the whole poll is an outage, not an empty queue.
func TestWork_PersistentReadErrorIs503(t *testing.T) {
	g := newRig(t, func(c *Config) { c.CacheTTL = time.Minute })
	rec := g.do("GET", "/api/v1/session/work", token, "") // verifies and caches the token
	require.Equal(t, 204, rec.Code)
	g.reg.mu.Lock()
	g.reg.getErr = errors.New("down")
	g.reg.mu.Unlock()

	assert.Equal(t, 503, g.do("GET", "/api/v1/session/work", token, "").Code)
}

func TestWork_UnreadableStoredWorkIs500(t *testing.T) {
	g := newRig(t, nil)
	exec := uuid.New()
	g.reg.state.State = "busy"
	g.reg.state.BoundNodeExecutionID = &exec
	g.reg.state.Work = json.RawMessage(`"not an object"`)
	assert.Equal(t, 500, g.do("GET", "/api/v1/session/work", token, "").Code)
}
