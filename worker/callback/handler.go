// Package callback serves the HTTP endpoints agent pods call back to: result completion and
// heartbeat. It replaces the orchestrator's callback server (internal/callback) for pods the
// Worker itself launched — verification reads an in-memory hash cache the Worker populated at
// Execute() time instead of asking the api-server on every request.
package callback

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// HashCache holds the job-secret hash for each execution the Worker is currently serving,
// keyed by execution ID. The activity populates it via Put when it calls Execute(); the callback
// and heartbeat handlers read it via Get to verify a bearer token without a network call. It also
// remembers the executions that finished here, so a resolver cannot make their secrets valid again.
type HashCache struct {
	mu    sync.RWMutex
	store map[uuid.UUID]cachedHash
	// revoked holds the executions that finished here, whether or not their hash was cached. A
	// resolver can still recover a finished node's hash for a while, so only Put clears an entry.
	revoked map[uuid.UUID]time.Time
	now     func() time.Time
}

type cachedHash struct {
	hash       string
	verifiedAt time.Time
}

// hashTrust is how long a cached hash is accepted before it is resolved again. A replica that never
// saw a node finish otherwise accepts the node's secret for as long as it runs; on a warm pod, a
// later node may hold that secret.
const hashTrust = time.Minute

// finishedTTL bounds how long a revoked execution, or a hash nobody has verified, is remembered. It
// outlasts both resolvers' sources by hours: the api-server answers only for a pending or running
// node, and the executor only until the workload's retention, an hour by default, removes it.
const finishedTTL = 24 * time.Hour

// NewHashCache returns an empty HashCache.
func NewHashCache() *HashCache {
	return &HashCache{store: map[uuid.UUID]cachedHash{}, revoked: map[uuid.UUID]time.Time{}, now: time.Now}
}

// Put records the hash a launch or handover gave executionID, overwriting any existing entry. It is
// the only way back for a revoked execution: a launch or handover carries a new secret.
func (c *HashCache) Put(executionID uuid.UUID, hash string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.sweepLocked(now)
	delete(c.revoked, executionID)
	c.store[executionID] = cachedHash{hash: hash, verifiedAt: now}
}

// Get returns the cached hash for executionID, and whether one was found, however long ago it was
// verified.
func (c *HashCache) Get(executionID uuid.UUID) (string, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	e, ok := c.store[executionID]
	return e.hash, ok
}

// Finish drops executionID's hash and refuses its secret from now on, even when nothing was cached
// and a resolver can still recover the hash: a warm pod serves the run's later nodes, any of which
// may hold it.
func (c *HashCache) Finish(executionID uuid.UUID) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	c.sweepLocked(now)
	delete(c.store, executionID)
	c.revoked[executionID] = now
}

func (c *HashCache) sweepLocked(now time.Time) {
	for id, at := range c.revoked {
		if now.Sub(at) >= finishedTTL {
			delete(c.revoked, id)
		}
	}
	for id, e := range c.store {
		if now.Sub(e.verifiedAt) >= finishedTTL {
			delete(c.store, id)
		}
	}
}

type hashState int

const (
	hashMissing hashState = iota
	hashFresh
	hashStale
	hashFinished
)

// lookup returns executionID's cached hash and how far to trust it; hashFinished means the
// execution finished here.
func (c *HashCache) lookup(executionID uuid.UUID) (string, hashState) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if _, done := c.revoked[executionID]; done {
		return "", hashFinished
	}
	e, ok := c.store[executionID]
	switch {
	case !ok:
		return "", hashMissing
	case c.now().Sub(e.verifiedAt) < hashTrust:
		return e.hash, hashFresh
	default:
		return e.hash, hashStale
	}
}

// fill caches a hash a resolver recovered and returns the hash to verify against: one a launch or
// handover stored meanwhile wins over it. It returns false for a revoked execution, so a resolve
// that began before the finish cannot cache the hash after it.
func (c *HashCache) fill(executionID uuid.UUID, resolved string) (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, done := c.revoked[executionID]; done {
		return "", false
	}
	now := c.now()
	if e, ok := c.store[executionID]; ok && now.Sub(e.verifiedAt) < hashTrust {
		return e.hash, true
	}
	c.sweepLocked(now)
	c.store[executionID] = cachedHash{hash: resolved, verifiedAt: now}
	return resolved, true
}

// forgetStale drops executionID's entry if it still holds the stale hash, and not one a launch or
// handover stored meanwhile.
func (c *HashCache) forgetStale(executionID uuid.UUID, hash string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if e, ok := c.store[executionID]; ok && e.hash == hash && c.now().Sub(e.verifiedAt) >= hashTrust {
		delete(c.store, executionID)
	}
}

// SecretHashResolver recovers a job-secret hash the cache doesn't have — the case where the
// Worker restarted after Execute() ran and lost its in-memory cache. executor.Executor satisfies
// this with ResolveJobSecretHash; the handler only needs that one method. It takes the runID
// because a multi-tenant resolver derives the execution's namespace from the run, and this recovery
// path runs in the callback's HTTP context — there is no Temporal activity context here to read the
// run from, so the caller passes it explicitly (a single-namespace resolver ignores it).
type SecretHashResolver interface {
	ResolveJobSecretHash(ctx context.Context, runID, executionID uuid.UUID) (string, error)
}

// executor.Executor must keep satisfying this narrower interface — Run() passes it directly as
// the resolver — so a signature drift there fails here at compile time, not at the Run() call site.
var _ SecretHashResolver = executor.Executor(nil)

// APIHashLookup reads a job-secret hash from the API server, which holds one for every execution
// including those a pod minted its own secret for (so the executor has no per-execution Secret).
type APIHashLookup interface {
	JobSecretHash(ctx context.Context, runID, executionID uuid.UUID) (string, error)
}

// WithAPIFallback returns a resolver that asks primary first and the API server when primary has
// none or fails. primary may be nil.
func WithAPIFallback(primary SecretHashResolver, api APIHashLookup) SecretHashResolver {
	return apiFallbackResolver{primary: primary, api: api}
}

type apiFallbackResolver struct {
	primary SecretHashResolver
	api     APIHashLookup
}

// ResolveJobSecretHash reports a primary failure other than executor.ErrNoJobSecret, which every
// node a warm pod minted its secret for hits, even when the API server's answer covers for it.
func (r apiFallbackResolver) ResolveJobSecretHash(ctx context.Context, runID, executionID uuid.UUID) (string, error) {
	var primaryErr error
	if r.primary != nil {
		hash, err := r.primary.ResolveJobSecretHash(ctx, runID, executionID)
		if err == nil {
			return hash, nil
		}
		if !errors.Is(err, executor.ErrNoJobSecret) {
			primaryErr = err
			slog.Warn("executor could not resolve job secret hash; asking the API server", "execution_id", executionID, "error", err)
		}
	}
	hash, err := r.api.JobSecretHash(ctx, runID, executionID)
	if err != nil && primaryErr != nil {
		return "", errors.Join(primaryErr, err)
	}
	return hash, err
}

// SessionFinisher is an optional capability of a StatusClient: it records, on the warm pod an
// execution ran on, that the execution finished and whether it succeeded. It does nothing for an
// execution that is on no pod. The handler calls it before completing the activity, so the pod can
// already be claimed when the run's next node asks for one.
type SessionFinisher interface {
	FinishedSession(ctx context.Context, runID, nodeExecID uuid.UUID, ok bool)
}

// finishSession reports the end of execID's node to its warm pod, if it has one.
func (h *Handler) finishSession(ctx context.Context, runID, execID uuid.UUID, status, result string) {
	sf, ok := h.status.(SessionFinisher)
	if !ok {
		return
	}
	succeeded := status == "completed" && strings.TrimSpace(result) != ""
	sf.FinishedSession(ctx, runID, execID, succeeded)
}

// maxParkDuration is the longest quota park the Worker will schedule, matching the agent's own
// limit. A resume_at beyond this degrades to the node's existing failure path rather than an
// unbounded wait.
const maxParkDuration = 6 * time.Hour

// CompletionRequest is the agent-reported outcome of one node execution, as the callback handler
// hands it to an ActivityCompleter.
type CompletionRequest struct {
	NodeExecutionID uuid.UUID
	RunID           uuid.UUID
	Status          string
	Result          string
	ErrorMessage    string
	// ArtifactRefs is passed through verbatim as raw JSON -- entrypoint.sh always sends an
	// object (e.g. {"output": "runs/.../out/"}, or {} when the node produced nothing), never
	// an array, so a completer must not assume either shape and decode it itself.
	ArtifactRefs        json.RawMessage
	SessionID           string
	ResumeAt            time.Time
	SessionArtifactPath string
}

// ActivityCompleter resolves the Temporal activity a node execution is blocked on. The concrete
// implementation (wiring CompleteActivityByID against a Temporal client) is supplied by the
// caller — this package only depends on the interface, so it can be unit tested with a mock.
type ActivityCompleter interface {
	Complete(ctx context.Context, req CompletionRequest) error
	// Fail takes runID alongside executionID so a restarted Worker, whose cache no longer holds
	// this execution's addressing, can rebuild it by id and still fail the activity. Complete
	// carries the run id on its CompletionRequest for the same reason.
	Fail(ctx context.Context, runID, executionID uuid.UUID, reason error) error
}

// StatusClient reads and writes node-execution state on the API server, for the finalized check
// and best-effort DB writes the handler performs around the Temporal completion. The interface is
// narrow: the handler needs exactly these three calls, and the concrete implementation resolves
// the right per-Fleet workload client from the execution ID the same way the activity completer
// does. A nil StatusClient is valid — the handler skips finalized check and DB writes.
type StatusClient interface {
	GetNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (NodeExecutionStatus, error)
	UpdateNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID, status, result, artifactRefs, podName, errorMessage string) error
	WriteExecutionLog(ctx context.Context, runID, nodeExecID uuid.UUID, level, message string)
}

// NodeExecutionStatus is the subset of a node execution the handler reads from the API server:
// Status decides whether the callback is stale.
type NodeExecutionStatus struct {
	Status string
}

// Handler serves POST /api/v1/callback: an agent pod reporting that its node execution finished.
type Handler struct {
	cache     *HashCache
	resolver  SecretHashResolver
	completer ActivityCompleter
	status    StatusClient // nil skips finalized check and DB writes
}

// NewHandler constructs a Handler. resolver may be nil — verification then relies on cache alone,
// which is sufficient in tests and whenever the cache is known to be warm. status may be nil —
// finalized check and DB writes are skipped when it is.
func NewHandler(cache *HashCache, resolver SecretHashResolver, completer ActivityCompleter, status StatusClient) *Handler {
	return &Handler{cache: cache, resolver: resolver, completer: completer, status: status}
}

// formatParkWait renders a park duration the way an operator reads it: whole minutes, no
// seconds component.
func formatParkWait(d time.Duration) string {
	d = d.Round(time.Minute)
	if d < time.Minute {
		return "<1m"
	}
	h := int(d / time.Hour)
	m := int((d % time.Hour) / time.Minute)
	switch {
	case h == 0:
		return fmt.Sprintf("%dm", m)
	case m == 0:
		return fmt.Sprintf("%dh", h)
	default:
		return fmt.Sprintf("%dh%dm", h, m)
	}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	bearer := extractBearer(r)
	if bearer == "" {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var body struct {
		NodeExecutionID     string          `json:"node_execution_id"`
		RunID               string          `json:"run_id"`
		Status              string          `json:"status"`
		Result              string          `json:"result"`
		ErrorMessage        string          `json:"error_message"`
		ArtifactRefs        json.RawMessage `json:"artifact_refs"`
		SessionID           string          `json:"session_id"`
		ResumeAt            *time.Time      `json:"resume_at"`
		SessionArtifactPath string          `json:"session_artifact_path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}

	execID, err := uuid.Parse(body.NodeExecutionID)
	if err != nil {
		http.Error(w, "invalid execution id", http.StatusBadRequest)
		return
	}

	runID, err := uuid.Parse(body.RunID)
	if err != nil {
		http.Error(w, "invalid run_id", http.StatusBadRequest)
		return
	}

	ctx := r.Context()

	if !verifySecret(ctx, h.cache, h.resolver, runID, execID, bearer) {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	// --- Behavior 1: finalized check ---
	if h.status != nil {
		nodeExec, err := h.status.GetNodeExecution(ctx, runID, execID)
		if err != nil {
			slog.Error("failed to get node execution for finalized check", "execution_id", execID, "error", err)
			// Continue without the check rather than rejecting a valid callback.
		} else {
			switch nodeExec.Status {
			case "completed", "failed", "invalidated", "paused":
				h.cache.Finish(execID)
				http.Error(w, "node execution already finalized", http.StatusConflict)
				return
			}
		}
	}

	// --- Behavior 2: empty-result rejection ---
	if body.Status == "completed" && strings.TrimSpace(body.Result) == "" {
		h.finishSession(ctx, runID, execID, body.Status, body.Result)
		if err := h.completer.Fail(ctx, runID, execID,
			fmt.Errorf("node reported completed but result is empty")); err != nil {
			slog.Error("failed to fail activity for empty result", "execution_id", execID, "error", err)
		} else {
			h.cache.Finish(execID)
		}
		if h.status != nil {
			errMsg := "completed with empty result"
			if err := h.status.UpdateNodeExecution(ctx, runID, execID,
				"failed", "", "", "", errMsg); err != nil {
				slog.Error("failed to update node execution for empty result", "execution_id", execID, "error", err)
			}
			h.status.WriteExecutionLog(ctx, runID, execID, "warn",
				"Callback rejected: node reported completed but result is empty — failing activity for retry")
		}
		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"status": "rejected", "reason": "empty result"})
		return
	}

	// --- Behavior 3: rate-limited ---
	if body.Status == "rate_limited" {
		if body.ResumeAt == nil {
			http.Error(w, "rate_limited requires resume_at", http.StatusBadRequest)
			return
		}
		wait := time.Until(*body.ResumeAt)
		if wait > maxParkDuration {
			http.Error(w, "rate_limited requires resume_at within "+maxParkDuration.String(),
				http.StatusBadRequest)
			return
		}

		// Clear the pod reference so the UI does not point at a deleted pod, and record the park.
		// Both run before completer.Complete, so they land before the workflow acts on the park.
		if h.status != nil {
			if err := h.status.UpdateNodeExecution(ctx, runID, execID,
				"running", "", "", "", ""); err != nil {
				slog.Error("failed to clear pod_name for rate-limited", "execution_id", execID, "error", err)
			}
			h.status.WriteExecutionLog(ctx, runID, execID, "info",
				fmt.Sprintf("Model quota exhausted. Resuming automatically at %s (in ~%s). No action needed.",
					body.ResumeAt.UTC().Format("15:04 UTC"), formatParkWait(wait)))
		}

		h.finishSession(ctx, runID, execID, body.Status, body.Result)
		if err := h.completer.Complete(ctx, CompletionRequest{
			NodeExecutionID:     execID,
			RunID:               runID,
			Status:              "rate_limited",
			ResumeAt:            *body.ResumeAt,
			SessionID:           body.SessionID,
			SessionArtifactPath: body.SessionArtifactPath,
		}); err != nil {
			slog.Error("failed to complete rate-limited activity", "execution_id", execID, "error", err)
		} else {
			h.cache.Finish(execID)
		}

		w.WriteHeader(http.StatusOK)
		json.NewEncoder(w).Encode(map[string]string{"status": "parked"})
		return
	}

	// --- Normal completion / failure ---
	// Breadcrumb before Complete, so it precedes what the workflow logs once the activity
	// completes. The node's status/result/artifactRefs are persisted authoritatively by the
	// orchestrator's UpdateNodeExecutionStatus on completion, so nothing is duplicated here.
	if h.status != nil {
		h.status.WriteExecutionLog(ctx, runID, execID, "info",
			fmt.Sprintf("Callback received: status=%s result=%s", body.Status, body.Result))
	}

	h.finishSession(ctx, runID, execID, body.Status, body.Result)
	err = h.completer.Complete(ctx, CompletionRequest{
		NodeExecutionID: execID,
		RunID:           runID,
		Status:          body.Status,
		Result:          body.Result,
		ErrorMessage:    body.ErrorMessage,
		ArtifactRefs:    body.ArtifactRefs,
		SessionID:       body.SessionID,
	})
	if err != nil {
		slog.Error("failed to complete activity", "execution_id", execID, "error", err)
		http.Error(w, "internal error", http.StatusInternalServerError)
		return
	}
	h.cache.Finish(execID)

	w.WriteHeader(http.StatusOK)
	json.NewEncoder(w).Encode(map[string]string{"status": "accepted"})
}

// verifySecret checks bearer against the hash on record for execID, resolving and caching it
// first on a cache miss. Shared by Handler and HeartbeatHandler so both endpoints authenticate
// exactly the same way. runID reaches a multi-tenant resolver that derives the execution's
// namespace from the run (this HTTP path carries no Temporal activity context to read it from); a
// resolve error fails closed to 401 rather than any cluster-wide search.
func verifySecret(ctx context.Context, cache *HashCache, resolver SecretHashResolver, runID, execID uuid.UUID, bearer string) bool {
	ok, err := checkSecret(ctx, cache, resolver, runID, execID, bearer)
	return ok && err == nil
}

// checkSecret is verifySecret that tells a wrong secret (false, nil) from a hash it could not
// recover (an error), so a caller can answer the second with a retryable status.
func checkSecret(ctx context.Context, cache *HashCache, resolver SecretHashResolver, runID, execID uuid.UUID, bearer string) (bool, error) {
	presentedHash := executor.HashSecret(bearer)
	expectedHash, state := cache.lookup(execID)
	switch {
	case state == hashFinished:
		return false, nil
	case state == hashFresh:
	case resolver == nil:
		if state == hashMissing {
			return false, nil
		}
	default:
		resolved, err := resolver.ResolveJobSecretHash(ctx, runID, execID)
		switch {
		case err == nil:
			var ok bool
			if expectedHash, ok = cache.fill(execID, resolved); !ok {
				return false, nil
			}
		case state == hashStale && !errors.Is(err, workload.ErrNotLive):
			// Only the api-server's own answer retires a hash: an outage must not fail live nodes,
			// whose final callback is not retried.
			slog.Warn("could not check a cached job secret hash again; accepting it", "execution_id", execID, "error", err)
		default:
			// Only the node's own secret may retire its hash: anyone can send a wrong secret with a
			// run id the api-server refuses, and that must not fail a live node at the next outage.
			if state == hashStale && matches(presentedHash, expectedHash) {
				cache.forgetStale(execID, expectedHash)
			}
			slog.Warn("failed to resolve job secret hash", "execution_id", execID, "error", err)
			return false, fmt.Errorf("resolve job secret hash: %w", err)
		}
	}

	return matches(presentedHash, expectedHash), nil
}

// matches compares in constant time: a length/byte-position leak here would let a caller who knows
// an execution ID brute-force its secret one byte at a time via response timing.
func matches(presentedHash, expectedHash string) bool {
	return subtle.ConstantTimeCompare([]byte(presentedHash), []byte(expectedHash)) == 1
}

// SecretVerifier checks a pod's presented secret against its execution's job-secret hash, as
// every callback route does, for a route outside this package such as the model proxy.
type SecretVerifier struct {
	cache    *HashCache
	resolver SecretHashResolver
}

// NewSecretVerifier builds a verifier over the callback routes' own cache and resolver; resolver may
// be nil.
func NewSecretVerifier(cache *HashCache, resolver SecretHashResolver) *SecretVerifier {
	return &SecretVerifier{cache: cache, resolver: resolver}
}

// VerifySecret is checkSecret: false for a wrong secret, an error for a hash it could not recover.
func (v *SecretVerifier) VerifySecret(ctx context.Context, runID, execID uuid.UUID, secret string) (bool, error) {
	return checkSecret(ctx, v.cache, v.resolver, runID, execID, secret)
}

func extractBearer(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return ""
	}
	return strings.TrimPrefix(auth, "Bearer ")
}
