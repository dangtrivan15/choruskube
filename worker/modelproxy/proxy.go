// Package modelproxy is the Worker's credential-injecting reverse proxy for agents' model calls. A
// pod presents its execution's secret as a stand-in and the proxy forwards the call with the run's
// real credential, which never enters the pod. Each vendor plugs in through UpstreamAuth.
package modelproxy

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// maxRequestBody caps the request body the proxy buffers to replay after a rejected credential.
const maxRequestBody = 32 << 20

// liveTTL is how long an API-confirmed liveness is trusted. A finished execution's secret keeps
// working for up to this long, so raising it widens that window.
const liveTTL = 60 * time.Second

// routePrefix is shared by RoutePattern and BaseURL: the mux and the pod's base URL must agree.
const routePrefix = "/api/v1/model/"

// UpstreamAuth is what a vendor adds: how the pod presents its stand-in, which calls go upstream,
// how the real credential rides on a request, and how upstream says it refused that credential.
type UpstreamAuth interface {
	// Vendor names the vendor in the route segment and the log attribute.
	Vendor() string
	// LocalAnswer returns the status of a call answered without authentication or upstream.
	LocalAnswer(r *http.Request, rest string) (int, bool)
	// StandIn returns the credential the pod presented, "" for none.
	StandIn(r *http.Request) string
	// Allows reports whether a cleaned upstream path may be forwarded.
	Allows(cleanPath string) bool
	// Authorize must remove every credential the client sent before attaching the real one:
	// anything it leaves reaches upstream.
	Authorize(out *http.Request, credential string)
	// Rejected reports whether upstream refused the credential, so it is re-resolved and the call
	// retried once.
	Rejected(resp *http.Response) bool
}

// CredentialSource re-resolves a run's credential for a Worker that does not hold it.
type CredentialSource interface {
	Credential(ctx context.Context, runID uuid.UUID) (string, error)
}

// CredentialSourceFunc adapts a function to CredentialSource.
type CredentialSourceFunc func(ctx context.Context, runID uuid.UUID) (string, error)

// Credential calls f.
func (f CredentialSourceFunc) Credential(ctx context.Context, runID uuid.UUID) (string, error) {
	return f(ctx, runID)
}

// SecretVerifier checks a stand-in against the execution's secret. An error means it could not
// check, which the proxy answers with a retryable 503; false is a wrong secret, a 401.
type SecretVerifier interface {
	VerifySecret(ctx context.Context, runID, execID uuid.UUID, secret string) (bool, error)
}

// Config is what New builds a Proxy from.
type Config struct {
	Auth        UpstreamAuth
	Verifier    SecretVerifier
	Runs        LiveExecutions
	Credentials *CredentialStore
	Source      CredentialSource  // nil: a cold Worker answers 503 instead of re-resolving
	Upstream    string            // the vendor's API root
	Transport   http.RoundTripper // nil: http.DefaultTransport
	Now         func() time.Time  // nil: time.Now
}

// Proxy serves RoutePattern(vendor): an agent pod calling its model vendor with its execution's
// secret as a stand-in, forwarded with the run's real credential, which never enters the pod.
type Proxy struct {
	auth        UpstreamAuth
	vendor      string
	verifier    SecretVerifier
	runs        LiveExecutions
	credentials *CredentialStore
	source      CredentialSource
	now         func() time.Time
	upstream    *url.URL
	proxy       *httputil.ReverseProxy

	liveMu sync.Mutex
	live   map[liveKey]time.Time // when the API last confirmed exec live in run
}

// liveKey includes the run: a confirmation keyed by execution alone would admit the same secret
// naming any other run, and hand that run's credential to the pod.
type liveKey struct{ run, exec uuid.UUID }

// call carries one request's identity and credential from ServeHTTP to the proxy's Rewrite,
// transport and error handler.
type call struct {
	run, exec  uuid.UUID
	path       string
	credential string
}

type callKey struct{}

// RoutePattern is the mux pattern vendor's proxy is mounted on; its wildcards are what BaseURL
// fills in.
func RoutePattern(vendor string) string {
	return routePrefix + vendor + "/{run}/{exec}/{rest...}"
}

// BaseURL is the base URL a pod reaches vendor's proxy at for one execution. callbackBase is the
// Worker's callback root, without /api/v1/callback.
func BaseURL(callbackBase, vendor string, runID, execID uuid.UUID) string {
	return strings.TrimRight(callbackBase, "/") + routePrefix + vendor + "/" + runID.String() + "/" + execID.String()
}

// New builds the proxy, failing on a missing dependency or an Upstream that is not an absolute
// http(s) URL.
func New(cfg Config) (*Proxy, error) {
	switch {
	case cfg.Auth == nil:
		return nil, errors.New("model proxy needs an UpstreamAuth")
	case cfg.Verifier == nil:
		return nil, errors.New("model proxy needs a SecretVerifier")
	case cfg.Runs == nil:
		return nil, errors.New("model proxy needs LiveExecutions")
	case cfg.Credentials == nil:
		return nil, errors.New("model proxy needs a CredentialStore")
	}
	vendor := cfg.Auth.Vendor()
	upstream, err := url.Parse(cfg.Upstream)
	if err != nil {
		return nil, fmt.Errorf("parse %s upstream: %w", vendor, err)
	}
	if (upstream.Scheme != "http" && upstream.Scheme != "https") || upstream.Host == "" {
		return nil, fmt.Errorf("%s upstream %q is not an absolute http(s) URL", vendor, upstream.Redacted())
	}
	transport := cfg.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	source := cfg.Source
	if f, ok := source.(CredentialSourceFunc); ok && f == nil {
		source = nil // calling it would panic in a request goroutine
	}
	p := &Proxy{
		auth: cfg.Auth, vendor: vendor, verifier: cfg.Verifier, runs: cfg.Runs, credentials: cfg.Credentials,
		source: source, now: now, upstream: upstream, live: map[liveKey]time.Time{},
	}
	p.proxy = &httputil.ReverseProxy{
		Rewrite: p.rewrite,
		Transport: &retryTransport{
			base: transport, auth: cfg.Auth, vendor: vendor, credentials: cfg.Credentials, source: source,
		},
		FlushInterval: -1,
		ErrorHandler:  p.proxyError,
	}
	return p, nil
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rest := r.PathValue("rest")
	if status, ok := p.auth.LocalAnswer(r, rest); ok {
		w.WriteHeader(status)
		return
	}
	runID, runErr := uuid.Parse(r.PathValue("run"))
	execID, execErr := uuid.Parse(r.PathValue("exec"))
	if runErr != nil || execErr != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid run or execution id"})
		return
	}

	start := p.now()
	rec := &statusRecorder{ResponseWriter: w}
	defer func() {
		slog.Info("model proxy", "vendor", p.vendor, "run_id", runID, "execution_id", execID, "method", r.Method,
			"path", "/"+rest, "status", rec.status, "duration_ms", p.now().Sub(start).Milliseconds())
	}()

	ctx := r.Context()
	standIn := p.auth.StandIn(r)
	if standIn == "" {
		writeJSON(rec, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	verified, err := p.verifier.VerifySecret(ctx, runID, execID, standIn)
	if err != nil {
		writeJSON(rec, http.StatusServiceUnavailable, map[string]string{"error": "could not verify the execution's secret"})
		return
	}
	if !verified {
		writeJSON(rec, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if status, refusal := p.refuseUnlessLive(ctx, runID, execID); refusal != "" {
		writeJSON(rec, status, map[string]string{"error": refusal})
		return
	}

	// rest arrives unescaped, so an encoded dot-segment is a literal ".." here; anything that
	// cleaning would change is refused rather than cleaned and forwarded.
	clean := path.Clean("/" + rest)
	if clean != "/"+rest || !p.auth.Allows(clean) {
		slog.Warn("model proxy: blocked path", "vendor", p.vendor, "run_id", runID, "execution_id", execID,
			"method", r.Method, "path", "/"+rest)
		writeJSON(rec, http.StatusForbidden, map[string]string{"error": "path not allowed"})
		return
	}

	credential, err := p.credential(ctx, runID)
	if err != nil {
		slog.Warn("model proxy: no credential for run", "vendor", p.vendor, "run_id", runID, "execution_id", execID, "error", err)
		writeJSON(rec, http.StatusServiceUnavailable, map[string]string{"error": "no credential for this run"})
		return
	}

	// The raw w, not rec: only the server's own writer can mark the connection to close after an
	// over-cap body.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxRequestBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(rec, http.StatusRequestEntityTooLarge, map[string]string{"error": "request body too large"})
			return
		}
		writeJSON(rec, http.StatusBadRequest, map[string]string{"error": "could not read request body"})
		return
	}

	c := &call{run: runID, exec: execID, path: clean, credential: credential}
	in := r.WithContext(context.WithValue(ctx, callKey{}, c))
	in.Body = io.NopCloser(bytes.NewReader(body))
	in.ContentLength = int64(len(body))
	in.TransferEncoding = nil
	in.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	p.proxy.ServeHTTP(rec, in)
}

// refuseUnlessLive returns the status and reason execID may not call upstream for runID, or "" if
// it may. Only an API answer refuses with 403; failing to get one is a retryable 503, so an API
// blip during a Worker restart does not fail a live agent.
func (p *Proxy) refuseUnlessLive(ctx context.Context, runID, execID uuid.UUID) (int, string) {
	// RunOf never admits on its own: an execution that ends without calling back stays in it, and
	// its secret must stop working. It only refuses a mismatch fast and backs an API outage.
	bound, launchedHere := p.runs.RunOf(execID)
	if launchedHere && bound != runID {
		return http.StatusForbidden, "execution does not belong to this run"
	}
	key := liveKey{run: runID, exec: execID}
	if p.liveConfirmed(key) {
		return 0, ""
	}
	err := p.runs.ExecutionLive(ctx, runID, execID)
	switch {
	case err == nil:
		p.confirmLive(key)
		return 0, ""
	case errors.Is(err, ErrExecutionNotLive):
		slog.Warn("model proxy: execution not live", "vendor", p.vendor, "run_id", runID, "execution_id", execID, "error", err)
		return http.StatusForbidden, "execution is not running"
	case launchedHere:
		// Not cached: the next request asks the API again, so its answer takes over once it can give one.
		slog.Warn("model proxy: could not confirm execution is live; admitting it as launched by this Worker",
			"vendor", p.vendor, "run_id", runID, "execution_id", execID, "error", err)
		return 0, ""
	default:
		slog.Warn("model proxy: could not confirm execution is live", "vendor", p.vendor, "run_id", runID,
			"execution_id", execID, "error", err)
		return http.StatusServiceUnavailable, "could not confirm the execution is running"
	}
}

func (p *Proxy) liveConfirmed(key liveKey) bool {
	p.liveMu.Lock()
	defer p.liveMu.Unlock()
	at, ok := p.live[key]
	return ok && p.now().Sub(at) < liveTTL
}

func (p *Proxy) confirmLive(key liveKey) {
	p.liveMu.Lock()
	defer p.liveMu.Unlock()
	now := p.now()
	for k, at := range p.live {
		if now.Sub(at) >= liveTTL {
			delete(p.live, k)
		}
	}
	p.live[key] = now
}

// credential returns the run's held credential, re-resolving it from the source on a miss.
func (p *Proxy) credential(ctx context.Context, runID uuid.UUID) (string, error) {
	if credential, ok := p.credentials.Get(runID); ok {
		return credential, nil
	}
	if p.source == nil {
		return "", errors.New("credential not held and no source to re-resolve it from")
	}
	credential, err := p.source.Credential(ctx, runID)
	if err != nil {
		return "", fmt.Errorf("re-resolve credential: %w", err)
	}
	if credential == "" {
		return "", errors.New("re-resolved credential is blank")
	}
	p.credentials.Put(runID, credential)
	return credential, nil
}

// rewrite builds the upstream request. Rewrite, unlike Director, adds no X-Forwarded-* headers;
// a fresh URL keeps the incoming RawPath from reaching upstream un-cleaned.
func (p *Proxy) rewrite(pr *httputil.ProxyRequest) {
	c := pr.In.Context().Value(callKey{}).(*call)
	pr.Out.URL = &url.URL{
		Scheme:   p.upstream.Scheme,
		Host:     p.upstream.Host,
		Path:     strings.TrimSuffix(p.upstream.Path, "/") + c.path,
		RawQuery: pr.In.URL.RawQuery,
	}
	pr.Out.Host = ""
	p.auth.Authorize(pr.Out, c.credential)
}

func (p *Proxy) proxyError(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() != nil {
		return
	}
	c := r.Context().Value(callKey{}).(*call)
	slog.Warn("model proxy: upstream unreachable", "vendor", p.vendor, "run_id", c.run, "execution_id", c.exec,
		"path", c.path, "error", err)
	writeJSON(w, http.StatusBadGateway, map[string]string{"error": "upstream unreachable"})
}

// retryTransport replays a request once when upstream rejects the credential and the run's
// credential re-resolves to a different value: it was rotated mid-run.
type retryTransport struct {
	base        http.RoundTripper
	auth        UpstreamAuth
	vendor      string
	credentials *CredentialStore
	source      CredentialSource
}

func (t *retryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err != nil || t.source == nil || !t.auth.Rejected(resp) {
		return resp, err
	}
	c, ok := req.Context().Value(callKey{}).(*call)
	if !ok || (req.Body != nil && req.GetBody == nil) {
		return resp, nil
	}
	// The rejection stays open until a retry is certain, so an unchanged credential passes it
	// through intact.
	fresh, err := t.source.Credential(req.Context(), c.run)
	if err != nil {
		slog.Warn("model proxy: could not re-resolve credential after a rejection", "vendor", t.vendor,
			"run_id", c.run, "execution_id", c.exec, "error", err)
		return resp, nil
	}
	if fresh == "" || fresh == c.credential {
		return resp, nil
	}
	retry := req.Clone(req.Context())
	if req.Body != nil {
		if retry.Body, err = req.GetBody(); err != nil {
			return resp, nil
		}
	}
	_ = resp.Body.Close()
	t.credentials.Put(c.run, fresh)
	t.auth.Authorize(retry, fresh)
	return t.base.RoundTrip(retry)
}

// statusRecorder notes the status sent, for the access log. Unwrap and Flush keep the proxy's
// per-event flushes reaching the client, which streaming depends on.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	if code >= http.StatusOK && s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusRecorder) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

func (s *statusRecorder) Flush() {
	_ = http.NewResponseController(s.ResponseWriter).Flush()
}

func (s *statusRecorder) Unwrap() http.ResponseWriter {
	return s.ResponseWriter
}

// writeJSON writes one of the proxy's own answers, which no intermediary may cache.
func writeJSON(w http.ResponseWriter, status int, body map[string]string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
