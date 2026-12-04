package modelproxy

import (
	"sync"
	"time"

	"github.com/google/uuid"
)

// credentialIdleTTL bounds how long a run's credential outlives its last use; entries unused this
// long are dropped on the next Put or Get.
const credentialIdleTTL = time.Hour

type credentialEntry struct {
	credential string
	lastUsed   time.Time
}

// CredentialStore holds each run's upstream credential in memory only. It is never persisted or
// logged.
type CredentialStore struct {
	mu      sync.Mutex
	entries map[uuid.UUID]credentialEntry
	now     func() time.Time
}

// NewCredentialStore constructs an empty store reading time from now.
func NewCredentialStore(now func() time.Time) *CredentialStore {
	return &CredentialStore{entries: map[uuid.UUID]credentialEntry{}, now: now}
}

// Put stores credential for runID, replacing any earlier one (a rotated credential).
func (s *CredentialStore) Put(runID uuid.UUID, credential string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.now()
	s.sweepLocked(now)
	s.entries[runID] = credentialEntry{credential: credential, lastUsed: now}
}

// Get returns runID's credential and counts the read as use, so an active run's entry stays alive.
func (s *CredentialStore) Get(runID uuid.UUID) (string, bool) {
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
	return e.credential, true
}

func (s *CredentialStore) sweepLocked(now time.Time) {
	for id, e := range s.entries {
		if now.Sub(e.lastUsed) > credentialIdleTTL {
			delete(s.entries, id)
		}
	}
}
