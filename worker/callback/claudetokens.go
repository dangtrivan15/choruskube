package callback

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/google/uuid"
)

// claudeTokenIdleTTL bounds how long a run's token outlives its last use; entries unused this
// long are dropped on the next Put or Get.
const claudeTokenIdleTTL = time.Hour

type claudeTokenEntry struct {
	token    string
	lastUsed time.Time
}

// ClaudeTokens holds each run's Claude token in memory only. It is never persisted or logged.
type ClaudeTokens struct {
	mu      sync.Mutex
	entries map[uuid.UUID]claudeTokenEntry
	now     func() time.Time
}

// NewClaudeTokens constructs an empty store reading time from now.
func NewClaudeTokens(now func() time.Time) *ClaudeTokens {
	return &ClaudeTokens{entries: map[uuid.UUID]claudeTokenEntry{}, now: now}
}

// Put stores token for runID, replacing any earlier one (a rotated token).
func (s *ClaudeTokens) Put(runID uuid.UUID, token string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.sweepLocked(now)
	s.entries[runID] = claudeTokenEntry{token: token, lastUsed: now}
}

// Get returns runID's token and counts the read as use, so an active run's entry stays alive.
func (s *ClaudeTokens) Get(runID uuid.UUID) (string, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.sweepLocked(now)
	e, ok := s.entries[runID]
	if !ok {
		return "", false
	}
	e.lastUsed = now
	s.entries[runID] = e
	return e.token, true
}

func (s *ClaudeTokens) sweepLocked(now time.Time) {
	for id, e := range s.entries {
		if now.Sub(e.lastUsed) > claudeTokenIdleTTL {
			delete(s.entries, id)
		}
	}
}

// ErrExecutionNotLive is wrapped by an ExecutionLive error that is the API's answer: a non-live
// status, or a refusal of the execution. Any other error means the API could not be asked, which
// the Claude route answers with a retryable 503 so an API blip does not fail a live agent.
var ErrExecutionNotLive = errors.New("execution is not live")

// LiveExecutions says whether an execution may still call Claude.
type LiveExecutions interface {
	RunBinding // RunOf: in memory, launched by this process and not yet completed
	// ExecutionLive fails unless execID belongs to runID and the API server records it as pending or running.
	ExecutionLive(ctx context.Context, runID, execID uuid.UUID) error
}

// ExecutionLiveStatus reports whether status means the execution's pod may still be working.
// It is an allowlist so a status added later fails closed.
func ExecutionLiveStatus(status string) bool {
	return status == "pending" || status == "running"
}
