package modelproxy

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
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	testVendor     = "test"
	testSecret     = "job-secret-3f9c1e7a"
	testCredential = "run-credential-41d2"
	testRotated    = "rotated-credential-9b07"
)

// testBody is not valid UTF-8, so any re-encoding on the way through shows up.
var testBody = []byte("\x00\x01\xfe\xff{\"model\":\"m\",\"stream\":true}\r\n\x80")

var (
	errNotLive  = fmt.Errorf("%w: status completed", ErrExecutionNotLive)
	errCouldNot = errors.New("get node execution: api request failed: connection refused")
)

// testAuth is a vendor unlike any real one: the stand-in and the credential both ride in
// X-Test-Key, only /api/ is forwarded, GET ping is answered locally, and a 403 is a rejection.
type testAuth struct{}

func (testAuth) Vendor() string { return testVendor }

func (testAuth) LocalAnswer(r *http.Request, rest string) (int, bool) {
	if rest == "ping" && r.Method == http.MethodGet {
		return http.StatusNoContent, true
	}
	return 0, false
}

func (testAuth) StandIn(r *http.Request) string { return r.Header.Get("X-Test-Key") }

func (testAuth) Allows(cleanPath string) bool { return strings.HasPrefix(cleanPath, "/api/") }

func (testAuth) Authorize(out *http.Request, credential string) {
	out.Header.Del("X-Test-Key")
	out.Header.Set("X-Test-Key", credential)
}

func (testAuth) Rejected(resp *http.Response) bool { return resp.StatusCode == http.StatusForbidden }

// fakeVerifier accepts secret for exec, or fails with err when it is set.
type fakeVerifier struct {
	exec   uuid.UUID
	secret string
	err    error
}

func (v *fakeVerifier) VerifySecret(_ context.Context, _, execID uuid.UUID, secret string) (bool, error) {
	if v.err != nil {
		return false, v.err
	}
	return execID == v.exec && secret == v.secret, nil
}

type fakeRuns struct {
	runs map[uuid.UUID]uuid.UUID // execution -> run the Worker launched it for

	// ExecutionLive is called from concurrent request goroutines, so its state is locked.
	mu        sync.Mutex
	liveErr   error
	liveCalls int
	liveRun   uuid.UUID
	liveExec  uuid.UUID
}

func (f *fakeRuns) RunOf(execID uuid.UUID) (uuid.UUID, bool) {
	run, ok := f.runs[execID]
	return run, ok
}

func (f *fakeRuns) ExecutionLive(_ context.Context, runID, execID uuid.UUID) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.liveCalls++
	f.liveRun, f.liveExec = runID, execID
	return f.liveErr
}

func (f *fakeRuns) setLiveErr(err error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.liveErr = err
}

func (f *fakeRuns) liveCallCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.liveCalls
}

type fakeSource struct {
	mu         sync.Mutex
	credential string
	err        error
	calls      int
	gotRun     uuid.UUID
}

func (f *fakeSource) Credential(_ context.Context, runID uuid.UUID) (string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.gotRun = runID
	return f.credential, f.err
}

func (f *fakeSource) callCount() int {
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

// recordingUpstream stands in for the vendor: it records each request, then answers with respond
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

// fixture serves a Proxy with testAuth through a ServeMux at RoutePattern, for one execution the
// Worker launched (binding known) whose run's credential it already holds.
type fixture struct {
	run, exec   uuid.UUID
	clock       *fakeClock
	verifier    *fakeVerifier
	runs        *fakeRuns
	credentials *CredentialStore
	source      *fakeSource
	upstream    *recordingUpstream
	proxy       *Proxy
	front       *httptest.Server
}

type option func(f *fixture, cfg *Config)

// coldWorker is a restarted Worker or another replica: neither the binding nor the credential is held.
func coldWorker(f *fixture, cfg *Config) {
	unknownBinding(f, cfg)
	coldCredentials(f, cfg)
}

func unknownBinding(f *fixture, _ *Config) { f.runs.runs = nil }

func coldCredentials(f *fixture, cfg *Config) {
	f.credentials = NewCredentialStore(f.clock.Now)
	cfg.Credentials = f.credentials
}

func newFixture(t *testing.T, respond http.HandlerFunc, opts ...option) *fixture {
	t.Helper()
	f := &fixture{run: uuid.New(), exec: uuid.New(), clock: &fakeClock{t: time.Unix(1_700_000_000, 0)}}
	f.verifier = &fakeVerifier{exec: f.exec, secret: testSecret}
	f.runs = &fakeRuns{runs: map[uuid.UUID]uuid.UUID{f.exec: f.run}}
	f.credentials = NewCredentialStore(f.clock.Now)
	f.credentials.Put(f.run, testCredential)
	f.source = &fakeSource{credential: testCredential}
	f.upstream = newRecordingUpstream(t, respond)
	cfg := Config{
		Auth: testAuth{}, Verifier: f.verifier, Runs: f.runs, Credentials: f.credentials, Source: f.source,
		Upstream: f.upstream.srv.URL, Now: f.clock.Now,
	}
	for _, opt := range opts {
		opt(f, &cfg)
	}
	p, err := New(cfg)
	require.NoError(t, err)
	f.proxy = p
	mux := http.NewServeMux()
	mux.Handle(RoutePattern(testVendor), p)
	f.front = httptest.NewServer(mux)
	t.Cleanup(f.front.Close)
	return f
}

func (f *fixture) requestAs(t *testing.T, runID uuid.UUID, method, rest string, body []byte) *http.Request {
	t.Helper()
	req, err := http.NewRequest(method, BaseURL(f.front.URL, testVendor, runID, f.exec)+"/"+rest, bytes.NewReader(body))
	require.NoError(t, err)
	req.Header.Set("X-Test-Key", testSecret)
	return req
}

func (f *fixture) request(t *testing.T, method, rest string, body []byte) *http.Request {
	t.Helper()
	return f.requestAs(t, f.run, method, rest, body)
}

type response struct {
	status int
	header http.Header
	body   []byte
}

func (f *fixture) send(t *testing.T, req *http.Request) response {
	t.Helper()
	resp, err := f.front.Client().Do(req)
	require.NoError(t, err)
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return response{status: resp.StatusCode, header: resp.Header, body: body}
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

// waitFor fails the test instead of hanging when ch never closes.
func waitFor(t *testing.T, ch <-chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(10 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// rejectsCredential answers testAuth's rejection, 403, to credential and 200 to any other.
func rejectsCredential(credential string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Test-Key") == credential {
			w.WriteHeader(http.StatusForbidden)
			_, _ = io.WriteString(w, `{"error":"credential refused"}`)
			return
		}
		_, _ = io.WriteString(w, `{"ok":true}`)
	}
}

// The proxy's own code must name no vendor: what a vendor needs belongs in its UpstreamAuth.
func TestProxyIsVendorNeutral(t *testing.T) {
	files, err := filepath.Glob("*.go")
	require.NoError(t, err)
	vendorWord := regexp.MustCompile(`(?i)claude|anthropic`)
	checked := 0
	for _, name := range files {
		if strings.HasSuffix(name, "_test.go") {
			continue
		}
		src, err := os.ReadFile(name)
		require.NoError(t, err)
		assert.Falsef(t, vendorWord.Match(src), "%s names a vendor: %q", name, vendorWord.Find(src))
		checked++
	}
	assert.Positive(t, checked)
}

func TestRoutePattern_andBaseURL_agree(t *testing.T) {
	run, exec := uuid.New(), uuid.New()
	assert.Equal(t, "/api/v1/model/acme/{run}/{exec}/{rest...}", RoutePattern("acme"))
	assert.Equal(t, "http://worker:9090/api/v1/model/acme/"+run.String()+"/"+exec.String(),
		BaseURL("http://worker:9090/", "acme", run, exec))

	var gotRun, gotExec, gotRest string
	mux := http.NewServeMux()
	mux.HandleFunc(RoutePattern("acme"), func(_ http.ResponseWriter, r *http.Request) {
		gotRun, gotExec, gotRest = r.PathValue("run"), r.PathValue("exec"), r.PathValue("rest")
	})
	mux.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, BaseURL("", "acme", run, exec)+"/v1/messages", nil))
	assert.Equal(t, []string{run.String(), exec.String(), "v1/messages"}, []string{gotRun, gotExec, gotRest})
}

func TestNew_missingDependency_isAnError(t *testing.T) {
	full := func() Config {
		return Config{
			Auth: testAuth{}, Verifier: &fakeVerifier{}, Runs: &fakeRuns{}, Credentials: NewCredentialStore(time.Now),
			Upstream: "https://upstream.example.test",
		}
	}
	_, err := New(full())
	require.NoError(t, err)
	for name, drop := range map[string]func(*Config){
		"auth":        func(c *Config) { c.Auth = nil },
		"verifier":    func(c *Config) { c.Verifier = nil },
		"runs":        func(c *Config) { c.Runs = nil },
		"credentials": func(c *Config) { c.Credentials = nil },
	} {
		cfg := full()
		drop(&cfg)
		_, err := New(cfg)
		assert.Error(t, err, name)
	}
}

func TestNew_unusableUpstream_isAnError(t *testing.T) {
	for _, upstream := range []string{"", "upstream.example.test", "://nope", "ftp://upstream.example.test"} {
		_, err := New(Config{
			Auth: testAuth{}, Verifier: &fakeVerifier{}, Runs: &fakeRuns{}, Credentials: NewCredentialStore(time.Now),
			Upstream: upstream,
		})
		assert.Error(t, err, upstream)
	}
}

func TestProxy_localAnswer_needsNoStandIn_neverReachesUpstream(t *testing.T) {
	f := newFixture(t, nil)

	req := f.request(t, http.MethodGet, "ping", nil)
	req.Header.Del("X-Test-Key")
	got := f.send(t, req)
	assert.Equal(t, http.StatusNoContent, got.status)
	assert.Empty(t, got.body)

	// Only what the adapter answers is local: the same path with another method needs a stand-in.
	req = f.request(t, http.MethodPost, "ping", nil)
	req.Header.Del("X-Test-Key")
	assert.Equal(t, http.StatusUnauthorized, f.send(t, req).status)

	assert.Empty(t, f.upstream.requests())
	assert.Zero(t, f.runs.liveCallCount())
}

// The adapter alone says where the stand-in is: a correct secret anywhere else is no stand-in.
func TestProxy_missingOrWrongStandIn_401(t *testing.T) {
	f := newFixture(t, nil)

	wrong := f.request(t, http.MethodPost, "api/messages", testBody)
	wrong.Header.Set("X-Test-Key", "not-the-secret")
	got := f.send(t, wrong)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))

	elsewhere := f.request(t, http.MethodPost, "api/messages", testBody)
	elsewhere.Header.Del("X-Test-Key")
	elsewhere.Header.Set("Authorization", "Bearer "+testSecret)
	got = f.send(t, elsewhere)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))

	assert.Empty(t, f.upstream.requests())
	assert.Zero(t, f.runs.liveCallCount())
	assert.Zero(t, f.source.callCount())
}

func TestProxy_badRunOrExecutionID_400(t *testing.T) {
	f := newFixture(t, nil)

	for _, p := range []string{
		"/api/v1/model/test/not-a-uuid/" + f.exec.String() + "/api/messages",
		"/api/v1/model/test/" + f.run.String() + "/not-a-uuid/api/messages",
	} {
		req, err := http.NewRequest(http.MethodPost, f.front.URL+p, bytes.NewReader(testBody))
		require.NoError(t, err)
		req.Header.Set("X-Test-Key", testSecret)
		assert.Equal(t, http.StatusBadRequest, f.send(t, req).status, p)
	}
	assert.Empty(t, f.upstream.requests())
}

// A verifier that could not check is retryable; one that checked and found another secret is not.
func TestProxy_verifierCouldNotCheck_503_mismatch_401(t *testing.T) {
	f := newFixture(t, nil)
	f.verifier.err = errors.New("resolve job secret hash: the server is currently unable to handle the request")

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.JSONEq(t, `{"error":"could not verify the execution's secret"}`, string(got.body))
	assert.Zero(t, f.runs.liveCallCount())
	assert.Empty(t, f.upstream.requests())

	mismatch := newFixture(t, nil)
	mismatch.verifier.secret = "another-execution-secret"
	got = mismatch.call(t, http.MethodPost, "api/messages", testBody)
	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.JSONEq(t, `{"error":"unauthorized"}`, string(got.body))
	assert.Empty(t, mismatch.upstream.requests())
}

// A valid secret proves the execution, not the run in the path: without this a pod could name
// another run and be served with that run's credential.
func TestProxy_executionOfAnotherRun_403(t *testing.T) {
	f := newFixture(t, nil)

	got := f.send(t, f.requestAs(t, uuid.New(), http.MethodPost, "api/messages", testBody))

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution does not belong to this run"}`, string(got.body))
	assert.Zero(t, f.runs.liveCallCount(), "a known binding is final; the API must not be asked to overrule it")
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestProxy_finishedExecution_403(t *testing.T) {
	f := newFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(errNotLive)

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestProxy_apiRefusesTheExecution_403(t *testing.T) {
	f := newFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(fmt.Errorf("%w: get node execution: api error 404: not found", ErrExecutionNotLive))

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

// A restarted Worker that cannot reach the API must not fail a live agent: 503 is retried by the
// client, and the failure is not cached, so the next attempt asks again.
func TestProxy_unknownExecution_apiUnreachable_503(t *testing.T) {
	f := newFixture(t, nil, unknownBinding)
	f.runs.setLiveErr(errCouldNot)

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusServiceUnavailable, got.status)
	assert.JSONEq(t, `{"error":"could not confirm the execution is running"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())

	f.runs.setLiveErr(nil)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// An execution that ends without calling back (heartbeat timeout, deadline delete, cancel, crash)
// stays in the launching Worker's memory; its secret must still stop working.
func TestProxy_launchedButFinishedWithoutCallback_403(t *testing.T) {
	f := newFixture(t, nil)
	f.runs.setLiveErr(errNotLive)

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"execution is not running"}`, string(got.body))
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Zero(t, f.source.callCount())
	assert.Empty(t, f.upstream.requests())
}

func TestProxy_launchedExecution_isReconfirmedEveryMinute(t *testing.T) {
	f := newFixture(t, nil)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, f.run, f.runs.liveRun)
	assert.Equal(t, f.exec, f.runs.liveExec)

	f.clock.Advance(61 * time.Second)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// The Worker that launched an execution and has not seen it complete keeps its agents working
// through an API outage, but never records that as an API-confirmed liveness.
func TestProxy_launchedExecution_apiUnreachable_isAdmitted(t *testing.T) {
	f := newFixture(t, nil)
	f.runs.setLiveErr(errCouldNot)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)

	assert.Equal(t, 2, f.runs.liveCallCount(), "an unconfirmed admission must not be cached")
	assert.Len(t, f.upstream.requests(), 2)

	f.runs.setLiveErr(errNotLive)
	assert.Equal(t, http.StatusForbidden, f.call(t, http.MethodPost, "api/messages", testBody).status,
		"once the API answers, its answer wins")
}

func TestProxy_liveExecutionConfirmedByAPI_isCachedForAMinute(t *testing.T) {
	f := newFixture(t, nil, unknownBinding)

	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, f.run, f.runs.liveRun)
	assert.Equal(t, f.exec, f.runs.liveExec)

	f.clock.Advance(61 * time.Second)
	assert.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)
	assert.Equal(t, 2, f.runs.liveCallCount())
}

// The cached liveness confirms an execution in one run; the same secret naming another run must
// still be checked, or the cache would hand that run's credential to this pod.
func TestProxy_cachedLiveness_doesNotAdmitAnotherRun(t *testing.T) {
	f := newFixture(t, nil, unknownBinding)
	require.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)

	f.runs.setLiveErr(errNotLive)
	got := f.send(t, f.requestAs(t, uuid.New(), http.MethodPost, "api/messages", testBody))

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.Equal(t, 2, f.runs.liveCallCount())
	assert.Len(t, f.upstream.requests(), 1)
}

// The adapter alone says which paths go upstream: one that another vendor would forward is refused.
func TestProxy_pathTheAdapterRefuses_403_andLoggedWithItsVendor(t *testing.T) {
	logs := captureLogs(t)
	f := newFixture(t, nil)

	got := f.call(t, http.MethodPost, "v1/messages", testBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"path not allowed"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())
	f.front.Close() // waits for the handler, so its logging is done
	out := logs.String()
	assert.Contains(t, out, `msg="model proxy: blocked path" vendor=test`)
	assert.Contains(t, out, `msg="model proxy" vendor=test`)
	assert.NotContains(t, out, testSecret)
}

func TestProxy_dotSegments_403(t *testing.T) {
	f := newFixture(t, nil)

	for _, rest := range []string{"api/../other/x", "api/%2e%2e/other/x"} {
		assert.Equal(t, http.StatusForbidden, f.call(t, http.MethodPost, rest, testBody).status, rest)
	}
	for _, rest := range []string{"api/../other/x", "api/./messages", "api//messages"} {
		req := httptest.NewRequest(http.MethodPost, "/model", bytes.NewReader(testBody))
		req.SetPathValue("run", f.run.String())
		req.SetPathValue("exec", f.exec.String())
		req.SetPathValue("rest", rest)
		req.Header.Set("X-Test-Key", testSecret)
		w := httptest.NewRecorder()
		f.proxy.ServeHTTP(w, req)
		assert.Equal(t, http.StatusForbidden, w.Code, rest)
		assert.JSONEq(t, `{"error":"path not allowed"}`, w.Body.String(), rest)
	}
	assert.Empty(t, f.upstream.requests())
}

// Only what the adapter's Authorize changes differs upstream; the proxy itself knows no credential
// header, so ones another vendor would strip pass through.
func TestProxy_forwardsWithOnlyTheAdapterCredentialChanged(t *testing.T) {
	f := newFixture(t, nil)
	sent := map[string]string{
		"authorization": "Bearer client-value",
		"x-api-key":     "client-key",
		"x-vendor-beta": "a,b",
		"content-type":  "application/json",
	}
	req := f.request(t, http.MethodPost, "api/messages?beta=true&x=1&x=2", testBody)
	for k, v := range sent {
		req.Header.Set(k, v)
	}

	got := f.send(t, req)

	require.Equal(t, http.StatusOK, got.status)
	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	up := reqs[0]
	assert.Equal(t, http.MethodPost, up.method)
	assert.Equal(t, "/api/messages", up.path)
	assert.Equal(t, "beta=true&x=1&x=2", up.rawQuery)
	assert.Equal(t, testBody, up.body)
	for k, v := range sent {
		assert.Equal(t, []string{v}, up.header.Values(k), k)
	}
	assert.Equal(t, []string{testCredential}, up.header.Values("X-Test-Key"))
	upstreamURL, err := url.Parse(f.upstream.srv.URL)
	require.NoError(t, err)
	assert.Equal(t, upstreamURL.Host, up.host)
	for _, h := range []string{"Forwarded", "X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto"} {
		assert.Empty(t, up.header.Values(h), h)
	}
}

func TestProxy_upstreamPathPrefixIsKept(t *testing.T) {
	f := newFixture(t, nil, func(f *fixture, cfg *Config) {
		cfg.Upstream = f.upstream.srv.URL + "/vendor/"
	})

	require.Equal(t, http.StatusOK, f.call(t, http.MethodPost, "api/messages", testBody).status)

	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	assert.Equal(t, "/vendor/api/messages", reqs[0].path)
}

func TestProxy_streamsEachEventBeforeTheNext(t *testing.T) {
	release := make(chan struct{})
	var once sync.Once
	releaseUpstream := func() { once.Do(func() { close(release) }) }
	f := newFixture(t, func(w http.ResponseWriter, _ *http.Request) {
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
	resp, err := f.front.Client().Do(f.request(t, http.MethodPost, "api/messages", testBody).WithContext(ctx))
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

func TestProxy_passesUpstreamErrorsThrough(t *testing.T) {
	const rateLimited = `{"error":"slow down"}`
	const overloaded = `{"error":"overloaded"}`
	f := newFixture(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/rate-limited":
			w.Header().Set("retry-after", "17")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = io.WriteString(w, rateLimited)
		case "/api/overloaded":
			w.WriteHeader(529)
			_, _ = io.WriteString(w, overloaded)
		}
	})

	got := f.call(t, http.MethodPost, "api/rate-limited", testBody)
	assert.Equal(t, http.StatusTooManyRequests, got.status)
	assert.Equal(t, "17", got.header.Get("Retry-After"))
	assert.Equal(t, rateLimited, string(got.body))

	got = f.call(t, http.MethodPost, "api/overloaded", testBody)
	assert.Equal(t, 529, got.status)
	assert.Equal(t, overloaded, string(got.body))
}

func TestProxy_rejected_reResolvesOnce_retriesWithTheNewCredential(t *testing.T) {
	f := newFixture(t, rejectsCredential(testCredential), func(f *fixture, _ *Config) {
		f.source.credential = testRotated
	})

	got := f.call(t, http.MethodPost, "api/messages?beta=true", testBody)

	assert.Equal(t, http.StatusOK, got.status)
	assert.JSONEq(t, `{"ok":true}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	assert.Equal(t, f.run, f.source.gotRun)
	reqs := f.upstream.requests()
	require.Len(t, reqs, 2)
	assert.Equal(t, testBody, reqs[0].body)
	assert.Equal(t, reqs[0].body, reqs[1].body, "the replay must resend the first attempt's body byte for byte")
	assert.Equal(t, []string{testCredential}, reqs[0].header.Values("X-Test-Key"))
	assert.Equal(t, []string{testRotated}, reqs[1].header.Values("X-Test-Key"))
	assert.Equal(t, reqs[0].path, reqs[1].path)
	assert.Equal(t, reqs[0].rawQuery, reqs[1].rawQuery)
	held, ok := f.credentials.Get(f.run)
	assert.True(t, ok)
	assert.Equal(t, testRotated, held, "later calls must use the rotated credential without another rejection")
}

func TestProxy_rejected_sameCredentialAfterReResolve_passesTheRejectionThrough(t *testing.T) {
	f := newFixture(t, rejectsCredential(testCredential))

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusForbidden, got.status)
	assert.JSONEq(t, `{"error":"credential refused"}`, string(got.body))
	assert.Equal(t, 1, f.source.callCount())
	assert.Len(t, f.upstream.requests(), 1)
}

// A status another vendor uses for a refused credential is just an answer to this one.
func TestProxy_onlyTheAdapterDecidesARejection(t *testing.T) {
	f := newFixture(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = io.WriteString(w, `{"error":"not a rejection here"}`)
	}, func(f *fixture, _ *Config) { f.source.credential = testRotated })

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusUnauthorized, got.status)
	assert.Zero(t, f.source.callCount())
	assert.Len(t, f.upstream.requests(), 1)
}

func TestProxy_clientCancel_cancelsUpstream(t *testing.T) {
	logs := captureLogs(t)
	started := make(chan struct{})
	canceled := make(chan struct{})
	giveUp := make(chan struct{})
	f := newFixture(t, func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		select {
		case <-r.Context().Done():
			close(canceled)
		case <-giveUp:
		}
	})
	t.Cleanup(func() { close(giveUp) }) // before the servers close, which wait for the upstream handler

	ctx, cancel := context.WithCancel(context.Background())
	req := f.request(t, http.MethodPost, "api/messages", testBody).WithContext(ctx)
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

// writeTracker records whether anything at all was written to the client.
type writeTracker struct {
	header http.Header
	wrote  bool
}

func (w *writeTracker) Header() http.Header { return w.header }

func (w *writeTracker) Write(b []byte) (int, error) {
	w.wrote = true
	return len(b), nil
}

func (w *writeTracker) WriteHeader(int) { w.wrote = true }

// An unreachable upstream is the proxy's own 502; a client already gone gets nothing written and
// leaves no unreachable warning, since it is not an upstream failure.
func TestProxy_upstreamUnreachable_502_unlessTheClientIsGone(t *testing.T) {
	logs := captureLogs(t)
	gone := httptest.NewServer(http.NotFoundHandler())
	gone.Close()
	f := newFixture(t, nil, func(_ *fixture, cfg *Config) { cfg.Upstream = gone.URL })

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusBadGateway, got.status)
	assert.JSONEq(t, `{"error":"upstream unreachable"}`, string(got.body))
	f.front.Close() // waits for the handler, so its logging is done
	assert.Equal(t, 1, strings.Count(logs.String(), `msg="model proxy: upstream unreachable" vendor=test`))

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/model", bytes.NewReader(testBody))
	req.SetPathValue("run", f.run.String())
	req.SetPathValue("exec", f.exec.String())
	req.SetPathValue("rest", "api/messages")
	req.Header.Set("X-Test-Key", testSecret)
	w := &writeTracker{header: http.Header{}}

	f.proxy.ServeHTTP(w, req)

	assert.False(t, w.wrote, "nothing may be written for a client that has gone")
	assert.Equal(t, 1, strings.Count(logs.String(), "upstream unreachable"))
}

// A Worker that did not launch the execution holds nothing for it, after a restart or as a second
// replica: the api-server must confirm the execution and the source supply the credential.
func TestProxy_coldWorker_liveExecution_isServed(t *testing.T) {
	f := newFixture(t, nil, coldWorker)

	got := f.call(t, http.MethodPost, "api/messages", testBody)

	assert.Equal(t, http.StatusOK, got.status)
	assert.Equal(t, 1, f.runs.liveCallCount())
	assert.Equal(t, 1, f.source.callCount())
	assert.Equal(t, f.run, f.source.gotRun)
	reqs := f.upstream.requests()
	require.Len(t, reqs, 1)
	assert.Equal(t, []string{testCredential}, reqs[0].header.Values("X-Test-Key"))
	held, ok := f.credentials.Get(f.run)
	assert.True(t, ok)
	assert.Equal(t, testCredential, held)
}

// The root session and several repo sessions call at once on a cold Worker; none may fail while
// the run's credential is first re-resolved.
func TestProxy_coldCache_concurrentCallers(t *testing.T) {
	const callers = 20
	f := newFixture(t, nil, coldWorker)
	reqs := make([]*http.Request, callers)
	for i := range reqs {
		reqs[i] = f.request(t, http.MethodPost, "api/messages", testBody)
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

func TestProxy_bodyOverCap_413_upstreamUntouched(t *testing.T) {
	f := newFixture(t, nil)

	got := f.call(t, http.MethodPost, "api/messages", make([]byte, maxRequestBody+1))

	assert.Equal(t, http.StatusRequestEntityTooLarge, got.status)
	assert.JSONEq(t, `{"error":"request body too large"}`, string(got.body))
	assert.Empty(t, f.upstream.requests())
}

func TestProxy_noSource_coldCache_503(t *testing.T) {
	for name, source := range map[string]CredentialSource{
		"nil":          nil,
		"nil function": CredentialSourceFunc(nil),
	} {
		f := newFixture(t, nil, coldCredentials, func(_ *fixture, cfg *Config) { cfg.Source = source })

		got := f.call(t, http.MethodPost, "api/messages", testBody)

		assert.Equal(t, http.StatusServiceUnavailable, got.status, name)
		assert.JSONEq(t, `{"error":"no credential for this run"}`, string(got.body), name)
		assert.Empty(t, f.upstream.requests(), name)
	}
}

func TestCredentialSourceFunc_callsTheFunction(t *testing.T) {
	run := uuid.New()
	var gotRun uuid.UUID
	src := CredentialSourceFunc(func(_ context.Context, runID uuid.UUID) (string, error) {
		gotRun = runID
		return testCredential, nil
	})

	got, err := src.Credential(context.Background(), run)

	require.NoError(t, err)
	assert.Equal(t, testCredential, got)
	assert.Equal(t, run, gotRun)
}
