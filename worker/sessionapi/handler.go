// Package sessionapi is a warm pod's channel to its Worker: the pod says hello, long-polls for its
// next node, acknowledges it, releases itself after clean-up and ends itself when idle. The pod
// holds only its session token; the Worker relays each step to the registry on the pod's behalf.
package sessionapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/worker/workload"
)

// RoutePattern is the mux subtree the handler is mounted on.
const RoutePattern = "/api/v1/session/"

const (
	sessionHeader = "X-Choruskube-Session"
	runHeader     = "X-Choruskube-Run"

	defaultPollTimeout  = 30 * time.Second
	defaultPollInterval = time.Second
	defaultCacheTTL     = 30 * time.Second
	touchTimeout        = 5 * time.Second
	maxBody             = 64 << 10
)

// Registry is the slice of the Worker's api-server client the channel relays to.
type Registry interface {
	GetSession(ctx context.Context, runID, id uuid.UUID) (*workload.SessionState, error)
	SessionHello(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error)
	AckSession(ctx context.Context, runID, id uuid.UUID, tokenHash string, nodeExecID uuid.UUID, jobSecretHash string) (bool, error)
	ReleaseSession(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error)
	EndSession(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error)
	TouchSession(ctx context.Context, runID, id uuid.UUID) error
}

// Config is what New builds a Handler from. Zero durations take their defaults.
type Config struct {
	Registry     Registry
	PollTimeout  time.Duration // how long /work holds a request open
	PollInterval time.Duration // how often /work re-reads the session
	CacheTTL     time.Duration // how long a verified session's token hash is trusted
}

// Handler serves the five session routes.
type Handler struct {
	reg          Registry
	pollTimeout  time.Duration
	pollInterval time.Duration
	cacheTTL     time.Duration

	mu    sync.Mutex
	cache map[key]cached

	stopping chan struct{}
	stopOnce sync.Once
}

type key struct{ run, session uuid.UUID }

type cached struct {
	tokenHash string
	expires   time.Time
}

// New builds the handler, failing on a missing Registry.
func New(cfg Config) (*Handler, error) {
	if cfg.Registry == nil {
		return nil, errors.New("session api needs a Registry")
	}
	h := &Handler{
		reg: cfg.Registry, pollTimeout: cfg.PollTimeout, pollInterval: cfg.PollInterval, cacheTTL: cfg.CacheTTL,
		cache: map[key]cached{}, stopping: make(chan struct{}),
	}
	if h.pollTimeout <= 0 {
		h.pollTimeout = defaultPollTimeout
	}
	if h.pollInterval <= 0 {
		h.pollInterval = defaultPollInterval
	}
	if h.cacheTTL <= 0 {
		h.cacheTTL = defaultCacheTTL
	}
	return h, nil
}

// Stop answers every open and later /work poll at once, as if it had timed out, so a stopping
// Worker does not wait out the poll of each idle pod. Safe to call more than once.
func (h *Handler) Stop() {
	h.stopOnce.Do(func() { close(h.stopping) })
}

type caller struct {
	run, session uuid.UUID
	tokenHash    string // the registry's, which the bearer was verified against
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var method string
	switch r.URL.Path {
	case "/api/v1/session/work":
		method = http.MethodGet
	case "/api/v1/session/hello", "/api/v1/session/ack", "/api/v1/session/release", "/api/v1/session/end":
		method = http.MethodPost
	default:
		writeJSON(w, http.StatusNotFound, "not found")
		return
	}
	if r.Method != method {
		w.Header().Set("Allow", method)
		writeJSON(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	c, ok := h.authenticate(w, r)
	if !ok {
		return
	}
	h.touch(r.Context(), c)
	switch r.URL.Path {
	case "/api/v1/session/work":
		h.work(w, r, c)
	case "/api/v1/session/hello":
		h.relay(w, r, c, func(ctx context.Context) (bool, error) {
			return h.reg.SessionHello(ctx, c.run, c.session, c.tokenHash)
		})
	case "/api/v1/session/release":
		h.relay(w, r, c, func(ctx context.Context) (bool, error) {
			return h.reg.ReleaseSession(ctx, c.run, c.session, c.tokenHash)
		})
	case "/api/v1/session/end":
		h.relay(w, r, c, func(ctx context.Context) (bool, error) {
			return h.reg.EndSession(ctx, c.run, c.session, c.tokenHash)
		})
	case "/api/v1/session/ack":
		h.ack(w, r, c)
	}
}

// authenticate admits only a pod whose bearer hashes to its session's registry token hash. Every
// refusal is the same 401, so a caller cannot tell a wrong token from a foreign session.
func (h *Handler) authenticate(w http.ResponseWriter, r *http.Request) (caller, bool) {
	deny := func() (caller, bool) {
		writeJSON(w, http.StatusUnauthorized, "unauthorized")
		return caller{}, false
	}
	bearer, found := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !found || bearer == "" {
		return deny()
	}
	run, err := uuid.Parse(r.Header.Get(runHeader))
	if err != nil {
		return deny()
	}
	session, err := uuid.Parse(r.Header.Get(sessionHeader))
	if err != nil {
		return deny()
	}
	registryHash, err := h.registryHash(r.Context(), run, session)
	if err != nil {
		var apiErr *workload.APIError
		if errors.As(err, &apiErr) && (apiErr.StatusCode == http.StatusNotFound || apiErr.StatusCode == http.StatusForbidden) {
			return deny()
		}
		if r.Context().Err() == nil {
			slog.Warn("session api: could not read session", "run_id", run, "session_id", session, "error", err)
		}
		writeJSON(w, http.StatusServiceUnavailable, "could not verify the session")
		return caller{}, false
	}
	presented := sha256.Sum256([]byte(bearer))
	want := []byte(registryHash)
	got := []byte(hex.EncodeToString(presented[:]))
	if len(want) == 0 || subtle.ConstantTimeCompare(got, want) != 1 {
		return deny()
	}
	return caller{run: run, session: session, tokenHash: registryHash}, true
}

func (h *Handler) registryHash(ctx context.Context, run, session uuid.UUID) (string, error) {
	k := key{run, session}
	now := time.Now()
	h.mu.Lock()
	if e, ok := h.cache[k]; ok && now.Before(e.expires) {
		h.mu.Unlock()
		return e.tokenHash, nil
	}
	h.mu.Unlock()
	st, err := h.reg.GetSession(ctx, run, session)
	if err != nil {
		return "", err
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	for old, e := range h.cache {
		if !now.Before(e.expires) {
			delete(h.cache, old)
		}
	}
	h.cache[k] = cached{tokenHash: st.TokenHash, expires: now.Add(h.cacheTTL)}
	return st.TokenHash, nil
}

// touch is best effort: a failed liveness write must not fail the pod's call.
func (h *Handler) touch(ctx context.Context, c caller) {
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), touchTimeout)
	defer cancel()
	if err := h.reg.TouchSession(ctx, c.run, c.session); err != nil {
		slog.Debug("session api: touch failed", "run_id", c.run, "session_id", c.session, "error", err)
	}
}

type workReply struct {
	NodeExecutionID uuid.UUID       `json:"nodeExecutionId"`
	Config          json.RawMessage `json:"config"`
	Env             json.RawMessage `json:"env"`
}

func (h *Handler) work(w http.ResponseWriter, r *http.Request, c caller) {
	ctx := r.Context()
	timer := time.NewTimer(h.pollTimeout)
	defer timer.Stop()
	var lastErr error
	for {
		st, err := h.reg.GetSession(ctx, c.run, c.session)
		var apiErr *workload.APIError
		switch {
		case errors.As(err, &apiErr) && (apiErr.StatusCode == http.StatusNotFound || apiErr.StatusCode == http.StatusForbidden):
			writeJSON(w, http.StatusGone, "session is over")
			return
		case err != nil:
			lastErr = err
		case st.RunFinished || st.State == "ended":
			writeJSON(w, http.StatusGone, "session is over")
			return
		default:
			lastErr = nil
			if st.State == "busy" && st.BoundNodeExecutionID != nil && !st.WorkAcknowledged && len(st.Work) > 0 {
				var work workReply
				if err := json.Unmarshal(st.Work, &work); err != nil {
					slog.Warn("session api: stored work is not an object", "run_id", c.run, "session_id", c.session)
					writeJSON(w, http.StatusInternalServerError, "stored work is unreadable")
					return
				}
				work.NodeExecutionID = *st.BoundNodeExecutionID
				writeAny(w, http.StatusOK, work)
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(h.pollInterval):
			continue
		case <-timer.C:
		case <-h.stopping:
		}
		if lastErr != nil {
			slog.Warn("session api: could not read session", "run_id", c.run, "session_id", c.session, "error", lastErr)
			writeJSON(w, http.StatusServiceUnavailable, "could not read the session")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusNoContent)
		return
	}
}

func (h *Handler) ack(w http.ResponseWriter, r *http.Request, c caller) {
	var body struct {
		NodeExecutionID *uuid.UUID `json:"nodeExecutionId"`
		JobSecretHash   string     `json:"jobSecretHash"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, "invalid body")
		return
	}
	if body.NodeExecutionID == nil || *body.NodeExecutionID == uuid.Nil || strings.TrimSpace(body.JobSecretHash) == "" {
		writeJSON(w, http.StatusBadRequest, "nodeExecutionId and jobSecretHash are required")
		return
	}
	h.relay(w, r, c, func(ctx context.Context) (bool, error) {
		return h.reg.AckSession(ctx, c.run, c.session, c.tokenHash, *body.NodeExecutionID, body.JobSecretHash)
	})
}

// relay answers 204 when the registry applied the change and 409 when a guarded transition lost.
func (h *Handler) relay(w http.ResponseWriter, r *http.Request, c caller, do func(context.Context) (bool, error)) {
	applied, err := do(r.Context())
	if err != nil {
		var apiErr *workload.APIError
		if errors.As(err, &apiErr) && (apiErr.StatusCode == http.StatusNotFound || apiErr.StatusCode == http.StatusForbidden) {
			writeJSON(w, http.StatusGone, "session is over")
			return
		}
		if r.Context().Err() == nil {
			slog.Warn("session api: registry call failed", "path", r.URL.Path, "run_id", c.run, "session_id", c.session, "error", err)
		}
		writeJSON(w, http.StatusBadGateway, "registry unreachable")
		return
	}
	if !applied {
		writeJSON(w, http.StatusConflict, "conflict")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusNoContent)
}

func writeJSON(w http.ResponseWriter, status int, msg string) {
	writeAny(w, status, map[string]string{"error": msg})
}

func writeAny(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
