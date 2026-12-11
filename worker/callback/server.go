package callback

import (
	"context"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"time"

	"github.com/dangtrivan15/choruskube/worker/agentapi"
	"github.com/dangtrivan15/choruskube/worker/sessionapi"
)

// shutdownTimeout bounds how long Shutdown waits for in-flight callbacks to finish before
// forcing the listener closed.
const shutdownTimeout = 10 * time.Second

// Server is the Worker's HTTP callback server: the endpoints agent pods call to report
// completion and heartbeats.
type Server struct {
	httpServer *http.Server
	ln         net.Listener
	drain      time.Duration
	baseBound  time.Duration
}

// NewServer builds a Server listening on port, routing /api/v1/callback, /api/v1/heartbeat and
// /api/v1/github-token to handler, heartbeat and githubToken respectively, and each modelRoutes
// pattern to its handler. agentAPI serves agentapi.RoutePattern and sessionAPI sessionapi.RoutePattern.
// A nil githubToken, agentAPI or sessionAPI, or a nil or empty modelRoutes, leaves those routes unserved. drain is how long Shutdown lets an in-flight model-proxy call finish.
func NewServer(port int, handler *Handler, heartbeat *HeartbeatHandler, githubToken, agentAPI, sessionAPI http.Handler, modelRoutes map[string]http.Handler, drain time.Duration) *Server {
	mux := http.NewServeMux()
	mux.Handle("/api/v1/callback", handler)
	mux.Handle("/api/v1/heartbeat", heartbeat)
	if githubToken != nil {
		mux.Handle("/api/v1/github-token", githubToken)
	}
	if agentAPI != nil {
		mux.Handle(agentapi.RoutePattern, agentAPI)
	}
	if sessionAPI != nil {
		mux.Handle(sessionapi.RoutePattern, sessionAPI)
	}
	for pattern, h := range modelRoutes {
		mux.Handle(pattern, h)
	}
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	// ReadTimeout and WriteTimeout stay zero: either would cut a streamed model response short.
	httpServer := &http.Server{
		Addr:    fmt.Sprintf(":%d", port),
		Handler: mux,
	}
	// Without it, shutdown waits out each idle pod's open poll before it can stop polling Temporal.
	if st, ok := sessionAPI.(interface{ Stop() }); ok {
		httpServer.RegisterOnShutdown(st.Stop)
	}
	return &Server{httpServer: httpServer, drain: drain, baseBound: shutdownTimeout}
}

// Listen binds the server socket. Call it before Serve so a port conflict surfaces as an error
// to the caller rather than disappearing inside a goroutine.
func (s *Server) Listen() error {
	ln, err := net.Listen("tcp", s.httpServer.Addr)
	if err != nil {
		return fmt.Errorf("callback server bind %s: %w", s.httpServer.Addr, err)
	}
	s.ln = ln
	slog.Info("callback server listening", "addr", ln.Addr())
	return nil
}

// Serve blocks accepting connections on the listener opened by Listen. Callers run it in its
// own goroutine after Listen returns successfully.
func (s *Server) Serve() error {
	if err := s.httpServer.Serve(s.ln); err != nil && err != http.ErrServerClosed {
		return fmt.Errorf("callback server: %w", err)
	}
	return nil
}

// Shutdown gracefully stops the server, bounded by max(shutdownTimeout, drain) regardless of
// ctx's own deadline — an agent pod stuck mid-callback must not block process exit indefinitely.
func (s *Server) Shutdown(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, max(s.baseBound, s.drain))
	defer cancel()
	return s.httpServer.Shutdown(ctx)
}
