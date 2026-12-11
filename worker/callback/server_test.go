package callback

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// testModelPattern has the wildcards every model-proxy pattern carries.
const testModelPattern = "/api/v1/model/test/{run}/{exec}/{rest...}"

// modelRoute mounts h at testModelPattern; a nil h mounts nothing.
func modelRoute(h http.Handler) map[string]http.Handler {
	if h == nil {
		return nil
	}
	return map[string]http.Handler{testModelPattern: h}
}

func newTestServer(t *testing.T, modelRoutes map[string]http.Handler, drain, base time.Duration) (*Server, string) {
	t.Helper()
	s := NewServer(0, NewHandler(NewHashCache(), nil, &mockCompleter{}, nil), NewHeartbeatHandler(NewHashCache(), nil, &mockHeartbeater{}), nil, nil, nil, modelRoutes, drain)
	s.baseBound = base
	require.NoError(t, s.Listen())
	go func() { _ = s.Serve() }()
	t.Cleanup(func() { _ = s.Shutdown(context.Background()) })
	return s, "http://" + s.ln.Addr().String()
}

func TestServer_routesEachModelPattern(t *testing.T) {
	var gotRun, gotExec, gotRest string
	_, base := newTestServer(t, map[string]http.Handler{
		testModelPattern: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			gotRun, gotExec, gotRest = r.PathValue("run"), r.PathValue("exec"), r.PathValue("rest")
			w.WriteHeader(http.StatusTeapot)
		}),
		"/api/v1/model/other/{run}/{exec}/{rest...}": http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusAccepted)
		}),
	}, 0, time.Second)

	resp, err := http.Post(base+"/api/v1/model/test/r1/e1/v1/messages", "application/json", nil)
	require.NoError(t, err)
	defer resp.Body.Close()
	assert.Equal(t, http.StatusTeapot, resp.StatusCode)
	assert.Equal(t, []string{"r1", "e1", "v1/messages"}, []string{gotRun, gotExec, gotRest})

	other, err := http.Post(base+"/api/v1/model/other/r1/e1/v1/messages", "application/json", nil)
	require.NoError(t, err)
	defer other.Body.Close()
	assert.Equal(t, http.StatusAccepted, other.StatusCode)
}

func TestServer_withoutModelRoutesServesNone(t *testing.T) {
	for name, routes := range map[string]map[string]http.Handler{"nil": nil, "empty": {}} {
		_, base := newTestServer(t, routes, 0, time.Second)

		resp, err := http.Post(base+"/api/v1/model/test/r1/e1/v1/messages", "application/json", nil)
		require.NoError(t, err)
		_ = resp.Body.Close()

		assert.Equal(t, http.StatusNotFound, resp.StatusCode, name)
	}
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
func TestServer_shutdownDrainsAnInFlightModelStream(t *testing.T) {
	started, ended := make(chan struct{}), make(chan time.Time, 1)
	s, base := newTestServer(t, modelRoute(streamHandler(started, ended, time.Second)), 2*time.Second, 200*time.Millisecond)

	resp, err := http.Get(base + "/api/v1/model/test/r1/e1/v1/messages")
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
	}, 2*time.Second, 5*time.Millisecond)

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
	s, base := newTestServer(t, modelRoute(h), 0, 200*time.Millisecond)
	t.Cleanup(func() { close(release) })

	resp, err := http.Get(base + "/api/v1/model/test/r1/e1/v1/messages")
	require.NoError(t, err)
	defer resp.Body.Close()
	<-started

	begin := time.Now()
	err = s.Shutdown(context.Background())

	assert.ErrorIs(t, err, context.DeadlineExceeded)
	assert.Less(t, time.Since(begin), 2*time.Second)
}

func TestNewServer_RoutesInternalToAgentAPI(t *testing.T) {
	var gotPath string
	agentAPI := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		w.WriteHeader(http.StatusTeapot)
	})
	s := NewServer(0, NewHandler(NewHashCache(), nil, &mockCompleter{}, nil), NewHeartbeatHandler(NewHashCache(), nil, &mockHeartbeater{}), nil, agentAPI, nil, nil, 0)
	require.NoError(t, s.Listen())
	go func() { _ = s.Serve() }()
	t.Cleanup(func() { _ = s.Shutdown(context.Background()) })

	resp, err := http.Get("http://" + s.ln.Addr().String() + "/internal/runs/x/node-executions/y/z")
	require.NoError(t, err)
	defer resp.Body.Close()
	require.Equal(t, http.StatusTeapot, resp.StatusCode)
	require.Equal(t, "/internal/runs/x/node-executions/y/z", gotPath)
}

func TestNewServer_MountsSessionAPI(t *testing.T) {
	session := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	s := NewServer(0, NewHandler(NewHashCache(), nil, &mockCompleter{}, nil), NewHeartbeatHandler(NewHashCache(), nil, &mockHeartbeater{}), nil, nil, session, nil, 0)
	rec := httptest.NewRecorder()
	s.httpServer.Handler.ServeHTTP(rec, httptest.NewRequest("GET", "/api/v1/session/work", nil))
	if rec.Code != http.StatusTeapot {
		t.Fatalf("session route not mounted: %d", rec.Code)
	}
}

// longPoll holds each request open until stopped, as the session channel's /work does.
type longPoll struct {
	polling chan struct{}
	stop    chan struct{}
}

func (p *longPoll) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	close(p.polling)
	select {
	case <-p.stop:
		w.WriteHeader(http.StatusNoContent)
	case <-time.After(time.Minute):
		w.WriteHeader(http.StatusTeapot)
	}
}

func (p *longPoll) Stop() { close(p.stop) }

// An idle warm pod always has a poll open; shutdown must answer it rather than wait it out, while
// still draining every other request.
func TestServer_ShutdownAnswersAnOpenSessionPoll(t *testing.T) {
	poll := &longPoll{polling: make(chan struct{}), stop: make(chan struct{})}
	s := NewServer(0, NewHandler(NewHashCache(), nil, &mockCompleter{}, nil), NewHeartbeatHandler(NewHashCache(), nil, &mockHeartbeater{}), nil, nil, poll, nil, 0)
	s.baseBound = 5 * time.Second
	require.NoError(t, s.Listen())
	go func() { _ = s.Serve() }()

	got := make(chan int, 1)
	go func() {
		resp, err := http.Get("http://" + s.ln.Addr().String() + "/api/v1/session/work")
		if err != nil {
			got <- 0
			return
		}
		resp.Body.Close()
		got <- resp.StatusCode
	}()
	<-poll.polling

	start := time.Now()
	require.NoError(t, s.Shutdown(context.Background()))
	assert.Less(t, time.Since(start), 2*time.Second)
	assert.Equal(t, http.StatusNoContent, <-got)
}
