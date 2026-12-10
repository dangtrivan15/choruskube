// Package agentapi is the only route by which an agent reaches the api-server: the Worker forwards
// the agent's node-scoped call with its own credential. The bearer the agent presents is the node's
// own secret, which is checked here and never forwarded.
package agentapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"strings"

	"github.com/google/uuid"
)

// RoutePattern is the mux pattern the proxy is mounted on; ServeHTTP then refuses every path but
// a node execution's own.
const RoutePattern = "/internal/"

// SecretVerifier checks a bearer against the execution's secret. An error means it could not
// check, which the proxy answers with a retryable 503; false is a wrong secret, a 401.
type SecretVerifier interface {
	VerifySecret(ctx context.Context, runID, execID uuid.UUID, secret string) (bool, error)
}

// Config is what New builds a Proxy from.
type Config struct {
	Upstream   string        // the api-server base URL the Worker itself uses
	Credential func() string // read on every request; the Worker's credential rotates
	Verifier   SecretVerifier
}

// Proxy forwards an agent's /internal/runs/{run}/node-executions/{exec}/** call to the api-server.
type Proxy struct {
	verifier   SecretVerifier
	credential func() string
	proxy      *httputil.ReverseProxy
}

// New builds the proxy, failing on a missing dependency or an Upstream that is not an absolute
// http(s) URL.
func New(cfg Config) (*Proxy, error) {
	switch {
	case cfg.Credential == nil:
		return nil, errors.New("agent api proxy needs a Credential")
	case cfg.Verifier == nil:
		return nil, errors.New("agent api proxy needs a SecretVerifier")
	}
	upstream, err := url.Parse(cfg.Upstream)
	if err != nil {
		return nil, fmt.Errorf("parse agent api upstream: %w", err)
	}
	if (upstream.Scheme != "http" && upstream.Scheme != "https") || upstream.Host == "" {
		return nil, fmt.Errorf("agent api upstream %q is not an absolute http(s) URL", upstream.Redacted())
	}
	p := &Proxy{verifier: cfg.Verifier, credential: cfg.Credential}
	p.proxy = &httputil.ReverseProxy{
		// Rewrite, unlike Director, adds no X-Forwarded-* headers. Set replaces the agent's
		// Authorization, so its stand-in never reaches the api-server.
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.SetURL(upstream)
			pr.Out.Header.Set("Authorization", "Bearer "+p.credential())
		},
		FlushInterval: -1,
		// A 401/403 from upstream on a verified call means the Worker's credential is not
		// admitted there, which is how version skew with the api-server shows up.
		ModifyResponse: refusalLogger,
		ErrorHandler:   p.proxyError,
	}
	return p, nil
}

func (p *Proxy) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	// RawPath is set only when the path carries an escape that decoding would flatten, so
	// forwarding it could name a different route upstream than the one checked here.
	if r.URL.RawPath != "" {
		writeJSON(w, http.StatusBadRequest, "escaped path not allowed")
		return
	}
	runID, execID, ok := parsePath(r.URL.Path)
	if !ok {
		writeJSON(w, http.StatusNotFound, "not found")
		return
	}
	bearer, found := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !found || bearer == "" {
		writeJSON(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	verified, err := p.verifier.VerifySecret(r.Context(), runID, execID, bearer)
	if err != nil {
		slog.Warn("agent api proxy: could not verify secret", "run_id", runID, "execution_id", execID, "error", err)
		writeJSON(w, http.StatusServiceUnavailable, "could not verify the execution's secret")
		return
	}
	if !verified {
		writeJSON(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	p.proxy.ServeHTTP(w, r)
}

// parsePath accepts only /internal/runs/{uuid}/node-executions/{uuid}/{at least one segment}.
func parsePath(p string) (runID, execID uuid.UUID, ok bool) {
	// Anything Clean would change (dot segments, "//") or a ';' could name another node's route
	// upstream while this node's secret is the one verified.
	if path.Clean(p) != p || strings.Contains(p, ";") {
		return uuid.Nil, uuid.Nil, false
	}
	seg := strings.Split(p, "/")
	if len(seg) < 7 || seg[0] != "" || seg[1] != "internal" || seg[2] != "runs" || seg[4] != "node-executions" || seg[6] == "" {
		return uuid.Nil, uuid.Nil, false
	}
	runID, err := uuid.Parse(seg[3])
	if err != nil {
		return uuid.Nil, uuid.Nil, false
	}
	execID, err = uuid.Parse(seg[5])
	if err != nil {
		return uuid.Nil, uuid.Nil, false
	}
	return runID, execID, true
}

func refusalLogger(resp *http.Response) error {
	if resp.StatusCode != http.StatusUnauthorized && resp.StatusCode != http.StatusForbidden {
		return nil
	}
	if runID, execID, ok := parsePath(resp.Request.URL.Path); ok {
		slog.Warn("agent api proxy: upstream refused the Worker's credential", "status", resp.StatusCode, "run_id", runID, "execution_id", execID)
	}
	return nil
}

func (p *Proxy) proxyError(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() != nil {
		return
	}
	slog.Warn("agent api proxy: upstream unreachable", "path", r.URL.Path, "error", err)
	writeJSON(w, http.StatusBadGateway, "upstream unreachable")
}

// writeJSON writes one of the proxy's own answers, which no intermediary may cache.
func writeJSON(w http.ResponseWriter, status int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}
