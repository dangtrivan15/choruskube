package modelproxy

import (
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
)

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t = c.t.Add(d)
}

func TestCredentialStore_PutThenGet(t *testing.T) {
	s := NewCredentialStore((&fakeClock{t: time.Unix(1000, 0)}).Now)
	run := uuid.New()
	_, ok := s.Get(run)
	assert.False(t, ok)
	s.Put(run, "tok-a")
	got, ok := s.Get(run)
	assert.True(t, ok)
	assert.Equal(t, "tok-a", got)
}

func TestCredentialStore_PutOverwrites_ForARotatedCredential(t *testing.T) {
	s := NewCredentialStore((&fakeClock{t: time.Unix(1000, 0)}).Now)
	run := uuid.New()
	s.Put(run, "old")
	s.Put(run, "new")
	got, ok := s.Get(run)
	assert.True(t, ok)
	assert.Equal(t, "new", got)
}

func TestCredentialStore_IdleEntryIsDroppedAfterAnHour(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewCredentialStore(clk.Now)
	run := uuid.New()
	s.Put(run, "tok")
	clk.Advance(61 * time.Minute)
	_, ok := s.Get(run)
	assert.False(t, ok)
}

func TestCredentialStore_IdleEntryIsDroppedOnAnotherRunsPut(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewCredentialStore(clk.Now)
	s.Put(uuid.New(), "stale")
	clk.Advance(61 * time.Minute)
	s.Put(uuid.New(), "fresh")
	s.mu.Lock()
	defer s.mu.Unlock()
	assert.Len(t, s.entries, 1)
}

func TestCredentialStore_UseKeepsAnEntryAlive(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewCredentialStore(clk.Now)
	run := uuid.New()
	s.Put(run, "tok")
	clk.Advance(50 * time.Minute)
	_, ok := s.Get(run)
	assert.True(t, ok)
	clk.Advance(50 * time.Minute)
	_, ok = s.Get(run)
	assert.True(t, ok)
}

func TestCredentialStore_ConcurrentPutGet(t *testing.T) {
	s := NewCredentialStore(time.Now)
	run := uuid.New()
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); s.Put(run, "tok") }()
		go func() { defer wg.Done(); s.Get(run) }()
	}
	wg.Wait()
	got, ok := s.Get(run)
	assert.True(t, ok)
	assert.Equal(t, "tok", got)
}
