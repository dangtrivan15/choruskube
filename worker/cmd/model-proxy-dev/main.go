// Command model-proxy-dev serves the Worker's Anthropic model proxy alone, for live checks that
// must authenticate through it as an agent pod does. The real token lives only in this process.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/worker"
	"github.com/dangtrivan15/choruskube/worker/anthropic"
	"github.com/dangtrivan15/choruskube/worker/callback"
	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/modelproxy"
)

// staticRuns admits the one seeded execution of the one seeded run, always live.
type staticRuns struct{ run, exec uuid.UUID }

func (s staticRuns) RunOf(execID uuid.UUID) (uuid.UUID, bool) { return s.run, execID == s.exec }

func (s staticRuns) ExecutionLive(_ context.Context, runID, execID uuid.UUID) error {
	if runID != s.run || execID != s.exec {
		return modelproxy.ErrExecutionNotLive
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "model-proxy-dev:", err)
		os.Exit(1)
	}
}

func run() error {
	out := flag.String("out", "", "file to write {base_url, secret} to (mode 0600)")
	listen := flag.String("listen", "127.0.0.1:0", "address to listen on")
	flag.Parse()
	if *out == "" {
		return errors.New("-out is required")
	}
	token := os.Getenv("MODEL_PROXY_DEV_TOKEN")
	if token == "" {
		return errors.New("MODEL_PROXY_DEV_TOKEN is not set")
	}
	upstream := worker.ModelUpstreamsFromEnv(os.Getenv)[anthropic.Vendor]
	// The proxy logs through slog; the live script greps stderr for its blocked-path warning.
	slog.SetDefault(slog.New(slog.NewTextHandler(os.Stderr, nil)))

	secret, hash, err := executor.GenerateJobSecret()
	if err != nil {
		return fmt.Errorf("generate secret: %w", err)
	}
	runs := staticRuns{run: uuid.New(), exec: uuid.New()}
	cache := callback.NewHashCache()
	cache.Put(runs.exec, hash)
	tokens := modelproxy.NewCredentialStore(time.Now)
	tokens.Put(runs.run, token)

	proxy, err := modelproxy.New(modelproxy.Config{
		Auth: anthropic.Auth{}, Verifier: callback.NewSecretVerifier(cache, nil), Runs: runs,
		Credentials: tokens, Upstream: upstream,
	})
	if err != nil {
		return fmt.Errorf("build model proxy: %w", err)
	}
	mux := http.NewServeMux()
	mux.Handle(modelproxy.RoutePattern(anthropic.Vendor), proxy)

	ln, err := net.Listen("tcp", *listen)
	if err != nil {
		return fmt.Errorf("listen %s: %w", *listen, err)
	}
	cfg, err := json.Marshal(map[string]string{
		"base_url": modelproxy.BaseURL("http://"+ln.Addr().String(), anthropic.Vendor, runs.run, runs.exec),
		"secret":   secret,
	})
	if err != nil {
		return fmt.Errorf("encode config: %w", err)
	}
	if err := os.WriteFile(*out, cfg, 0o600); err != nil {
		return fmt.Errorf("write %s: %w", *out, err)
	}
	// WriteFile keeps an existing file's mode, so a looser pre-existing -out is tightened here.
	if err := os.Chmod(*out, 0o600); err != nil {
		return fmt.Errorf("chmod %s: %w", *out, err)
	}
	fmt.Fprintf(os.Stderr, "listening on %s\n", ln.Addr())

	srv := &http.Server{Handler: mux}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	go func() {
		<-ctx.Done()
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutdown)
	}()
	if err := srv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return fmt.Errorf("serve: %w", err)
	}
	return nil
}
