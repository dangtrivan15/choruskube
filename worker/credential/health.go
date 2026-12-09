package credential

import (
	"slices"
	"time"
)

// Kind is a credential a Worker may hold. These strings must equal the API server's
// CredentialKind wire values: a mismatch makes it refuse every registration with 400.
type Kind string

const (
	KindGitHub   Kind = "github"
	KindRegistry Kind = "registry"
)

// ModelKind is the Kind of a model vendor's credential: the vendor id, or the legacy kind an
// older API server still requires where the vendor has one.
func ModelKind(vendor string) Kind {
	if legacy := legacyModelKind(vendor); legacy != "" {
		return Kind(legacy)
	}
	return Kind(vendor)
}

// reportKinds is the order every full report is built in: GitHub, then the model vendors sorted,
// then the registry, so a reader never has to guess which entry is missing from an incomplete
// list.
func reportKinds(vendors []string) []Kind {
	sorted := slices.Sorted(slices.Values(vendors))
	kinds := make([]Kind, 0, len(sorted)+2)
	kinds = append(kinds, KindGitHub)
	for _, v := range sorted {
		kinds = append(kinds, ModelKind(v))
	}
	return append(kinds, KindRegistry)
}

// Status is the outcome of checking one credential, with the API server's CredentialHealthStatus
// wire values. The first four are the statuses an API server's own credential checks store;
// NotHeld is the one a Worker's self-check adds.
type Status string

const (
	StatusValid                   Status = "VALID"
	StatusExpired                 Status = "EXPIRED"
	StatusInsufficientPermissions Status = "INSUFFICIENT_PERMISSIONS"
	StatusUnreachable             Status = "UNREACHABLE"
	StatusNotHeld                 Status = "NOT_HELD"
)

// MaxHealthDetail caps HealthResult.Detail at this many runes. It must equal the API server's
// WorkerCredentialHealth cap, which counts code points the same way: a detail longer there than
// here refuses the Worker's registration with 400.
const MaxHealthDetail = 256

// HealthResult is one credential kind's latest check. Detail never carries any part of a secret:
// only a short, human-readable reason.
type HealthResult struct {
	Kind      Kind
	Status    Status
	Detail    string
	CheckedAt time.Time
}

// NotHeldReport is every kind reported NotHeld, checked at now — what a Provider holding no
// credential of its own always reports. vendors are the model vendors the Worker serves.
func NotHeldReport(now time.Time, vendors []string) []HealthResult {
	kinds := reportKinds(vendors)
	out := make([]HealthResult, len(kinds))
	for i, k := range kinds {
		out[i] = HealthResult{Kind: k, Status: StatusNotHeld, CheckedAt: now}
	}
	return out
}

// truncateDetail caps s to MaxHealthDetail runes. A detail is never a secret, but it must never
// exceed the wire contract's cap — truncating here keeps that promise even if the caller forgot.
func truncateDetail(s string) string {
	runes := []rune(s)
	if len(runes) <= MaxHealthDetail {
		return s
	}
	return string(runes[:MaxHealthDetail])
}
