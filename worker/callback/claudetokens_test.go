package callback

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

func TestClaudeTokens_PutThenGet(t *testing.T) {
	s := NewClaudeTokens((&fakeClock{t: time.Unix(1000, 0)}).Now)
	run := uuid.New()
	_, ok := s.Get(run)
	assert.False(t, ok)
	s.Put(run, "tok-a")
	got, ok := s.Get(run)
	assert.True(t, ok)
	assert.Equal(t, "tok-a", got)
}

func TestClaudeTokens_PutOverwrites_ForARotatedToken(t *testing.T) {
	s := NewClaudeTokens((&fakeClock{t: time.Unix(1000, 0)}).Now)
	run := uuid.New()
	s.Put(run, "old")
	s.Put(run, "new")
	got, ok := s.Get(run)
	assert.True(t, ok)
	assert.Equal(t, "new", got)
}

func TestClaudeTokens_IdleEntryIsDroppedAfterAnHour(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewClaudeTokens(clk.Now)
	run := uuid.New()
	s.Put(run, "tok")
	clk.Advance(61 * time.Minute)
	_, ok := s.Get(run)
	assert.False(t, ok)
}

func TestClaudeTokens_IdleEntryIsDroppedOnAnotherRunsPut(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewClaudeTokens(clk.Now)
	s.Put(uuid.New(), "stale")
	clk.Advance(61 * time.Minute)
	s.Put(uuid.New(), "fresh")
	s.mu.Lock()
	defer s.mu.Unlock()
	assert.Len(t, s.entries, 1)
}

func TestClaudeTokens_UseKeepsAnEntryAlive(t *testing.T) {
	clk := &fakeClock{t: time.Unix(1000, 0)}
	s := NewClaudeTokens(clk.Now)
	run := uuid.New()
	s.Put(run, "tok")
	clk.Advance(50 * time.Minute)
	_, ok := s.Get(run)
	assert.True(t, ok)
	clk.Advance(50 * time.Minute)
	_, ok = s.Get(run)
	assert.True(t, ok)
}

func TestClaudeTokens_ConcurrentPutGet(t *testing.T) {
	s := NewClaudeTokens(time.Now)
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

func TestExecutionLiveStatus(t *testing.T) {
	for status, want := range map[string]bool{
		"pending": true, "running": true,
		"paused": false, "awaiting_human": false, "finalizing": false, "completed": false,
		"failed": false, "skipped": false, "invalidated": false, "": false,
	} {
		assert.Equal(t, want, ExecutionLiveStatus(status), "status %q", status)
	}
}
