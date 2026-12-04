package anthropic_test

import (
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

	"github.com/dangtrivan15/choruskube/worker/anthropic"
	"github.com/dangtrivan15/choruskube/worker/modelproxy"
)

// Auth satisfies the proxy's port structurally; package anthropic itself never imports modelproxy.
var _ modelproxy.UpstreamAuth = anthropic.Auth{}

const (
	testSecret  = "job-secret-3f9c1e7a"
	testToken   = "sk-ant-oat01-run-token-41d2"
	testRotated = "sk-ant-oat01-rotated-token-9b07"
)

// testBody is not valid UTF-8, so any re-encoding on the way through shows up.
var testBody = []byte("\x00\x01\xfe\xff{\"model\":\"m\",\"stream\":true}\r\n\x80")

var (
	errNotLive  = fmt.Errorf("%w: status completed", modelproxy.ErrExecutionNotLive)
	errCouldNot = errors.New("get node execution: api request failed: connection refused")
)

type fakeVerifier struct {
	exec uuid.UUID
	err  error
}

func (v *fakeVerifier) VerifySecret(_ context.Context, _, execID uuid.UUID, secret string) (bool, error) {
	if v.err != nil {
		return false, v.err
	}
	return execID == v.exec && secret == testSecret, nil
}

type fakeRuns struct {
	runs map[uuid.UUID]uuid.UUID

	mu      sync.Mutex
	liveErr error
}

func (f *fakeRuns) RunOf(execID uuid.UUID) (uuid.UUID, bool) {
	run, ok := f.runs[execID]
	return run, ok
}

func (f *fakeRuns) ExecutionLive(context.Context, uuid.UUID, uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.liveErr
}

type fakeSource struct {
	mu    sync.Mutex
	token string
	calls int
}

func (f *fakeSource) Credential(context.Context, uuid.UUID) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	return f.token, nil
}

func (f *fakeSource) callCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.calls
}

type upstreamRequest struct {
	method, path, rawQuery, host string
	header                       http.Header
	body                         []byte
}

// fixture serves the model proxy with Auth at Anthropic's real route, for one execution the
// Worker launched whose run's token it already holds; upstream answers with respond, or 200.
type fixture struct {
	run, exec uuid.UUID
	runs      *fakeRuns
	verifier  *fakeVerifier
	tokens    *modelproxy.CredentialStore
	source    *fakeSource
	proxy     *modelproxy.Proxy
	front     *httptest.Server
	upstream  *httptest.Server

	mu  sync.Mutex
	got []upstreamRequest
}

func newFixture(t *testing.T, respond http.HandlerFunc, opts ...func(*fixture, *modelproxy.Config)) *fixture {
	t.Helper()
	f := &fixture{run: uuid.New(), exec: uuid.New()}
	f.runs = &fakeRuns{runs: map[uuid.UUID]uuid.UUID{f.exec: f.run}}
	f.verifier = &fakeVerifier{exec: f.exec}
	f.tokens = modelproxy.NewCredentialStore(time.Now)
	f.tokens.Put(f.run, testToken)
	f.source = &fakeSource{token: testToken}
	f.upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.got = append(f.got, upstreamRequest{
			method: r.Method, path: r.URL.Path, rawQuery: r.URL.RawQuery, host: r.Host,
			header: r.Header.Clone(), body: body,
		})
		f.mu.Unlock()
		if respond == nil {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"ok":true}`)
			return
		}
		respond(w, r)
	}))
	t.Cleanup(f.upstream.Close)
	cfg := modelproxy.Config{
		Auth: anthropic.Auth{}, Verifier: f.verifier, Runs: f.runs, Credentials: f.tokens, Source: f.source,
		Upstream: f.upstream.URL,
	}
	for _, opt := range opts {
		opt(f, &cfg)
	}
	p, err := modelproxy.New(cfg)
	require.NoError(t, err)
	f.proxy = p
	mux := http.NewServeMux()
	mux.Handle(modelproxy.RoutePattern(anthropic.Vendor), p)
	f.front = httptest.NewServer(mux)
	t.Cleanup(f.front.Close)
	return f
}

func (f *fixture) requests() []upstreamRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]upstreamRequest(nil), f.got...)
}

func (f *fixture) request(t *testing.T, method, rest string, body []byte) *http.Request {
	t.Helper()
	req, err := http.NewRequest(method, modelproxy.BaseURL(f.front.URL, anthropic.Vendor, f.run, f.exec)+"/"+rest, bytes.NewReader(body))
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+testSecret)
	return req
}

type response struct {
	status int
	body   []byte
}

func (f *fixture) send(t *testing.T, req *http.Request) response {
	t.Helper()
	resp, err := f.front.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return response{status: resp.StatusCode, body: body}
}

func (f *fixture) call(t *testing.T, method, rest string, body []byte) response {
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

func rotatedSource(f *fixture, _ *modelproxy.Config) { f.source.token = testRotated }

func TestAnthropicProxy_apiHello_isAnsweredLocallyWithoutAuth(t *testing.T) {
	f := newFixture(t, nil)

	for _, method := range []string{http.MethodHead, http.MethodGet} {
		req := f.request(t, method, "api/hello", nil)
		req.Header.Del("Authorization")
		got := f.send(t, req)
		assert.Equal(t, http.StatusOK, got.status, method)
		assert.Empty(t, got.body, method)
	}
	assert.Empty(t, f.requests())
}

func TestAnthropicProxy_wrongSecret_401_missingBearer_401(t *testing.T) {
	f := newFixture(t, nil)

	wrong := f.request(t, http.MethodPost, "v1/messages", testBody)
	wrong.Header.Set("Authorization", "Bearer not-the-secret")
	got := f.send(t, wrong)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))

	missing := f.request(t, http.MethodPost, "v1/messages", testBody)
	missing.Header.Del("Authorization")
	assert.Equal(t, http.StatusUnauthorized, f.send(t, missing).status)

	assert.Empty(t, f.requests())
	assert.Zero(t, f.source.callCount())
}

func TestAnthropicProxy_pathOutsideV1_403_andLoggedWithoutHeaders(t *testing.T) {
	logs := captureLogs(t)
	f := newFixture(t, nil)

	got := f.call(t, http.MethodGet, "oauth/profile", nil)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"path not allowed"}`, string(got.body))
	assert.Empty(t, f.requests())
	out := logs.String()
	assert.Contains(t, out, `msg="model proxy: blocked path" vendor=anthropic`)
	assert.Contains(t, out, "path=/oauth/profile")
	assert.NotContains(t, out, "Bearer")
	assert.NotContains(t, out, testSecret)
}

func TestAnthropicProxy_dotSegments_403(t *testing.T) {
	f := newFixture(t, nil)

	for _, rest := range []string{"v1/../oauth/x", "v1/%2e%2e/oauth/x"} {
		assert.Equal(t, http.StatusForbidden, f.call(t, http.MethodPost, rest, testBody).status, rest)
	}

	// ServeMux redirects a literal ".." or "//" but hands the encoded form above to the handler as
	// "..", so the proxy's own rule is what holds: any path that cleaning would change is refused.
	for _, rest := range []string{"v1/../oauth/x", "v1/./messages", "v1//messages"} {
		req := httptest.NewRequest(http.MethodPost, "/model", bytes.NewReader(testBody))
		req.SetPathValue("run", f.run.String())
		req.SetPathValue("exec", f.exec.String())
		req.SetPathValue("rest", rest)
		req.Header.Set("Authorization", "Bearer "+testSecret)
		w := httptest.NewRecorder()
		f.proxy.ServeHTTP(w, req)
		assert.Equal(t, http.StatusForbidden, w.Code, rest)
		assert.JSONEq(t, `{"error":"path not allowed"}`, w.Body.String(), rest)
	}

	assert.Empty(t, f.requests())
}

func TestAnthropicProxy_forwardsByteForByte(t *testing.T) {
	f := newFixture(t, nil)
	sent := map[string]string{
		"anthropic-beta":    "a,oauth-2025-04-20,b",
		"anthropic-version": "2023-06-01",
		"user-agent":        "claude-cli/2.1.280 (external, cli)",
		"x-app":             "cli",
		"content-type":      "application/json",
	}
	req := f.request(t, http.MethodPost, "v1/messages?beta=true&x=1&x=2", testBody)
	for k, v := range sent {
		req.Header.Set(k, v)
	}
	req.Header.Set("x-api-key", "k")

	got := f.send(t, req)

	require.Equal(t, http.StatusOK, got.status)
	assert.JSONEq(t, `{"ok":true}`, string(got.body))
	reqs := f.requests()
	require.Len(t, reqs, 1)
	up := reqs[0]
	assert.Equal(t, http.MethodPost, up.method)
	assert.Equal(t, "/v1/messages", up.path)
	assert.Equal(t, "beta=true&x=1&x=2", up.rawQuery)
	assert.Equal(t, testBody, up.body)
	for k, v := range sent {
		assert.Equal(t, []string{v}, up.header.Values(k), k)
	}
	assert.Equal(t, []string{"Bearer " + testToken}, up.header.Values("Authorization"))
	assert.Empty(t, up.header.Values("X-Api-Key"))
	upstreamURL, err := url.Parse(f.upstream.URL)
	require.NoError(t, err)
	assert.Equal(t, upstreamURL.Host, up.host)
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
		assert.Empty(t, up.header.Values(h), h)
	}
}

func TestAnthropicProxy_401_reResolvesOnce_retriesWithTheNewToken(t *testing.T) {
	f := newFixture(t, rejectsToken(testToken), rotatedSource)

	got := f.call(t, http.MethodPost, "v1/messages?beta=true", testBody)

	assert.Equal(t, http.StatusOK, got.status)
	assert.JSONEq(t, `{"ok":true}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	reqs := f.requests()
	require.Len(t, reqs, 2)
	assert.Equal(t, testBody, reqs[0].body)
	assert.Equal(t, reqs[0].body, reqs[1].body, "the replay must resend the first attempt's body byte for byte")
	assert.Equal(t, []string{"Bearer " + testToken}, reqs[0].header.Values("Authorization"))
	assert.Equal(t, []string{"Bearer " + testRotated}, reqs[1].header.Values("Authorization"))
	assert.Empty(t, reqs[1].header.Values("X-Api-Key"))
	assert.Equal(t, reqs[0].path, reqs[1].path)
	assert.Equal(t, reqs[0].rawQuery, reqs[1].rawQuery)
	held, ok := f.tokens.Get(f.run)
	assert.True(t, ok)
	assert.Equal(t, testRotated, held, "later calls must use the rotated token without another 401")
}

func TestAnthropicProxy_401_sameTokenAfterReResolve_passesThe401Through(t *testing.T) {
	f := newFixture(t, rejectsToken(testToken))

	got := f.call(t, http.MethodPost, "v1/messages", testBody)

	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"type":"error","error":{"type":"authentication_error"}}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	assert.Len(t, f.requests(), 1)
}

func TestAnthropicProxy_neverLogsTokenOrSecret(t *testing.T) {
	logs := captureLogs(t)

	served := newFixture(t, nil)
	assert.Equal(t, http.StatusOK, served.call(t, http.MethodPost, "v1/messages", testBody).status)
	assert.Equal(t, http.StatusForbidden, served.call(t, http.MethodGet, "oauth/profile", nil).status)

	rotated := newFixture(t, rejectsToken(testToken), rotatedSource)
	assert.Equal(t, http.StatusOK, rotated.call(t, http.MethodPost, "v1/messages", testBody).status)

	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	down := newFixture(t, nil, func(_ *fixture, cfg *modelproxy.Config) { cfg.Upstream = gone.URL })
	assert.Equal(t, http.StatusBadGateway, down.call(t, http.MethodPost, "v1/messages", testBody).status)

	finished := newFixture(t, nil, func(f *fixture, _ *modelproxy.Config) { f.runs.runs, f.runs.liveErr = nil, errNotLive })
	assert.Equal(t, http.StatusForbidden, finished.call(t, http.MethodPost, "v1/messages", testBody).status)

	unconfirmed := newFixture(t, nil, func(f *fixture, _ *modelproxy.Config) { f.runs.runs, f.runs.liveErr = nil, errCouldNot })
	assert.Equal(t, http.StatusServiceUnavailable, unconfirmed.call(t, http.MethodPost, "v1/messages", testBody).status)

	unresolved := newFixture(t, nil, func(f *fixture, _ *modelproxy.Config) {
		f.verifier.err = errors.New("resolve job secret hash: list secrets: unavailable")
	})
	assert.Equal(t, http.StatusServiceUnavailable, unresolved.call(t, http.MethodPost, "v1/messages", testBody).status)

	launchedFinished := newFixture(t, nil, func(f *fixture, _ *modelproxy.Config) { f.runs.liveErr = errNotLive })
	assert.Equal(t, http.StatusForbidden, launchedFinished.call(t, http.MethodPost, "v1/messages", testBody).status)

	launchedUnconfirmed := newFixture(t, nil, func(f *fixture, _ *modelproxy.Config) { f.runs.liveErr = errCouldNot })
	assert.Equal(t, http.StatusOK, launchedUnconfirmed.call(t, http.MethodPost, "v1/messages", testBody).status)

	for _, f := range []*fixture{served, rotated, down, finished, unconfirmed, unresolved, launchedFinished, launchedUnconfirmed} {
		f.front.Close() // waits for each handler, so every log line is written
	}
	out := logs.String()
	for _, secret := range []string{testSecret, testToken, testRotated, "Bearer"} {
		assert.NotContains(t, out, secret)
	}
	// Each scenario did log, so the absences above are not vacuous. The secret verifier's own log
	// line is checked with it, in package callback.
	for _, line := range []string{
		"status=200", "model proxy: blocked path", "model proxy: upstream unreachable",
		"model proxy: execution not live", "model proxy: could not confirm execution is live",
		"status=503", "admitting it as launched by this Worker", "vendor=anthropic",
	} {
		assert.Contains(t, out, line)
	}
}
