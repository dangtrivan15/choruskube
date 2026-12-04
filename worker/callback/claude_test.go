package callback

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

const (
	claudeTestSecret  = "job-secret-3f9c1e7a"
	claudeTestToken   = "sk-ant-oat01-run-token-41d2"
	claudeTestRotated = "sk-ant-oat01-rotated-token-9b07"
)

// claudeTestBody is not valid UTF-8, so any re-encoding on the way through shows up.
var claudeTestBody = []byte("\x00\x01\xfe\xff{\"model\":\"m\",\"stream\":true}\r\n\x80")

var (
	errNotLive  = fmt.Errorf("%w: status completed", ErrExecutionNotLive)
	errCouldNot = errors.New("get node execution: api request failed: connection refused")
)

type fakeClaudeSource struct {
	mu     sync.Mutex
	token  string
	err    error
	calls  int
	gotRun uuid.UUID
}

func (f *fakeClaudeSource) ClaudeToken(_ context.Context, runID uuid.UUID) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.gotRun = runID
	return f.token, f.err
}

func (f *fakeClaudeSource) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type upstreamRequest struct {
	method   string
	path     string
	rawQuery string
	host     string
	header   http.Header
	body     []byte
}

// recordingUpstream stands in for Anthropic: it records each request, then answers with respond
// (200 {"ok":true} when nil).
type recordingUpstream struct {
	mu  sync.Mutex
	got []upstreamRequest
	srv *httptest.Server
}

func newRecordingUpstream(t *testing.T, respond http.HandlerFunc) *recordingUpstream {
	t.Helper()
	u := &recordingUpstream{}
	u.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		u.mu.Lock()
		u.got = append(u.got, upstreamRequest{
			method: r.Method, path: r.URL.Path, rawQuery: r.URL.RawQuery, host: r.Host,
			header: r.Header.Clone(), body: body,
		})
		u.mu.Unlock()
		if respond == nil {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		respond(w, r)
	}))
	t.Cleanup(u.srv.Close)
	return u
}

func (u *recordingUpstream) requests() []upstreamRequest {
	u.mu.Lock()
	defer u.mu.Unlock()
	return append([]upstreamRequest(nil), u.got...)
}

// claudeFixture serves a ClaudeHandler through a ServeMux at the route's real pattern, for one
// execution the Worker launched (binding known) whose run's token it already holds.
type claudeFixture struct {
	run, exec uuid.UUID
	clock     *fakeClock
	runs      *fakeRunBinding
	tokens    *ClaudeTokens
	source    *fakeClaudeSource
	upstream  *recordingUpstream
	handler   *ClaudeHandler
	front     *httptest.Server
}

type claudeOption func(f *claudeFixture, cfg *ClaudeHandlerConfig)

// coldWorker is a restarted Worker or another replica: neither the binding nor the token is held.
func coldWorker(f *claudeFixture, cfg *ClaudeHandlerConfig) {
	unknownBinding(f, cfg)
	coldTokens(f, cfg)
}

func unknownBinding(f *claudeFixture, _ *ClaudeHandlerConfig) { f.runs.runs = nil }

func coldTokens(f *claudeFixture, cfg *ClaudeHandlerConfig) {
	f.tokens = NewClaudeTokens(f.clock.Now)
	cfg.Tokens = f.tokens
}

// resolvingSecret is a Worker that no longer holds the execution's secret hash and recovers it
// through resolve.
func resolvingSecret(resolve func(context.Context, uuid.UUID, uuid.UUID) (string, error)) claudeOption {
	return func(_ *claudeFixture, cfg *ClaudeHandlerConfig) {
		cfg.Cache = NewHashCache()
		cfg.Resolver = &mockExecutor{resolveJobSecretHashFn: resolve}
	}
}

func failingResolve(context.Context, uuid.UUID, uuid.UUID) (string, error) {
	return "", errors.New("list secrets: the server is currently unable to handle the request")
}

func newClaudeFixture(t *testing.T, respond http.HandlerFunc, opts ...claudeOption) *claudeFixture {
	t.Helper()
	f := &claudeFixture{run: uuid.New(), exec: uuid.New(), clock: &fakeClock{t: time.Unix(1_700_000_000, 0)}}
	cache := NewHashCache()
	cache.Put(f.exec, executor.HashSecret(claudeTestSecret))
	f.runs = &fakeRunBinding{runs: map[uuid.UUID]uuid.UUID{f.exec: f.run}}
	f.tokens = NewClaudeTokens(f.clock.Now)
	f.tokens.Put(f.run, claudeTestToken)
	f.source = &fakeClaudeSource{token: claudeTestToken}
	f.upstream = newRecordingUpstream(t, respond)
	cfg := ClaudeHandlerConfig{
		Cache: cache, Runs: f.runs, Tokens: f.tokens, Source: f.source,
		Upstream: f.upstream.srv.URL, Now: f.clock.Now,
	}
	for _, opt := range opts {
		opt(f, &cfg)
	}
	h, err := NewClaudeHandler(cfg)
	require.NoError(t, err)
	f.handler = h
	mux := http.NewServeMux()
	mux.Handle("/api/v1/claude/{run}/{exec}/{rest...}", h)
	f.front = httptest.NewServer(mux)
	t.Cleanup(f.front.Close)
	return f
}

func (f *claudeFixture) requestAs(t *testing.T, runID uuid.UUID, method, rest string, body []byte) *http.Request {
	t.Helper()
	req, err := http.NewRequest(method, f.front.URL+"/api/v1/claude/"+runID.String()+"/"+f.exec.String()+"/"+rest, bytes.NewReader(body))
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+claudeTestSecret)
	return req
}

func (f *claudeFixture) request(t *testing.T, method, rest string, body []byte) *http.Request {
	t.Helper()
	return f.requestAs(t, f.run, method, rest, body)
}

type claudeResponse struct {
	status int
	header http.Header
	body   []byte
}

func (f *claudeFixture) send(t *testing.T, req *http.Request) claudeResponse {
	t.Helper()
	resp, err := f.front.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return claudeResponse{status: resp.StatusCode, header: resp.Header, body: body}
}

func (f *claudeFixture) call(t *testing.T, method, rest string, body []byte) claudeResponse {
	t.Helper()
	return f.send(t, f.request(t, method, rest, body))
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (s *syncBuffer) Write(p []byte) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.Write(p)
}

func (s *syncBuffer) String() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.b.String()
}

// captureLogs routes slog's default logger into a buffer for the rest of the test. slog.SetDefault
// also redirects the log package, so its writer and flags are restored too.
func captureLogs(t *testing.T) *syncBuffer {
	t.Helper()
	buf := &syncBuffer{}
	prev, prevOut, prevFlags := slog.Default(), log.Writer(), log.Flags()
	slog.SetDefault(slog.New(slog.NewTextHandler(buf, &slog.HandlerOptions{Level: slog.LevelDebug})))
	t.Cleanup(func() {
		slog.SetDefault(prev)
		log.SetOutput(prevOut)
		log.SetFlags(prevFlags)
	})
	return buf
}

// waitFor fails the test instead of hanging when ch never closes.
func waitFor(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

func TestClaudeRoute_apiHello_isAnsweredLocallyWithoutAuth(t *testing.T) {
	f := newClaudeFixture(t, nil)

	for _, method := range []string{http.MethodHead, http.MethodGet} {
		req := f.request(t, method, "api/hello", nil)
		req.Header.Del("Authorization")
		got := f.send(t, req)
		assert.Equal(t, http.StatusOK, got.status, method)
		assert.Empty(t, got.body, method)
	}
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_wrongSecret_401_missingBearer_401(t *testing.T) {
	f := newClaudeFixture(t, nil)

	wrong := f.request(t, http.MethodPost, "v1/messages", claudeTestBody)
	wrong.Header.Set("Authorization", "Bearer not-the-secret")
	got := f.send(t, wrong)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))

	missing := f.request(t, http.MethodPost, "v1/messages", claudeTestBody)
	missing.Header.Del("Authorization")
	assert.Equal(t, http.StatusUnauthorized, f.send(t, missing).status)

	assert.Empty(t, f.upstream.requests())
	assert.Zero(t, f.source.callCount())
}

func TestClaudeRoute_badRunOrExecutionID_400(t *testing.T) {
	f := newClaudeFixture(t, nil)

	for _, p := range []string{
		"/api/v1/claude/not-a-uuid/" + f.exec.String() + "/v1/messages",
		"/api/v1/claude/" + f.run.String() + "/not-a-uuid/v1/messages",
	} {
		req, err := http.NewRequest(http.MethodPost, f.front.URL+p, bytes.NewReader(claudeTestBody))
		require.NoError(t, err)
		req.Header.Set("Authorization", "Bearer "+claudeTestSecret)
		assert.Equal(t, http.StatusBadRequest, f.send(t, req).status, p)
	}
	assert.Empty(t, f.upstream.requests())
}

// A valid secret proves the execution, not the run in the path: without this a pod could name
// another run and be served with that run's token.
func TestClaudeRoute_executionOfAnotherRun_403(t *testing.T) {
	f := newClaudeFixture(t, nil)

	got := f.send(t, f.requestAs(t, uuid.New(), http.MethodPost, "v1/messages", claudeTestBody))

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution does not belong to this run"}`, string(got.body))
	assert.Zero(t, f.runs.liveCallCount(), "a known binding is final; the API must not be asked to overrule it")
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_finishedExecution_403(t *testing.T) {
	f := newClaudeFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(errNotLive)

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_apiRefusesTheExecution_403(t *testing.T) {
	f := newClaudeFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(fmt.Errorf("%w: get node execution: api error 404: not found", ErrExecutionNotLive))

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

// A restarted Worker that cannot reach the API must not fail a live agent: 503 is retried by the
// client, and the failure is not cached, so the next attempt asks again.
func TestClaudeRoute_unknownExecution_apiUnreachable_503(t *testing.T) {
	f := newClaudeFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(errCouldNot)

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.JSONEq(t, `{"error":"could not confirm the execution is running"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())

	f.runs.setLiveErr(nil)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// An execution that ends without calling back (heartbeat timeout, deadline delete, cancel, crash)
// stays in the launching Worker's memory; its secret must still stop working.
func TestClaudeRoute_launchedButFinishedWithoutCallback_403(t *testing.T) {
	f := newClaudeFixture(t, nil)
	f.runs.setLiveErr(errNotLive)

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_launchedExecution_isReconfirmedEveryMinute(t *testing.T) {
	f := newClaudeFixture(t, nil)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, f.run, f.runs.liveRun)
	assert.Equal(t, f.exec, f.runs.liveExec)

	f.clock.Advance(61 * time.Second)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// The Worker that launched an execution and has not seen it complete keeps its agents working
// through an API outage, but never records that as an API-confirmed liveness.
func TestClaudeRoute_launchedExecution_apiUnreachable_isAdmitted(t *testing.T) {
	f := newClaudeFixture(t, nil)
	f.runs.setLiveErr(errCouldNot)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	assert.Equal(t, 2, f.runs.liveCallCount(), "an unconfirmed admission must not be cached")
	assert.Len(t, f.upstream.requests(), 2)

	f.runs.setLiveErr(errNotLive)
	assert.Equal(t, http.StatusForbidden, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status,
		"once the API answers, its answer wins")
}

func TestClaudeRoute_secretResolverError_503(t *testing.T) {
	f := newClaudeFixture(t, nil, resolvingSecret(failingResolve))

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.JSONEq(t, `{"error":"could not verify the execution's secret"}`, string(got.body))
	assert.Zero(t, f.runs.liveCallCount())
	assert.Empty(t, f.upstream.requests())

	// A hash that is recovered but does not match is still a wrong secret.
	mismatch := newClaudeFixture(t, nil, resolvingSecret(func(context.Context, uuid.UUID, uuid.UUID) (string, error) {
		return executor.HashSecret("another-execution-secret"), nil
	}))
	got = mismatch.call(t, http.MethodPost, "v1/messages", claudeTestBody)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))
	assert.Empty(t, mismatch.upstream.requests())
}

func TestClaudeRoute_liveExecutionConfirmedByAPI_isCachedForAMinute(t *testing.T) {
	f := newClaudeFixture(t, nil, unknownBinding)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, f.run, f.runs.liveRun)
	assert.Equal(t, f.exec, f.runs.liveExec)

	f.clock.Advance(61 * time.Second)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// The cached liveness confirms an execution in one run; the same secret naming another run must
// still be checked, or the cache would hand that run's token to this pod.
func TestClaudeRoute_cachedLiveness_doesNotAdmitAnotherRun(t *testing.T) {
	f := newClaudeFixture(t, nil, unknownBinding)
	require.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	f.runs.setLiveErr(errNotLive)
	got := f.send(t, f.requestAs(t, uuid.New(), http.MethodPost, "v1/messages", claudeTestBody))

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.Equal(t, 2, f.runs.liveCallCount())
	assert.Len(t, f.upstream.requests(), 1)
}

func TestClaudeRoute_pathOutsideV1_403_andLoggedWithoutHeaders(t *testing.T) {
	logs := captureLogs(t)
	f := newClaudeFixture(t, nil)

	got := f.call(t, http.MethodGet, "oauth/profile", nil)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"path not allowed"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())
	out := logs.String()
	assert.Contains(t, out, "claude route: blocked path")
	assert.Contains(t, out, "path=/oauth/profile")
	assert.NotContains(t, out, "Bearer")
	assert.NotContains(t, out, claudeTestSecret)
}

func TestClaudeRoute_dotSegments_403(t *testing.T) {
	f := newClaudeFixture(t, nil)

	for _, rest := range []string{"v1/../oauth/x", "v1/%2e%2e/oauth/x"} {
		assert.Equal(t, http.StatusForbidden, f.call(t, http.MethodPost, rest, claudeTestBody).status, rest)
	}

	// ServeMux redirects a literal ".." or "//" but hands the encoded form above to the handler as
	// "..", so the handler's own rule is what holds: any path that cleaning would change is refused.
	for _, rest := range []string{"v1/../oauth/x", "v1/./messages", "v1//messages"} {
		req := httptest.NewRequest(http.MethodPost, "/claude", bytes.NewReader(claudeTestBody))
		req.SetPathValue("run", f.run.String())
		req.SetPathValue("exec", f.exec.String())
		req.SetPathValue("rest", rest)
		req.Header.Set("Authorization", "Bearer "+claudeTestSecret)
		w := httptest.NewRecorder()
		f.handler.ServeHTTP(w, req)
		assert.Equal(t, http.StatusForbidden, w.Code, rest)
		assert.JSONEq(t, `{"error":"path not allowed"}`, w.Body.String(), rest)
	}

	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_forwardsByteForByte(t *testing.T) {
	f := newClaudeFixture(t, nil)
	sent := map[string]string{
		"anthropic-beta":    "a,oauth-2025-04-20,b",
		"anthropic-version": "2023-06-01",
		"user-agent":        "claude-cli/2.1.280 (external, cli)",
		"x-app":             "cli",
		"content-type":      "application/json",
	}
	req := f.request(t, http.MethodPost, "v1/messages?beta=true&x=1&x=2", claudeTestBody)
	for k, v := range sent {
		req.Header.Set(k, v)
	}
	req.Header.Set("x-api-key", "k")

	got := f.send(t, req)

	require.Equal(t, http.StatusOK, got.status)
	assert.JSONEq(t, `{"ok":true}`, string(got.body))
	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	up := reqs[0]
	assert.Equal(t, http.MethodPost, up.method)
	assert.Equal(t, "/v1/messages", up.path)
	assert.Equal(t, "beta=true&x=1&x=2", up.rawQuery)
	assert.Equal(t, claudeTestBody, up.body)
	for k, v := range sent {
		assert.Equal(t, []string{v}, up.header.Values(k), k)
	}
	assert.Equal(t, []string{"Bearer " + claudeTestToken}, up.header.Values("Authorization"))
	assert.Empty(t, up.header.Values("X-Api-Key"))
	upstreamURL, err := url.Parse(f.upstream.srv.URL)
	require.NoError(t, err)
	assert.Equal(t, upstreamURL.Host, up.host)
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
		assert.Empty(t, up.header.Values(h), h)
	}
}

func TestClaudeRoute_upstreamPathPrefixIsKept(t *testing.T) {
	f := newClaudeFixture(t, nil, func(f *claudeFixture, cfg *ClaudeHandlerConfig) {
		cfg.Upstream = f.upstream.srv.URL + "/anthropic/"
	})

	require.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	assert.Equal(t, "/anthropic/v1/messages", reqs[0].path)
}

func TestNewClaudeHandler_unusableUpstream_isAnError(t *testing.T) {
	for _, upstream := range []string{"", "api.anthropic.com", "://nope", "ftp://api.anthropic.com"} {
		_, err := NewClaudeHandler(ClaudeHandlerConfig{
			Cache: NewHashCache(), Runs: &fakeRunBinding{}, Tokens: NewClaudeTokens(time.Now), Upstream: upstream,
		})
		assert.Error(t, err, upstream)
	}
}

func TestClaudeRoute_streamsEachEventBeforeTheNext(t *testing.T) {
	release := make(chan struct{})
	var once sync.Once
	releaseUpstream := func() { once.Do(func() { close(release) }) }
	f := newClaudeFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "event: a\n\n")
		w.(http.Flusher).Flush()
		<-release
		_, _ = io.WriteString(w, "event: b\n\n")
	})
	t.Cleanup(releaseUpstream) // before the servers close, which wait for the upstream handler

	// A buffered proxy would hold "event: a" back until the upstream finished; the deadline turns
	// that into a failure instead of a hang.
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	resp, err := f.front.Client().Do(f.request(t, http.MethodPost, "v1/messages", claudeTestBody).WithContext(ctx))
	require.NoError(t, err)
	defer resp.Body.Close()
	lines := bufio.NewReader(resp.Body)

	first, err := lines.ReadString('\n')
	require.NoError(t, err)
	assert.Equal(t, "event: a\n", first)

	releaseUpstream()
	_, err = lines.ReadString('\n') // the blank line ending event a
	require.NoError(t, err)
	second, err := lines.ReadString('\n')
	require.NoError(t, err)
	assert.Equal(t, "event: b\n", second)
}

func TestClaudeRoute_passesUpstreamErrorsThrough(t *testing.T) {
	const rateLimited = `{"type":"error","error":{"type":"rate_limit_error","message":"slow down"}}`
	const overloaded = `{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}`
	f := newClaudeFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/rate-limited":
			w.Header().Set("retry-after", "17")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, rateLimited)
		case "/v1/overloaded":
			w.WriteHeader(529)
			_, _ = io.WriteString(w, overloaded)
		}
	})

	got := f.call(t, http.MethodPost, "v1/rate-limited", claudeTestBody)
	assert.Equal(t, http.StatusTooManyRequests, got.status)
	assert.Equal(t, "17", got.header.Get("Retry-After"))
	assert.Equal(t, rateLimited, string(got.body))

	got = f.call(t, http.MethodPost, "v1/overloaded", claudeTestBody)
	assert.Equal(t, 529, got.status)
	assert.Equal(t, overloaded, string(got.body))
}

// rejectsToken answers 401 to token and 200 to any other.
func rejectsToken(token string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer "+token {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = io.WriteString(w, `{"type":"error","error":{"type":"authentication_error"}}`)
			return
		}
		_, _ = io.WriteString(w, `{"ok":true}`)
	}
}

func TestClaudeRoute_401_reResolvesOnce_retriesWithTheNewToken(t *testing.T) {
	f := newClaudeFixture(t, rejectsToken(claudeTestToken), func(f *claudeFixture, _ *ClaudeHandlerConfig) {
		f.source.token = claudeTestRotated
	})

	got := f.call(t, http.MethodPost, "v1/messages?beta=true", claudeTestBody)

	assert.Equal(t, http.StatusOK, got.status)
	assert.JSONEq(t, `{"ok":true}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	assert.Equal(t, f.run, f.source.gotRun)
	reqs := f.upstream.requests()
	require.Len(t, reqs, 2)
	assert.Equal(t, claudeTestBody, reqs[0].body)
	assert.Equal(t, reqs[0].body, reqs[1].body, "the replay must resend the first attempt's body byte for byte")
	assert.Equal(t, "Bearer "+claudeTestToken, reqs[0].header.Get("Authorization"))
	assert.Equal(t, "Bearer "+claudeTestRotated, reqs[1].header.Get("Authorization"))
	assert.Equal(t, reqs[0].path, reqs[1].path)
	assert.Equal(t, reqs[0].rawQuery, reqs[1].rawQuery)
	held, ok := f.tokens.Get(f.run)
	assert.True(t, ok)
	assert.Equal(t, claudeTestRotated, held, "later calls must use the rotated token without another 401")
}

func TestClaudeRoute_401_sameTokenAfterReResolve_passesThe401Through(t *testing.T) {
	f := newClaudeFixture(t, rejectsToken(claudeTestToken))

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"type":"error","error":{"type":"authentication_error"}}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	assert.Len(t, f.upstream.requests(), 1)
}

func TestClaudeRoute_clientCancel_cancelsUpstream(t *testing.T) {
	logs := captureLogs(t)
	started := make(chan struct{})
	canceled := make(chan struct{})
	giveUp := make(chan struct{})
	f := newClaudeFixture(t, func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		select {
		case <-r.Context().Done():
			close(canceled)
		case <-giveUp:
		}
	})
	t.Cleanup(func() { close(giveUp) }) // before the servers close, which wait for the upstream handler

	ctx, cancel := context.WithCancel(context.Background())
	req := f.request(t, http.MethodPost, "v1/messages", claudeTestBody).WithContext(ctx)
	errc := make(chan error, 1)
	go func() {
		resp, err := f.front.Client().Do(req)
		if err == nil {
			_ = resp.Body.Close()
		}
		errc <- err
	}()

	waitFor(t, started, "the upstream to receive the request")
	cancel()
	waitFor(t, canceled, "the upstream request to be canceled")
	assert.Error(t, <-errc)

	f.front.Close() // waits for the handler, so its logging is done
	assert.NotContains(t, logs.String(), "upstream unreachable", "a client that went away is not an upstream failure")
}

// A Worker that did not launch the execution holds nothing for it, after a restart or as a second
// replica: the api-server must confirm the execution and the source supply the token.
func TestClaudeRoute_coldWorker_liveExecution_isServed(t *testing.T) {
	f := newClaudeFixture(t, nil, coldWorker)

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusOK, got.status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, 1, f.source.callCount())
	assert.Equal(t, f.run, f.source.gotRun)
	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	assert.Equal(t, "Bearer "+claudeTestToken, reqs[0].header.Get("Authorization"))
	held, ok := f.tokens.Get(f.run)
	assert.True(t, ok)
	assert.Equal(t, claudeTestToken, held)
}

// The root session and several repo sessions call at once on a cold Worker; none may fail while
// the run's token is first re-resolved.
func TestClaudeRoute_coldCache_concurrentCallers(t *testing.T) {
	const callers = 20
	f := newClaudeFixture(t, nil, coldWorker)
	reqs := make([]*http.Request, callers)
	for i := range reqs {
		reqs[i] = f.request(t, http.MethodPost, "v1/messages", claudeTestBody)
	}

	start := make(chan struct{})
	statuses := make([]int, callers)
	errs := make([]error, callers)
	var wg sync.WaitGroup
	for i := range reqs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			resp, err := f.front.Client().Do(reqs[i])
			if err != nil {
				errs[i] = err
				return
			}
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			statuses[i] = resp.StatusCode
		}()
	}
	close(start)
	wg.Wait()

	for i := range reqs {
		require.NoError(t, errs[i], i)
		assert.Equal(t, http.StatusOK, statuses[i], i)
	}
	assert.GreaterOrEqual(t, f.source.callCount(), 1)
	assert.Len(t, f.upstream.requests(), callers)
}

func TestClaudeRoute_bodyOverCap_413_upstreamUntouched(t *testing.T) {
	f := newClaudeFixture(t, nil)

	got := f.call(t, http.MethodPost, "v1/messages", make([]byte, maxClaudeRequestBody+1))

	assert.Equal(t, http.StatusRequestEntityTooLarge, got.status)
	assert.JSONEq(t, `{"error":"request body too large"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_noSource_coldCache_503(t *testing.T) {
	f := newClaudeFixture(t, nil, coldTokens, func(_ *claudeFixture, cfg *ClaudeHandlerConfig) {
		cfg.Source = nil
	})

	got := f.call(t, http.MethodPost, "v1/messages", claudeTestBody)

	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.JSONEq(t, `{"error":"no Claude token for this run"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())
}

func TestClaudeRoute_neverLogsTokenOrSecret(t *testing.T) {
	logs := captureLogs(t)

	served := newClaudeFixture(t, nil)
	assert.Equal(t, http.StatusOK, served.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)
	assert.Equal(t, http.StatusForbidden, served.call(t, http.MethodGet, "oauth/profile", nil).status)

	rotated := newClaudeFixture(t, rejectsToken(claudeTestToken), func(f *claudeFixture, _ *ClaudeHandlerConfig) {
		f.source.token = claudeTestRotated
	})
	assert.Equal(t, http.StatusOK, rotated.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	down := newClaudeFixture(t, nil, func(_ *claudeFixture, cfg *ClaudeHandlerConfig) { cfg.Upstream = gone.URL })
	assert.Equal(t, http.StatusBadGateway, down.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	finished := newClaudeFixture(t, nil, unknownBinding)
	finished.runs.setLiveErr(errNotLive)
	assert.Equal(t, http.StatusForbidden, finished.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	unconfirmed := newClaudeFixture(t, nil, unknownBinding)
	unconfirmed.runs.setLiveErr(errCouldNot)
	assert.Equal(t, http.StatusServiceUnavailable, unconfirmed.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	unresolved := newClaudeFixture(t, nil, resolvingSecret(failingResolve))
	assert.Equal(t, http.StatusServiceUnavailable, unresolved.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	launchedFinished := newClaudeFixture(t, nil)
	launchedFinished.runs.setLiveErr(errNotLive)
	assert.Equal(t, http.StatusForbidden, launchedFinished.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	launchedUnconfirmed := newClaudeFixture(t, nil)
	launchedUnconfirmed.runs.setLiveErr(errCouldNot)
	assert.Equal(t, http.StatusOK, launchedUnconfirmed.call(t, http.MethodPost, "v1/messages", claudeTestBody).status)

	for _, f := range []*claudeFixture{served, rotated, down, finished, unconfirmed, unresolved, launchedFinished, launchedUnconfirmed} {
		f.front.Close() // waits for each handler, so every log line is written
	}
	out := logs.String()
	for _, secret := range []string{claudeTestSecret, claudeTestToken, claudeTestRotated, "Bearer"} {
		assert.NotContains(t, out, secret)
	}
	// Each scenario did log, so the absences above are not vacuous.
	for _, line := range []string{
		"status=200", "claude route: blocked path", "claude route: upstream unreachable",
		"claude route: execution not live", "claude route: could not confirm execution is live",
		"failed to resolve job secret hash", "status=503", "admitting it as launched by this Worker",
	} {
		assert.Contains(t, out, line)
	}
}
