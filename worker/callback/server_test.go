package callback

import (
	"context"
	"io"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newTestServer(t *testing.T, claude http.Handler, drain, base time.Duration) (*Server, string) {
	t.Helper()
	s := NewServer(0, NewHandler(NewHashCache(), nil, &mockCompleter{}, nil), NewHeartbeatHandler(NewHashCache(), nil, &mockHeartbeater{}), nil, claude, drain)
	s.baseBound = base
	require.NoError(t, s.Listen())
	go func() { _ = s.Serve() }()
	t.Cleanup(func() { _ = s.Shutdown(context.Background()) })
	return s, "http://" + s.ln.Addr().String()
}

func TestServer_routesTheClaudePath(t *testing.T) {
	var gotRun, gotExec, gotRest string
	_, base := newTestServer(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotRun, gotExec, gotRest = r.PathValue("run"), r.PathValue("exec"), r.PathValue("rest")
		w.WriteHeader(http.StatusTeapot)
	}), 0, time.Second)

	resp, err := http.Post(base+"/api/v1/claude/r1/e1/v1/messages", "application/json", nil)
	require.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusTeapot, resp.StatusCode)
	assert.Equal(t, []string{"r1", "e1", "v1/messages"}, []string{gotRun, gotExec, gotRest})
}

func TestServer_withoutAClaudeHandlerDoesNotServeThePath(t *testing.T) {
	_, base := newTestServer(t, nil, 0, time.Second)

	resp, err := http.Post(base+"/api/v1/claude/r1/e1/v1/messages", "application/json", nil)
	require.NoError(t, err)
	defer resp.Body.Close()

	assert.Equal(t, http.StatusNotFound, resp.StatusCode)
}

func TestServer_setsNoReadOrWriteTimeout(t *testing.T) {
	s, _ := newTestServer(t, nil, 0, time.Second)

	assert.Zero(t, s.httpServer.ReadTimeout)
	assert.Zero(t, s.httpServer.WriteTimeout)
}

// streamHandler writes one event, then a second after hold, recording when the stream ended.
func streamHandler(started chan<- struct{}, ended chan<- time.Time, hold time.Duration) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, "event: one\n")
		w.(http.Flusher).Flush()
		close(started)
		time.Sleep(hold)
		_, _ = io.WriteString(w, "event: two\n")
		ended <- time.Now()
	})
}

// The stream outlives the base bound but not the drain, as a model response outlives 10 s but not
// the drain limit in production.
func TestServer_shutdownDrainsAnInFlightClaudeStream(t *testing.T) {
	started, ended := make(chan struct{}), make(chan time.Time, 1)
	s, base := newTestServer(t, streamHandler(started, ended, time.Second), 2*time.Second, 200*time.Millisecond)

	resp, err := http.Get(base + "/api/v1/claude/r1/e1/v1/messages")
	require.NoError(t, err)
	defer resp.Body.Close()
	<-started

	done := make(chan error, 1)
	var returned time.Time
	go func() {
		err := s.Shutdown(context.Background())
		returned = time.Now()
		done <- err
	}()

	// The listener closes first, so a new connection must be refused while the stream drains.
	require.Eventually(t, func() bool {
		c, err := net.DialTimeout("tcp", s.ln.Addr().String(), 100*time.Millisecond)
		if err == nil {
			_ = c.Close()
		}
		return err != nil
	}, 150*time.Millisecond, 5*time.Millisecond)

	body, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	assert.Equal(t, "event: one\nevent: two\n", string(body))

	require.NoError(t, <-done)
	assert.False(t, returned.Before(<-ended), "Shutdown returned before the stream ended")
}

func TestServer_shutdownWithoutDrainStillBoundedAt10s(t *testing.T) {
	started, release := make(chan struct{}), make(chan struct{})
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		close(started)
		<-release
	})
	s, base := newTestServer(t, h, 0, 200*time.Millisecond)
	t.Cleanup(func() { close(release) })

	resp, err := http.Get(base + "/api/v1/claude/r1/e1/v1/messages")
	require.NoError(t, err)
	defer resp.Body.Close()
	<-started

	begin := time.Now()
	err = s.Shutdown(context.Background())

	assert.ErrorIs(t, err, context.DeadlineExceeded)
	assert.Less(t, time.Since(begin), 2*time.Second)
}
