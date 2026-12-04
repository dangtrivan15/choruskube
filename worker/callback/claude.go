package callback

import (
	"bytes"
	"context"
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

	"github.com/dangtrivan15/choruskube/worker/credential"
)

// maxClaudeRequestBody caps the request body the route buffers to replay after a 401.
const maxClaudeRequestBody = 32 << 20

// claudeLiveTTL is how long an API-confirmed liveness is trusted. A finished execution's secret
// keeps working for up to this long, so raising it widens that window.
const claudeLiveTTL = 60 * time.Second

// ClaudeRoutePattern is the mux pattern the Claude route is mounted on; the Worker and the dev
// harness must agree on it, since the pod's base URL is built from its wildcards.
const ClaudeRoutePattern = "/api/v1/claude/{run}/{exec}/{rest...}"

// ClaudeHandlerConfig is what NewClaudeHandler builds a ClaudeHandler from.
type ClaudeHandlerConfig struct {
	Cache     *HashCache
	Resolver  SecretHashResolver // may be nil
	Runs      LiveExecutions
	Tokens    *ClaudeTokens
	Source    credential.ClaudeTokenSource // nil: a cold Worker answers 503 instead of re-resolving
	Upstream  string                       // e.g. "https://api.anthropic.com"
	Transport http.RoundTripper            // nil: http.DefaultTransport
	Now       func() time.Time             // nil: time.Now
}

// ClaudeHandler serves /api/v1/claude/{run}/{exec}/{rest...}: an agent pod calling Anthropic with
// its execution's secret as a stand-in, forwarded with the run's real token, which never enters
// the pod.
type ClaudeHandler struct {
	cache    *HashCache
	resolver SecretHashResolver
	runs     LiveExecutions
	tokens   *ClaudeTokens
	source   credential.ClaudeTokenSource
	now      func() time.Time
	upstream *url.URL
	proxy    *httputil.ReverseProxy

	liveMu sync.Mutex
	live   map[liveKey]time.Time // when the API last confirmed exec live in run
}

// liveKey includes the run: a confirmation keyed by execution alone would admit the same secret
// naming any other run, and hand that run's token to the pod.
type liveKey struct{ run, exec uuid.UUID }

// claudeCall carries one request's identity and token from ServeHTTP to the proxy's Rewrite,
// transport and error handler.
type claudeCall struct {
	run, exec uuid.UUID
	path      string
	token     string
}

type claudeCallKey struct{}

// NewClaudeHandler builds the handler and its reverse proxy, failing on an Upstream that is not an
// absolute http(s) URL.
func NewClaudeHandler(cfg ClaudeHandlerConfig) (*ClaudeHandler, error) {
	upstream, err := url.Parse(cfg.Upstream)
	if err != nil {
		return nil, fmt.Errorf("parse Claude upstream: %w", err)
	}
	if (upstream.Scheme != "http" && upstream.Scheme != "https") || upstream.Host == "" {
		return nil, fmt.Errorf("claude upstream %q is not an absolute http(s) URL", upstream.Redacted())
	}
	transport := cfg.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	now := cfg.Now
	if now == nil {
		now = time.Now
	}
	h := &ClaudeHandler{
		cache: cfg.Cache, resolver: cfg.Resolver, runs: cfg.Runs, tokens: cfg.Tokens, source: cfg.Source,
		now: now, upstream: upstream, live: map[liveKey]time.Time{},
	}
	h.proxy = &httputil.ReverseProxy{
		Rewrite:       h.rewrite,
		Transport:     &claudeRetryTransport{base: transport, tokens: cfg.Tokens, source: cfg.Source},
		FlushInterval: -1,
		ErrorHandler:  h.proxyError,
	}
	return h, nil
}

func (h *ClaudeHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	rest := r.PathValue("rest")
	if rest == "api/hello" && (r.Method == http.MethodHead || r.Method == http.MethodGet) {
		w.WriteHeader(http.StatusOK)
		return
	}
	runID, runErr := uuid.Parse(r.PathValue("run"))
	execID, execErr := uuid.Parse(r.PathValue("exec"))
	if runErr != nil || execErr != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid run or execution id"})
		return
	}

	start := h.now()
	rec := &statusRecorder{ResponseWriter: w}
	defer func() {
		slog.Info("claude route", "run_id", runID, "execution_id", execID, "method", r.Method,
			"path", "/"+rest, "status", rec.status, "duration_ms", h.now().Sub(start).Milliseconds())
	}()

	ctx := r.Context()
	bearer := extractBearer(r)
	if bearer == "" {
		writeJSON(rec, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	verified, err := checkSecret(ctx, h.cache, h.resolver, runID, execID, bearer)
	if err != nil {
		writeJSON(rec, http.StatusServiceUnavailable, map[string]string{"error": "could not verify the execution's secret"})
		return
	}
	if !verified {
		writeJSON(rec, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
		return
	}
	if status, refusal := h.refuseUnlessLive(ctx, runID, execID); refusal != "" {
		writeJSON(rec, status, map[string]string{"error": refusal})
		return
	}

	// rest arrives unescaped, so an encoded dot-segment is a literal ".." here; anything that
	// cleaning would change is refused rather than cleaned and forwarded.
	clean := path.Clean("/" + rest)
	if clean != "/"+rest || !strings.HasPrefix(clean, "/v1/") {
		slog.Warn("claude route: blocked path", "run_id", runID, "execution_id", execID, "method", r.Method, "path", "/"+rest)
		writeJSON(rec, http.StatusForbidden, map[string]string{"error": "path not allowed"})
		return
	}

	token, err := h.token(ctx, runID)
	if err != nil {
		slog.Warn("claude route: no Claude token for run", "run_id", runID, "execution_id", execID, "error", err)
		writeJSON(rec, http.StatusServiceUnavailable, map[string]string{"error": "no Claude token for this run"})
		return
	}

	// The raw w, not rec: only the server's own writer can mark the connection to close after an
	// over-cap body.
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, maxClaudeRequestBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(rec, http.StatusRequestEntityTooLarge, map[string]string{"error": "request body too large"})
			return
		}
		writeJSON(rec, http.StatusBadRequest, map[string]string{"error": "could not read request body"})
		return
	}

	call := &claudeCall{run: runID, exec: execID, path: clean, token: token}
	in := r.WithContext(context.WithValue(ctx, claudeCallKey{}, call))
	in.Body = io.NopCloser(bytes.NewReader(body))
	in.ContentLength = int64(len(body))
	in.TransferEncoding = nil
	in.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	h.proxy.ServeHTTP(rec, in)
}

// refuseUnlessLive returns the status and reason execID may not call Claude for runID, or "" if
// it may. Only an API answer refuses with 403; failing to get one is a retryable 503, so an API
// blip during a Worker restart does not fail a live agent.
func (h *ClaudeHandler) refuseUnlessLive(ctx context.Context, runID, execID uuid.UUID) (int, string) {
	// RunOf never admits on its own: an execution that ends without calling back stays in it, and
	// its secret must stop working. It only refuses a mismatch fast and backs an API outage.
	bound, launchedHere := h.runs.RunOf(execID)
	if launchedHere && bound != runID {
		return http.StatusForbidden, "execution does not belong to this run"
	}
	key := liveKey{run: runID, exec: execID}
	if h.liveConfirmed(key) {
		return 0, ""
	}
	err := h.runs.ExecutionLive(ctx, runID, execID)
	switch {
	case err == nil:
		h.confirmLive(key)
		return 0, ""
	case errors.Is(err, ErrExecutionNotLive):
		slog.Warn("claude route: execution not live", "run_id", runID, "execution_id", execID, "error", err)
		return http.StatusForbidden, "execution is not running"
	case launchedHere:
		// Not cached: the next request asks the API again, so its answer takes over once it can give one.
		slog.Warn("claude route: could not confirm execution is live; admitting it as launched by this Worker",
			"run_id", runID, "execution_id", execID, "error", err)
		return 0, ""
	default:
		slog.Warn("claude route: could not confirm execution is live", "run_id", runID, "execution_id", execID, "error", err)
		return http.StatusServiceUnavailable, "could not confirm the execution is running"
	}
}

func (h *ClaudeHandler) liveConfirmed(key liveKey) bool {
	h.liveMu.Lock()
	defer h.liveMu.Unlock()
	at, ok := h.live[key]
	return ok && h.now().Sub(at) < claudeLiveTTL
}

func (h *ClaudeHandler) confirmLive(key liveKey) {
	h.liveMu.Lock()
	defer h.liveMu.Unlock()
	now := h.now()
	for k, at := range h.live {
		if now.Sub(at) >= claudeLiveTTL {
			delete(h.live, k)
		}
	}
	h.live[key] = now
}

// token returns the run's held token, re-resolving it from the source on a miss.
func (h *ClaudeHandler) token(ctx context.Context, runID uuid.UUID) (string, error) {
	if token, ok := h.tokens.Get(runID); ok {
		return token, nil
	}
	if h.source == nil {
		return "", errors.New("token not held and no source to re-resolve it from")
	}
	token, err := h.source.ClaudeToken(ctx, runID)
	if err != nil {
		return "", fmt.Errorf("re-resolve Claude token: %w", err)
	}
	if token == "" {
		return "", errors.New("re-resolved Claude token is blank")
	}
	h.tokens.Put(runID, token)
	return token, nil
}

// rewrite builds the upstream request. Rewrite, unlike Director, adds no X-Forwarded-* headers;
// a fresh URL keeps the incoming RawPath from reaching upstream un-cleaned.
func (h *ClaudeHandler) rewrite(pr *httputil.ProxyRequest) {
	call := pr.In.Context().Value(claudeCallKey{}).(*claudeCall)
	pr.Out.URL = &url.URL{
		Scheme:   h.upstream.Scheme,
		Host:     h.upstream.Host,
		Path:     strings.TrimSuffix(h.upstream.Path, "/") + call.path,
		RawQuery: pr.In.URL.RawQuery,
	}
	pr.Out.Host = ""
	pr.Out.Header.Del("Authorization")
	pr.Out.Header.Del("X-Api-Key")
	pr.Out.Header.Set("Authorization", "Bearer "+call.token)
}

func (h *ClaudeHandler) proxyError(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() != nil {
		return
	}
	call := r.Context().Value(claudeCallKey{}).(*claudeCall)
	slog.Warn("claude route: upstream unreachable", "run_id", call.run, "execution_id", call.exec, "path", call.path, "error", err)
	writeJSON(w, http.StatusBadGateway, map[string]string{"error": "upstream unreachable"})
}

// claudeRetryTransport replays a request once when upstream answers 401 and the run's token
// re-resolves to a different value: the token was rotated mid-run.
type claudeRetryTransport struct {
	base   http.RoundTripper
	tokens *ClaudeTokens
	source credential.ClaudeTokenSource
}

func (t *claudeRetryTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	resp, err := t.base.RoundTrip(req)
	if err != nil || resp.StatusCode != http.StatusUnauthorized || t.source == nil {
		return resp, err
	}
	call, ok := req.Context().Value(claudeCallKey{}).(*claudeCall)
	if !ok || (req.Body != nil && req.GetBody == nil) {
		return resp, nil
	}
	// The 401 stays open until a retry is certain, so an unchanged token passes it through intact.
	fresh, err := t.source.ClaudeToken(req.Context(), call.run)
	if err != nil {
		slog.Warn("claude route: could not re-resolve token after a 401", "run_id", call.run, "execution_id", call.exec, "error", err)
		return resp, nil
	}
	if fresh == "" || fresh == call.token {
		return resp, nil
	}
	retry := req.Clone(req.Context())
	if req.Body != nil {
		if retry.Body, err = req.GetBody(); err != nil {
			return resp, nil
		}
	}
	_ = resp.Body.Close()
	t.tokens.Put(call.run, fresh)
	retry.Header.Set("Authorization", "Bearer "+fresh)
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
