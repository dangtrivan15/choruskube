package agentapi

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type fakeVerifier struct {
	secret string
	ok     bool
	err    error
	calls  *[]uuid.UUID // run then exec of each call, when set
}

func (f fakeVerifier) VerifySecret(_ context.Context, runID, execID uuid.UUID, secret string) (bool, error) {
	if f.calls != nil {
		*f.calls = append(*f.calls, runID, execID)
	}
	if f.err != nil {
		return false, f.err
	}
	return f.ok && secret == f.secret, nil
}

type seen struct {
	method, uri, auth string
	body              []byte
}

type recorder struct {
	mu   sync.Mutex
	reqs []seen
}

func (r *recorder) handler(status int, reply string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		b, _ := io.ReadAll(req.Body)
		r.mu.Lock()
		r.reqs = append(r.reqs, seen{req.Method, req.URL.RequestURI(), req.Header.Get("Authorization"), b})
		r.mu.Unlock()
		w.WriteHeader(status)
		_, _ = io.WriteString(w, reply)
	})
}

func (r *recorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.reqs)
}

func setup(t *testing.T, v SecretVerifier, cred func() string) (*Proxy, *recorder) {
	t.Helper()
	rec := &recorder{}
	up := httptest.NewServer(rec.handler(http.StatusTeapot, "pot"))
	t.Cleanup(up.Close)
	p, err := New(Config{Upstream: up.URL, Credential: cred, Verifier: v})
	require.NoError(t, err)
	return p, rec
}

func okVerifier() SecretVerifier   { return fakeVerifier{secret: "s3cret", ok: true} }
func fixed(c string) func() string { return func() string { return c } }

func do(p *Proxy, method, target string, body io.Reader, bearer string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, target, body)
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
	w := httptest.NewRecorder()
	p.ServeHTTP(w, req)
	return w
}

func execPath(rest string) (string, string) {
	r, e := uuid.NewString(), uuid.NewString()
	return "/internal/runs/" + r + "/node-executions/" + e + "/" + rest, r + e
}

func TestProxy_ForwardsWithWorkerCredential(t *testing.T) {
	var called []uuid.UUID
	p, rec := setup(t, fakeVerifier{secret: "s3cret", ok: true, calls: &called}, fixed("worker-cred"))
	path, ids := execPath("valid-decisions")
	w := do(p, http.MethodGet, path, nil, "s3cret")
	assert.Equal(t, []uuid.UUID{uuid.MustParse(ids[:36]), uuid.MustParse(ids[36:])}, called)
	assert.Equal(t, http.StatusTeapot, w.Code)
	assert.Equal(t, "pot", w.Body.String())
	require.Equal(t, 1, rec.count())
	assert.Equal(t, path, rec.reqs[0].uri)
	assert.Equal(t, "Bearer worker-cred", rec.reqs[0].auth)
}

func TestProxy_LogsUpstreamRefusal(t *testing.T) {
	var logs bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	up := httptest.NewServer((&recorder{}).handler(http.StatusUnauthorized, "no"))
	t.Cleanup(up.Close)
	p, err := New(Config{Upstream: up.URL, Credential: fixed("worker-cred"), Verifier: okVerifier()})
	require.NoError(t, err)
	path, ids := execPath("valid-decisions")

	w := do(p, http.MethodGet, path, nil, "s3cret")

	assert.Equal(t, http.StatusUnauthorized, w.Code)
	assert.Contains(t, logs.String(), "run_id="+ids[:36])
	assert.Contains(t, logs.String(), "execution_id="+ids[36:])
	assert.NotContains(t, logs.String(), "worker-cred")
	assert.NotContains(t, logs.String(), "s3cret")
}

func TestProxy_ForwardsMethodQueryAndBody(t *testing.T) {
	p, rec := setup(t, okVerifier(), fixed("c"))
	path, _ := execPath("x")
	big := bytes.Repeat([]byte(`{"a":1}`), 1536*1024/7)

	do(p, http.MethodDelete, path, nil, "s3cret")
	do(p, http.MethodGet, path+"?a=1&b=2", nil, "s3cret")
	do(p, http.MethodPost, path, bytes.NewReader(big), "s3cret")

	require.Equal(t, 3, rec.count())
	assert.Equal(t, http.MethodDelete, rec.reqs[0].method)
	assert.Equal(t, path+"?a=1&b=2", rec.reqs[1].uri)
	assert.Equal(t, http.MethodPost, rec.reqs[2].method)
	assert.True(t, bytes.Equal(big, rec.reqs[2].body))
}

func TestProxy_ReadsCredentialPerRequest(t *testing.T) {
	creds := []string{"c1", "c2"}
	i := 0
	p, rec := setup(t, okVerifier(), func() string { c := creds[i]; i++; return c })
	path, _ := execPath("x")
	do(p, http.MethodGet, path, nil, "s3cret")
	do(p, http.MethodGet, path, nil, "s3cret")
	require.Equal(t, 2, rec.count())
	assert.Equal(t, "Bearer c1", rec.reqs[0].auth)
	assert.Equal(t, "Bearer c2", rec.reqs[1].auth)
}

func TestProxy_RefusesWrongSecret(t *testing.T) {
	p, rec := setup(t, okVerifier(), fixed("c"))
	path, _ := execPath("x")
	w := do(p, http.MethodGet, path, nil, "wrong")
	assert.Equal(t, http.StatusUnauthorized, w.Code)
	assert.Zero(t, rec.count())
}

func TestProxy_VerifierErrorIsRetryable(t *testing.T) {
	p, rec := setup(t, fakeVerifier{err: errors.New("api down")}, fixed("c"))
	path, _ := execPath("x")
	w := do(p, http.MethodGet, path, nil, "s3cret")
	assert.Equal(t, http.StatusServiceUnavailable, w.Code)
	assert.Zero(t, rec.count())
}

func TestProxy_RefusesOtherPaths(t *testing.T) {
	p, rec := setup(t, okVerifier(), fixed("c"))
	r, e, e2 := uuid.NewString(), uuid.NewString(), uuid.NewString()
	for _, path := range []string{
		"/internal/runs/" + r + "/branch-cleanup-plan",
		"/internal/foo",
		"/internal/runs/not-a-uuid/node-executions/" + e + "/x",
		"/internal/runs/" + r + "/node-executions/not-a-uuid",
		"/internal/runs/" + r + "/node-executions/" + e,
		"/internal/runs/" + r + "/node-executions/" + e + "/../" + e2 + "/x",
		"/internal/runs/" + r + "/node-executions/" + e + "/..;/" + e2 + "/x",
		"/internal/runs/" + r + "/node-executions/" + e + "/./x",
		"/internal/runs/" + r + "/node-executions/" + e + "//x",
	} {
		w := do(p, http.MethodGet, path, nil, "s3cret")
		assert.Equal(t, http.StatusNotFound, w.Code, path)
	}
	assert.Zero(t, rec.count())
}

func TestProxy_RefusesEscapedPath(t *testing.T) {
	p, rec := setup(t, okVerifier(), fixed("c"))
	path, _ := execPath("a%2Fb")
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.Header.Set("Authorization", "Bearer s3cret")
	require.NotEmpty(t, req.URL.RawPath)
	w := httptest.NewRecorder()
	p.ServeHTTP(w, req)
	assert.Equal(t, http.StatusBadRequest, w.Code)
	assert.Zero(t, rec.count())
}

func TestProxy_MissingBearer(t *testing.T) {
	p, rec := setup(t, okVerifier(), fixed("c"))
	path, _ := execPath("x")
	assert.Equal(t, http.StatusUnauthorized, do(p, http.MethodGet, path, nil, "").Code)
	assert.Zero(t, rec.count())
}

func TestProxy_UpstreamDown(t *testing.T) {
	up := httptest.NewServer(http.NotFoundHandler())
	url := up.URL
	up.Close()
	p, err := New(Config{Upstream: url, Credential: fixed("c"), Verifier: okVerifier()})
	require.NoError(t, err)
	path, _ := execPath("x")
	assert.Equal(t, http.StatusBadGateway, do(p, http.MethodGet, path, nil, "s3cret").Code)
}

func TestNew_RejectsMissingConfig(t *testing.T) {
	_, err := New(Config{Credential: fixed("c"), Verifier: okVerifier()})
	assert.Error(t, err)
	_, err = New(Config{Upstream: "http://x", Verifier: okVerifier()})
	assert.Error(t, err)
	_, err = New(Config{Upstream: "http://x", Credential: fixed("c")})
	assert.Error(t, err)
	assert.True(t, strings.HasPrefix(RoutePattern, "/internal/"))
}
