package worker

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/google/uuid"
	"go.temporal.io/sdk/client"
	tworker "go.temporal.io/sdk/worker"

	"github.com/dangtrivan15/choruskube/worker/activity"
	"github.com/dangtrivan15/choruskube/worker/agentapi"
	"github.com/dangtrivan15/choruskube/worker/callback"
	credprov "github.com/dangtrivan15/choruskube/worker/credential"
	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/github"
	"github.com/dangtrivan15/choruskube/worker/modelproxy"
	"github.com/dangtrivan15/choruskube/worker/sessionapi"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// wireExecutorCredential hands an executor that makes its own API-server calls -- a multi-tenant
// overlay resolves each execution's namespace there -- the Worker's rotating credential getter, so
// those calls carry the same live credential every other workload call does. An executor that
// resolves everything from static configuration implements no such capability, and this is a
// no-op for it.
func wireExecutorCredential(exec executor.Executor, get func() string) {
	if cc, ok := exec.(executor.CredentialConsumer); ok {
		cc.SetAPIServerCredential(get)
	}
}

// lateBoundAPI implements credential.ScopeClient by delegating to a *workload.Client that exists
// only once registration has produced the token it authenticates with. The credential provider is
// built, and its startup health check run, before the first registration call -- so attachHealth
// and the first Fleets call both happen before any run needs a scope lookup through this binding,
// which is the only reason it is safe to leave api nil until bind is called.
type lateBoundAPI struct {
	mu  sync.RWMutex
	api credprov.ScopeClient
}

func (b *lateBoundAPI) bind(api credprov.ScopeClient) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.api = api
}

func (b *lateBoundAPI) GitHubTokenScope(ctx context.Context, runID uuid.UUID) ([]string, map[string]string, error) {
	b.mu.RLock()
	api := b.api
	b.mu.RUnlock()
	if api == nil {
		return nil, nil, errors.New("GitHub token scope requested before this Worker finished registering")
	}
	return api.GitHubTokenScope(ctx, runID)
}

// runBinding tells the pod token route and the model proxy which run an execution belongs to, from
// the pending cache while this process remembers launching it, and whether it is still running,
// from the API server.
type runBinding struct {
	pending *activity.PendingCache
	api     *workload.Client
}

func (b runBinding) RunOf(execID uuid.UUID) (uuid.UUID, bool) { return b.pending.RunOf(execID) }

// ExecutionLive fails unless the API server records the execution as pending or running. Only the
// API's answer wraps modelproxy.ErrExecutionNotLive; an error getting one does not.
func (b runBinding) ExecutionLive(ctx context.Context, runID, execID uuid.UUID) error {
	ne, err := b.api.GetNodeExecution(ctx, runID, execID)
	if err != nil {
		var apiErr *workload.APIError
		if errors.As(err, &apiErr) && refusesExecution(apiErr.StatusCode) {
			return fmt.Errorf("%w: %w", modelproxy.ErrExecutionNotLive, err)
		}
		return err
	}
	if !ne.Live() {
		return fmt.Errorf("%w: status %s", modelproxy.ErrExecutionNotLive, ne.Status)
	}
	return nil
}

// refusesExecution reports whether an API status is a refusal of the execution itself. 401 (the
// Worker's own credential), 408 and 429 are not: they say nothing about the execution, and are
// answered as retryable.
func refusesExecution(status int) bool {
	switch status {
	case http.StatusUnauthorized, http.StatusRequestTimeout, http.StatusTooManyRequests:
		return false
	}
	return status >= 400 && status < 500
}

// modelCredentialSource is how a vendor's proxy re-resolves a run's credential: nil when the
// provider cannot, since a method value taken from a nil interface panics.
func modelCredentialSource(p credprov.Provider, vendor string) modelproxy.CredentialSource {
	src, ok := p.(credprov.ModelCredentialSource)
	if !ok {
		return nil
	}
	return modelproxy.CredentialSourceFunc(func(ctx context.Context, runID uuid.UUID) (string, error) {
		return src.ModelCredential(ctx, vendor, runID)
	})
}

// modelProxies is one credential store and one mounted proxy per registered vendor.
type modelProxies struct {
	stores map[string]*modelproxy.CredentialStore
	routes map[string]http.Handler
}

// buildModelProxies builds every registered vendor's store and proxy, the routes keyed by
// modelproxy.RoutePattern so the mux and the pods' base URLs agree.
func buildModelProxies(
	cfg Config, provider credprov.Provider, verifier modelproxy.SecretVerifier, runs modelproxy.LiveExecutions,
) (modelProxies, error) {
	out := modelProxies{
		stores: map[string]*modelproxy.CredentialStore{},
		routes: map[string]http.Handler{},
	}
	for vendor, v := range ModelVendors() {
		store := modelproxy.NewCredentialStore(time.Now)
		proxy, err := modelproxy.New(modelproxy.Config{
			Auth: v.Auth, Verifier: verifier, Runs: runs,
			Credentials: store, Source: modelCredentialSource(provider, vendor), Upstream: cfg.ModelUpstreams[vendor],
		})
		if err != nil {
			return modelProxies{}, fmt.Errorf("model proxy %s: %w", vendor, err)
		}
		out.stores[vendor] = store
		out.routes[modelproxy.RoutePattern(vendor)] = proxy
	}
	return out, nil
}

var _ callback.RunBinding = runBinding{}
var _ modelproxy.LiveExecutions = runBinding{}
var _ modelproxy.SecretVerifier = (*callback.SecretVerifier)(nil)

// resolveAddress picks where to reach Temporal for one Fleet. An empty result means neither
// registration nor configuration named one, which serve refuses before dialing.
func resolveAddress(f Fleet, cfg Config) string {
	if f.Endpoint != "" {
		return f.Endpoint
	}
	return cfg.TemporalAddress
}

// clientOptions builds the Temporal dial options for one Fleet. It exists as its own function
// so the TLS decision is observable in a test: the SDK auto-enables TLS whenever API-key
// credentials are present, so what stands between a plaintext Temporal and a connection that
// fails its handshake is either omitting the credentials or setting TLSDisabled.
func clientOptions(f Fleet, cfg Config, tokens *tokenCache, key string) client.Options {
	opts := client.Options{
		HostPort:          resolveAddress(f, cfg),
		Namespace:         f.Namespace,
		ConnectionOptions: client.ConnectionOptions{TLSDisabled: cfg.TemporalTLSDisabled},
	}
	// A Fleet whose Temporal has no authorizer issues no token, and the SDK reads credentials
	// being set at all -- never their contents -- as "this is Temporal Cloud, dial TLS". Setting
	// an empty one would make every such deployment fail its handshake against a plaintext
	// frontend, which is not a state TLSDisabled should have to be set to escape.
	if f.Token != "" {
		opts.Credentials = client.NewAPIKeyDynamicCredentials(credential(tokens, key))
	}
	return opts
}

// A node whose handover a stop cuts fails until a person retries it; the margin covers the launch or
// report after the handover. The stop follows the callback server's drain, so a deployment's stop
// grace period must cover both (worker/README.md).
const workerStopTimeout = activity.HandoverWait + 30*time.Second

// fleetWorkerOptions is shared by serve and worker/temporal_methods_test.go, so the options the
// test pins are the ones production actually runs. Activities only. This process never holds
// workflow code -- DAG semantics are replay-deterministic and stay on the side that deploys
// them -- so polling for workflow tasks would claim work it cannot execute.
func fleetWorkerOptions() tworker.Options {
	return tworker.Options{DisableWorkflowWorker: true, WorkerStopTimeout: workerStopTimeout}
}

// fleetKey identifies a Fleet across successive FleetProvider.Fleets calls, so a renewed
// token can be matched back to the Worker it belongs to. Namespace+TaskQueue is what makes
// a Fleet addressable in the first place, so the pair is already a stable identity.
func fleetKey(f Fleet) string {
	return f.Namespace + "|" + f.TaskQueue
}

// tokenCache holds the current Temporal credential for each Fleet this process serves. The
// renewal goroutine writes it and every Temporal SDK request reads it via a credential
// callback running on its own goroutine — mu is what makes that safe.
type tokenCache struct {
	mu     sync.RWMutex
	tokens map[string]string
}

func newTokenCache(fleets []Fleet) *tokenCache {
	tc := &tokenCache{tokens: make(map[string]string, len(fleets))}
	for _, f := range fleets {
		tc.tokens[fleetKey(f)] = f.Token
	}
	return tc
}

func (tc *tokenCache) get(key string) string {
	tc.mu.RLock()
	defer tc.mu.RUnlock()
	return tc.tokens[key]
}

func (tc *tokenCache) set(key, token string) {
	tc.mu.Lock()
	defer tc.mu.Unlock()
	tc.tokens[key] = token
}

// credentialCache holds the credential this process presents to the API server. The renewal
// goroutine writes it and every workload request reads it, so mu is what makes that safe.
type credentialCache struct {
	mu    sync.RWMutex
	value string
}

func newCredentialCache(initial string) *credentialCache {
	return &credentialCache{value: initial}
}

func (c *credentialCache) get() string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.value
}

// set ignores a blank renewal. A server that minted nothing this tick is saying "keep what you
// have"; taking it literally would revoke a credential still in use.
func (c *credentialCache) set(v string) {
	if v == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.value = v
}

// keys snapshots every Fleet key currently cached, so renewOnce can detect one dropping out
// of a later renewal response.
func (tc *tokenCache) keys() map[string]struct{} {
	tc.mu.RLock()
	defer tc.mu.RUnlock()
	out := make(map[string]struct{}, len(tc.tokens))
	for k := range tc.tokens {
		out[k] = struct{}{}
	}
	return out
}

// credential returns the Temporal API-key callback for one Fleet, reading whatever tokens
// currently holds under key. Extracted from Run so the cache-to-Temporal binding is testable
// without a real Temporal connection.
func credential(tokens *tokenCache, key string) func(context.Context) (string, error) {
	return func(context.Context) (string, error) {
		tok := tokens.get(key)
		if tok == "" {
			return "", fmt.Errorf("no cached token for fleet %s", key)
		}
		return tok, nil
	}
}

// defaultRenewalInterval applies when no served Fleet reports a positive ExpiresInSeconds.
// A FleetProvider that omits expiry still gets renewal attempts, just on a conservative,
// fixed cadence instead of one derived from a lifetime it never supplied.
const defaultRenewalInterval = 30 * time.Minute

// renewalMinInterval floors the computed cadence: a lifetime of 1-2s would otherwise divide
// down to 0, and time.NewTicker panics on a non-positive duration.
const renewalMinInterval = 30 * time.Second

// renewalMaxInterval caps the computed cadence: half a lifetime large enough to overflow
// int64 nanoseconds on conversion to time.Duration would wrap negative — the same panic.
const renewalMaxInterval = 24 * time.Hour

// rosterRefreshInterval bounds how long a Fleet created after this process started waits before
// anything polls its queue. Token lifetime governs the renewal cadence and is measured in hours,
// which is far too slow for that: a run placed on a brand-new Fleet is not claimed until the next
// tick, and it hangs rather than failing, so the wait is invisible until the activity times out.
// provider.Fleets returns the roster and the tokens in one call, so refreshing more often costs
// one extra request per interval and renews tokens early, which is harmless.
const rosterRefreshInterval = 60 * time.Second

// loopInterval is the cadence renewLoop actually runs at: whichever of the two bounds is shorter.
func loopInterval(fleets []Fleet) time.Duration {
	if r := renewalInterval(fleets); r < rosterRefreshInterval {
		return r
	}
	return rosterRefreshInterval
}

// renewalInterval is roughly half the shortest token lifetime among fleets, clamped to
// [renewalMinInterval, renewalMaxInterval] so no value of ExpiresInSeconds — including 1, or
// one large enough to overflow — can hand renewLoop a non-positive ticker duration.
func renewalInterval(fleets []Fleet) time.Duration {
	var minSeconds int64
	for _, f := range fleets {
		if f.ExpiresInSeconds <= 0 {
			continue
		}
		if minSeconds == 0 || f.ExpiresInSeconds < minSeconds {
			minSeconds = f.ExpiresInSeconds
		}
	}
	if minSeconds == 0 {
		return defaultRenewalInterval
	}

	// Clamping in seconds, before any multiplication by time.Second, is what keeps a huge
	// minSeconds from ever reaching an overflowing nanosecond multiplication.
	halfSeconds := minSeconds / 2
	switch {
	case halfSeconds <= int64(renewalMinInterval/time.Second):
		return renewalMinInterval
	case halfSeconds > int64(renewalMaxInterval/time.Second):
		return renewalMaxInterval
	default:
		return time.Duration(halfSeconds) * time.Second
	}
}

// renewOnce re-invokes provider.Fleets and swaps in each returned Fleet's token, skipping one
// that comes back empty over a still-valid cached one so a blank renewal cannot revoke a
// credential the Worker is still using. A key new to this process is added, not rejected; one
// previously cached that the provider stops returning is logged rather than silently left to
// age toward expiry. It refreshes the API server credential on the same tick, because a
// registration response carries both and only this loop ever sees a newer one.
func renewOnce(ctx context.Context, provider FleetProvider, tokens *tokenCache, creds *credentialCache) (Registration, error) {
	reg, err := provider.Fleets(ctx)
	if err != nil {
		return Registration{}, err
	}
	creds.set(reg.InternalToken)
	fleets := reg.Fleets

	before := tokens.keys()
	seen := make(map[string]struct{}, len(fleets))
	for _, f := range fleets {
		key := fleetKey(f)
		seen[key] = struct{}{}
		if f.Token == "" && tokens.get(key) != "" {
			log.Printf("fleet token renewal returned an empty token for %s; keeping the previous one", key)
			continue
		}
		// A Fleet that never had a token is the credential-free case, not a lost credential:
		// warning about it on every tick would report a healthy single-Fleet deployment as broken.
		tokens.set(key, f.Token)
	}
	for key := range before {
		if _, ok := seen[key]; !ok {
			log.Printf("fleet %s was absent from this renewal response; its cached token is not being refreshed", key)
		}
	}
	return reg, nil
}

// workloadClientResolver looks up the workload client serving one Fleet by namespace and task
// queue. fleetSupervisor satisfies it; narrowed here so the StatusClient bridge is testable.
type workloadClientResolver interface {
	workloadClientFor(namespace, taskQueue string) *workload.Client
}

var _ workloadClientResolver = (*fleetSupervisor)(nil)

// statusBridge implements callback.StatusClient by resolving execution→Fleet→workload client
// using the same pending cache the activity completer uses.
type statusBridge struct {
	pending         pendingLookup
	workloadClients workloadClientResolver
	// api serves an execution with no pending entry here: one another replica launched, or a
	// previous process before a restart. Every served Fleet shares this one client.
	api *workload.Client
}

func (b *statusBridge) GetNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (callback.NodeExecutionStatus, error) {
	wc, err := b.resolveClient(nodeExecID)
	if err != nil {
		return callback.NodeExecutionStatus{}, err
	}
	ne, err := wc.GetNodeExecution(ctx, runID, nodeExecID)
	if err != nil {
		return callback.NodeExecutionStatus{}, err
	}
	return callback.NodeExecutionStatus{Status: ne.Status}, nil
}

func (b *statusBridge) UpdateNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID, status, result, artifactRefs, podName, errorMessage string) error {
	wc, err := b.resolveClient(nodeExecID)
	if err != nil {
		return err
	}
	return wc.UpdateNodeExecution(ctx, runID, nodeExecID, workload.UpdateStatusRequest{
		Status:       status,
		Result:       result,
		ArtifactRefs: artifactRefs,
		PodName:      podName,
		ErrorMessage: errorMessage,
	})
}

func (b *statusBridge) WriteExecutionLog(ctx context.Context, runID, nodeExecID uuid.UUID, level, message string) {
	wc, err := b.resolveClient(nodeExecID)
	if err != nil {
		return
	}
	wc.WriteExecutionLog(ctx, runID, nodeExecID, level, message)
}

// FinishedSession implements callback.SessionFinisher. Best effort: a missed write leaves the session
// busy, so no claim reuses the pod, and the pod ends itself after its idle limit.
func (b *statusBridge) FinishedSession(ctx context.Context, runID, nodeExecID uuid.UUID, ok bool) {
	wc, err := b.resolveClient(nodeExecID)
	if err != nil {
		return
	}
	id, found, err := wc.SessionByExecution(ctx, runID, nodeExecID)
	if err != nil {
		log.Printf("find session of execution %s: %v", nodeExecID, err)
		return
	}
	if !found {
		return
	}
	if _, err := wc.FinishedSession(ctx, runID, id, nodeExecID, ok); err != nil {
		log.Printf("record finished session %s: %v", id, err)
	}
}

func (b *statusBridge) resolveClient(execID uuid.UUID) (*workload.Client, error) {
	p, ok := b.pending.Get(execID)
	if !ok {
		if b.api != nil {
			return b.api, nil
		}
		return nil, fmt.Errorf("no pending entry for execution %s", execID)
	}
	wc := b.workloadClients.workloadClientFor(p.Namespace, p.TaskQueue)
	if wc == nil {
		return nil, fmt.Errorf("no workload client for namespace=%s taskQueue=%s", p.Namespace, p.TaskQueue)
	}
	return wc, nil
}

// fleetSupervisor owns the Temporal Workers this process is running, one per Fleet, keyed by
// fleetKey. It exists because the roster is not fixed at startup: an organization created after
// this process booted gets a Fleet, runs in that org are dispatched to that Fleet's task queue,
// and with nobody polling it those runs sit unclaimed until the activity times out. Serving is
// therefore driven by every renewal, not only by the initial list.
type fleetSupervisor struct {
	mu     sync.Mutex
	cfg    Config
	acts   *activity.Activities
	tokens *tokenCache
	served map[string]func()
	// clients holds the Temporal client dialed for each served Fleet, keyed by fleetKey. The
	// callback completer looks a Fleet's client up here by namespace+taskQueue to complete or
	// heartbeat one of its activities on the connection its workflow was scheduled on -- the
	// same reason clientOptions dials one client per Fleet rather than sharing a single one.
	clients map[string]client.Client
	// wkClients holds the workload client for each served Fleet, keyed by fleetKey. Today all
	// Fleets share one API-server credential, so they point at the same *workload.Client; the
	// per-Fleet map keeps the addressing symmetric with Temporal's clientFor path.
	wkClients map[string]*workload.Client
	defaultWC *workload.Client
	// nsClients holds one Temporal client per served Temporal namespace, for completing or
	// heartbeating by id an execution launched under a previous Worker whose in-memory addressing
	// this process never held. By-id addressing needs only the namespace, so any client on it
	// serves; reattachClient reads this and refuses to guess when more than one namespace is served.
	nsClients map[string]client.Client
}

// serve starts a Worker for f unless one is already running for it. Idempotent by fleetKey, so
// the renewal loop can call it for every Fleet on every tick.
func (s *fleetSupervisor) serve(f Fleet) error {
	key := fleetKey(f)
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.served[key]; ok {
		return nil
	}
	// The SDK dials localhost:7233 for an empty HostPort, so without this a Fleet that neither
	// registration nor TemporalAddress gave an address would serve whatever Temporal answers there.
	if resolveAddress(f, s.cfg) == "" {
		return fmt.Errorf("no temporal address for fleet %s: registration returned no endpoint and TEMPORAL_ADDRESS is not set", f.TaskQueue)
	}
	// worker/temporal_methods_test.go repeats this dial-and-start sequence against a recording
	// fake, so an SDK call added here that the test does not repeat reaches Temporal unpinned.
	c, err := client.Dial(clientOptions(f, s.cfg, s.tokens, key))
	if err != nil {
		return fmt.Errorf("dial temporal for fleet %s: %w", f.TaskQueue, err)
	}
	w := tworker.New(c, f.TaskQueue, fleetWorkerOptions())
	activity.Register(w, s.acts)
	if err := w.Start(); err != nil {
		c.Close()
		return fmt.Errorf("start worker for fleet %s: %w", f.TaskQueue, err)
	}
	log.Printf("serving fleet: namespace=%s taskQueue=%s", f.Namespace, f.TaskQueue)
	s.served[key] = func() { w.Stop(); c.Close() }
	if s.clients != nil {
		s.clients[key] = c
	}
	if s.wkClients != nil && s.defaultWC != nil {
		s.wkClients[key] = s.defaultWC
	}
	// First client per Temporal namespace wins: any client on a namespace can complete or
	// heartbeat any of its activities by id, so a second Fleet in the same namespace needs no
	// second reattach entry.
	if s.nsClients != nil {
		if _, ok := s.nsClients[f.Namespace]; !ok {
			s.nsClients[f.Namespace] = c
		}
	}
	return nil
}

// clientFor returns the Temporal client serving namespace+taskQueue -- the same identity
// fleetKey addresses everywhere else -- or nil if this process is not (or not yet) serving that
// Fleet. Narrowed to temporalCompletions, the only Temporal surface the completer may use; see
// clientResolver.
func (s *fleetSupervisor) clientFor(namespace, taskQueue string) temporalCompletions {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.clients[fleetKey(Fleet{Namespace: namespace, TaskQueue: taskQueue})]
}

// workloadClientFor returns the workload client serving namespace+taskQueue, or nil if this
// process is not serving that Fleet.
func (s *fleetSupervisor) workloadClientFor(namespace, taskQueue string) *workload.Client {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.wkClients[fleetKey(Fleet{Namespace: namespace, TaskQueue: taskQueue})]
}

// stopAll stops every Fleet's Worker at once: each stop may wait out a node's handover, and a
// deployment's stop grace period is sized for one such wait, not one per Fleet.
func (s *fleetSupervisor) stopAll() {
	s.mu.Lock()
	defer s.mu.Unlock()
	var wg sync.WaitGroup
	for _, stop := range s.served {
		wg.Add(1)
		go func() {
			defer wg.Done()
			stop()
		}()
	}
	wg.Wait()
	s.served = map[string]func(){}
	s.clients = map[string]client.Client{}
	s.wkClients = map[string]*workload.Client{}
	s.nsClients = map[string]client.Client{}
}

// reattachClient returns a Temporal client for completing or heartbeating by id an execution this
// Worker never launched -- a previous Worker did, before a restart -- together with the Temporal
// namespace it serves. See clientResolver.reattachClient for why the namespace alone suffices and
// why serving more than one is refused rather than guessed.
func (s *fleetSupervisor) reattachClient() (temporalCompletions, string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.nsClients) != 1 {
		return nil, "", fmt.Errorf("reattach needs exactly one served Temporal namespace, have %d", len(s.nsClients))
	}
	for ns, cl := range s.nsClients {
		return cl, ns, nil
	}
	return nil, "", errors.New("unreachable")
}

func (s *fleetSupervisor) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.served)
}

// renewLoop calls renewOnce on a ticker until ctx is cancelled. A failed renewal is logged
// and retried on the next tick rather than tearing the Worker down: the token already cached
// is still valid for the remaining half of its life, so a transient failure here costs
// nothing until it has happened enough times to exhaust that slack.
func renewLoop(ctx context.Context, provider FleetProvider, tokens *tokenCache, creds *credentialCache, interval time.Duration, sup *fleetSupervisor) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			reg, err := renewOnce(ctx, provider, tokens, creds)
			if err != nil {
				log.Printf("fleet token renewal failed, will retry next interval: %v", err)
				continue
			}
			// A Fleet can appear between ticks — a new organization is provisioned one, and
			// its runs dispatch to a queue nobody polls until we start serving it. Failing to
			// start one Fleet must not stop the others, so this logs and moves on.
			if sup == nil {
				continue
			}
			for _, f := range reg.Fleets {
				if err := sup.serve(f); err != nil {
					log.Printf("could not start serving fleet %s: %v", f.TaskQueue, err)
				}
			}
		}
	}
}

// Run serves every Fleet the provider returns until ctx is cancelled. One Temporal Worker
// is started per Fleet: a Worker polls exactly one task queue in one namespace, so serving
// N Fleets means N of them in this process.
func Run(ctx context.Context, cfg Config) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	cfg = cfg.withDefaults()

	// The provider is built, and its startup health check run, before the first Fleets call: a
	// TokenFleetProvider's registration now carries that check's report, so it must exist before
	// registration happens. It therefore gets the credential as a getter over this cache, never a
	// value, and its scope client binds to the real workload client only once registration has
	// produced that credential -- see lateBoundAPI.
	credentials := newCredentialCache("")
	apiBinding := &lateBoundAPI{}
	provider := cfg.CredentialPlane.New(PlaneDeps{API: apiBinding, Credential: credentials.get})
	monitor := newHealthMonitor(provider, healthCheckInterval)
	monitor.checkNow(ctx)
	if tfp, ok := cfg.Provider.(*TokenFleetProvider); ok {
		tfp.attachHealth(monitor.latest)
		tfp.attachCredentialSource(cfg.CredentialPlane.Source)
	}

	reg, err := cfg.Provider.Fleets(ctx)
	if err != nil {
		return fmt.Errorf("resolve fleets: %w", err)
	}
	fleets := reg.Fleets
	if len(fleets) == 0 {
		return errors.New("no fleets to serve")
	}
	// Blank here is different from blank on a renewal: there is no cached credential to keep, so
	// every workload call would carry an empty bearer and be refused one node at a time.
	if reg.InternalToken == "" {
		return errors.New("no API server credential resolved: registration minted none and WORKER_INTERNAL_TOKEN is unset")
	}
	credentials.set(reg.InternalToken)
	wc := workload.NewClient(cfg.APIServerURL, credentials.get, nil)
	apiBinding.bind(wc)

	// Activities gets a HashCache so the callback server started below can verify an agent's
	// completion POST without a network round trip to re-resolve it.
	hashCache := callback.NewHashCache()
	acts := activity.NewWithExecutor(wc, cfg.Executor, hashCache)
	// Late-bound: the credential is minted at registration above and rotated by renewLoop, so
	// an executor that calls the API server itself must read it live, never capture it here.
	wireExecutorCredential(cfg.Executor, credentials.get)
	// Required: ExecuteAINodeFromSnapshot rejects an empty value rather than
	// launching a pod that cannot report back. Passing nil for the HTTP client selects the
	// package's 30s-timeout default; http.DefaultClient has no timeout and must not be used.
	acts.CallbackURL = cfg.CallbackURL
	acts.SetCredentials(provider)
	acts.SetGitHub(github.New(cfg.GitHubAPIURL))
	acts.SetIdleLimit(cfg.SessionIdleLimit)

	tokens := newTokenCache(fleets)

	sup := &fleetSupervisor{
		cfg: cfg, acts: acts, tokens: tokens,
		served:    map[string]func(){},
		clients:   map[string]client.Client{},
		wkClients: map[string]*workload.Client{},
		defaultWC: wc,
		nsClients: map[string]client.Client{},
	}
	defer sup.stopAll()

	completer := newActivityCompleter(acts.Pending, sup)
	sc := &statusBridge{pending: acts.Pending, workloadClients: sup, api: wc}
	// A node a warm pod serves has no Secret of its own for the executor to read back: the pod
	// minted its secret, so only the API server holds the hash.
	resolver := callback.WithAPIFallback(cfg.Executor, wc)
	cbHandler := callback.NewHandler(hashCache, resolver, completer, sc)
	hbHandler := callback.NewHeartbeatHandler(hashCache, resolver, completer)
	binding := runBinding{pending: acts.Pending, api: wc}
	tokenHandler := callback.NewGitHubTokenHandler(hashCache, resolver, binding, provider)
	proxies, err := buildModelProxies(cfg, provider, callback.NewSecretVerifier(hashCache, resolver), binding)
	if err != nil {
		return err
	}
	acts.SetModelCredentials(proxies.stores)
	agentAPI, err := agentapi.New(agentapi.Config{
		Upstream:   cfg.APIServerURL,
		Credential: credentials.get,
		Verifier:   callback.NewSecretVerifier(hashCache, resolver),
	})
	if err != nil {
		return fmt.Errorf("agent api proxy: %w", err)
	}
	sessionAPI, err := sessionapi.New(sessionapi.Config{Registry: wc})
	if err != nil {
		return fmt.Errorf("session api: %w", err)
	}
	cbServer := callback.NewServer(cfg.CallbackPort, cbHandler, hbHandler, tokenHandler, agentAPI, sessionAPI, proxies.routes, cfg.ModelProxyDrainTimeout)
	if err := cbServer.Listen(); err != nil {
		return fmt.Errorf("callback server: %w", err)
	}
	go func() {
		if err := cbServer.Serve(); err != nil {
			log.Printf("callback server failed: %v", err)
		}
	}()
	// A context of its own, not ctx: ctx is already Done by the time this runs, so deriving
	// Shutdown's deadline from it would hand Shutdown an expired context and force every
	// in-flight callback closed instead of draining it.
	defer func() {
		if err := cbServer.Shutdown(context.Background()); err != nil {
			log.Printf("callback server shutdown: %v", err)
		}
	}()

	// A Fleet that cannot be served at startup is fatal, because it means the configured
	// deployment is wrong (bad address, bad credential) rather than merely incomplete. The
	// renewal loop treats the same failure as retryable, since by then the process is already
	// serving work and one unreachable Fleet must not take the others down.
	for _, f := range fleets {
		if err := sup.serve(f); err != nil {
			return err
		}
	}

	// Renew before tokens expire. Without this the Worker keeps polling with a lapsed
	// credential, and — because revocation is implemented by refusing to reissue — revoking
	// a Worker would have no effect at all. wg.Wait below guarantees both goroutines have
	// fully exited before Run returns, so neither can outlive the process that started it.
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		renewLoop(ctx, cfg.Provider, tokens, credentials, loopInterval(fleets), sup)
	}()
	go func() {
		defer wg.Done()
		monitor.run(ctx)
	}()

	<-ctx.Done()
	wg.Wait()
	return nil
}
