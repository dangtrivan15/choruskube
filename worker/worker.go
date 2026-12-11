// Package worker runs ChorusKube agent steps as Temporal activities.
//
// A Worker serves one or more Fleets. A Fleet is an addressable place work runs: a
// Temporal namespace plus a task queue. Where that list comes from is the caller's
// choice — see FleetProvider — so a deployment can hold its Fleet in a config file or
// obtain it from a service without this package knowing which.
package worker

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/dangtrivan15/choruskube/worker/activity"
	"github.com/dangtrivan15/choruskube/worker/executor"
)

// Fleet is one addressable place this Worker serves.
type Fleet struct {
	Namespace string
	TaskQueue string
	// Token authenticates this Worker to Temporal for Namespace.
	Token string
	// WorkerID identifies this process to the issuing service. Informational.
	WorkerID string
	// Endpoint overrides Config.TemporalAddress for this Fleet when non-empty; empty falls back
	// to TemporalAddress, and a Worker with neither fails at dial time. A deployment that fronts
	// Temporal with a proxy sets this rather than teaching every Worker where Temporal lives.
	Endpoint string
	// ExpiresInSeconds is the lifetime of Token in seconds. Renewal logic uses it to
	// refresh before Token lapses.
	ExpiresInSeconds int64
}

// Registration is everything one call to a FleetProvider learns: which Fleets this process
// serves, and the credential it presents on the API server's application routes.
//
// InternalToken is a process fact, not a per-Fleet one -- one process makes one client's worth of
// application calls however many Fleets it serves -- so it lives here rather than on Fleet, where
// two disagreeing entries would have no resolution rule.
type Registration struct {
	Fleets []Fleet
	// InternalToken authenticates this process to the API server's /worker/** routes. Each
	// provider resolves its own: a registering provider takes the server's minted credential and
	// falls back to the token it registered with, a static one takes a configured value. Empty is
	// fatal at startup -- see Run -- because there is no cached credential to fall back on.
	InternalToken string
}

// FleetProvider supplies this process's registration. It is called at startup and on every
// renewal tick; a provider that talks to a service should apply its own timeout.
type FleetProvider interface {
	Fleets(ctx context.Context) (Registration, error)
}

// Config is everything Run needs.
type Config struct {
	// TemporalAddress is the Temporal frontend to dial, overridden by a non-empty Fleet.Endpoint
	// from registration. Required on the static (*StaticFleetProvider) path, which has no other
	// source; otherwise enforced at dial time when Endpoint comes back empty -- see resolveAddress.
	TemporalAddress string
	APIServerURL    string
	// CallbackURL is passed through to activity.Activities.CallbackURL. Required because
	// ExecuteAINodeFromSnapshot rejects an empty value rather than launching a pod that
	// cannot report back.
	CallbackURL string
	// TemporalTLSDisabled turns off TLS on the Temporal connection. It defaults to false
	// because a Fleet credential is a bearer token: the SDK auto-enables TLS whenever API-key
	// credentials are set, and silently downgrading that would put the token on the wire in
	// clear. Set it only for a Temporal that genuinely serves plaintext gRPC, such as a local
	// stack or an in-cluster frontend with no TLS listener; a deployment that needs it and
	// omits it fails to connect rather than leaking.
	TemporalTLSDisabled bool
	Provider            FleetProvider
	// CallbackPort is the port the Worker's own callback server listens on. Zero defaults to
	// defaultCallbackPort; see withDefaults.
	CallbackPort int
	// Executor launches and manages each node execution's workload. Required: Validate
	// rejects a nil Executor.
	Executor executor.Executor
	// CredentialPlane supplies this Worker's credentials. Required, with no default: Validate
	// rejects a zero value rather than guessing where a Worker's credentials come from. The
	// open-source binary always passes LocalCredentialPlane; an embedding binary may supply its
	// own.
	CredentialPlane CredentialPlane
	// GitHubAPIURL is the GitHub API root for the Worker's own GitHub calls.
	GitHubAPIURL string
	// ModelUpstreams is where the Worker's model proxy forwards each vendor's calls, keyed by
	// vendor id. A missing or blank entry means that vendor's default upstream.
	ModelUpstreams map[string]string
	// ModelProxyDrainTimeout is how long shutdown lets an in-flight model call finish. Zero means
	// defaultModelProxyDrainTimeout.
	ModelProxyDrainTimeout time.Duration
	// SessionIdleLimit is how long a warm pod waits for its run's next node before it ends itself.
	// Zero means activity.DefaultIdleLimit; anything but a whole number of seconds fails Validate.
	SessionIdleLimit time.Duration
}

// defaultModelProxyDrainTimeout is the agent CLI's default API timeout: a call it has not given up
// on is one shutdown should not cut off.
const defaultModelProxyDrainTimeout = 10 * time.Minute

const defaultGitHubAPIURL = "https://api.github.com"

// isStaticFleetProvider reports whether p is a *StaticFleetProvider -- the only path with no
// registration response to supply a Fleet.Endpoint, so TemporalAddress is its sole source.
func isStaticFleetProvider(p FleetProvider) bool {
	_, ok := p.(*StaticFleetProvider)
	return ok
}

// Validate reports the first missing required field. Run calls it; callers building a
// Config from flags or env may call it earlier to fail before any connection is made.
func (c Config) Validate() error {
	switch {
	case c.TemporalAddress == "" && isStaticFleetProvider(c.Provider):
		return errors.New("TemporalAddress is required")
	case c.APIServerURL == "":
		return errors.New("APIServerURL is required")
	case c.CallbackURL == "":
		return errors.New("CallbackURL is required")
	case c.Provider == nil:
		return errors.New("Provider is required")
	case c.CredentialPlane.New == nil || c.CredentialPlane.Source == "":
		return errors.New("CredentialPlane is required")
	case c.Executor == nil:
		return errors.New("Executor is required")
	case c.SessionIdleLimit < 0 || c.SessionIdleLimit%time.Second != 0:
		return fmt.Errorf("SessionIdleLimit must be zero or a positive whole number of seconds, got %s", c.SessionIdleLimit)
	}
	return nil
}

// defaultCallbackPort is what withDefaults assigns to CallbackPort when it is left at zero.
const defaultCallbackPort = 9090

// withDefaults returns c with every optional field defaulted. Kept separate from Validate,
// whose value receiver would discard an assignment the instant it returns -- c here is the copy
// Run keeps and acts on afterward.
func (c Config) withDefaults() Config {
	if c.CallbackPort == 0 {
		c.CallbackPort = defaultCallbackPort
	}
	c.ModelUpstreams = withUpstreamDefaults(c.ModelUpstreams)
	if c.ModelProxyDrainTimeout == 0 {
		c.ModelProxyDrainTimeout = defaultModelProxyDrainTimeout
	}
	if c.GitHubAPIURL == "" {
		c.GitHubAPIURL = defaultGitHubAPIURL
	}
	if c.SessionIdleLimit == 0 {
		c.SessionIdleLimit = activity.DefaultIdleLimit
	}
	return c
}
