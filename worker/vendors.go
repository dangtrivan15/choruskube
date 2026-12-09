package worker

import (
	"slices"
	"strings"

	"maps"

	"github.com/dangtrivan15/choruskube/worker/anthropic"
	credprov "github.com/dangtrivan15/choruskube/worker/credential"
	"github.com/dangtrivan15/choruskube/worker/modelproxy"
)

// ModelVendor is everything the Worker needs to serve one model vendor: how its calls are
// authenticated upstream, where they go by default, and how its credential is health-checked.
type ModelVendor struct {
	Auth            modelproxy.UpstreamAuth
	DefaultUpstream string
	NewChecker      func(upstream string) credprov.ModelChecker
}

// ModelVendors is the one place vendor adapters are registered, keyed by vendor id. A vendor
// absent here gets no proxy route, no health report and no upstream setting.
func ModelVendors() map[string]ModelVendor {
	return map[string]ModelVendor{
		anthropic.Vendor: {
			Auth:            anthropic.Auth{},
			DefaultUpstream: anthropic.DefaultUpstream,
			NewChecker:      func(upstream string) credprov.ModelChecker { return anthropic.New(upstream) },
		},
	}
}

// ModelVendorNames is the registered vendor ids, sorted.
func ModelVendorNames() []string {
	return slices.Sorted(maps.Keys(ModelVendors()))
}

// legacyUpstreamEnv is the pre-vendor-keyed upstream setting of a vendor; it goes with the
// compatibility shims, and MODEL_API_URL_<VENDOR> always wins over it.
var legacyUpstreamEnv = map[string]string{anthropic.Vendor: "ANTHROPIC_API_URL"}

// upstreamEnvName is the env var naming vendor's upstream: MODEL_API_URL_ plus the id upper-cased
// with "-" as "_".
func upstreamEnvName(vendor string) string {
	return "MODEL_API_URL_" + strings.ToUpper(strings.ReplaceAll(vendor, "-", "_"))
}

// ModelUpstreamsFromEnv is every registered vendor's upstream: MODEL_API_URL_<VENDOR>, else the
// vendor's legacy variable, else its adapter default.
func ModelUpstreamsFromEnv(getenv func(string) string) map[string]string {
	out := map[string]string{}
	for vendor, v := range ModelVendors() {
		url := getenv(upstreamEnvName(vendor))
		if url == "" {
			if legacy := legacyUpstreamEnv[vendor]; legacy != "" {
				url = getenv(legacy)
			}
		}
		if url == "" {
			url = v.DefaultUpstream
		}
		out[vendor] = url
	}
	return out
}

// withUpstreamDefaults is upstreams with every registered vendor's blank or missing entry filled
// from its adapter default; the argument is left untouched.
func withUpstreamDefaults(upstreams map[string]string) map[string]string {
	out := maps.Clone(upstreams)
	if out == nil {
		out = map[string]string{}
	}
	for vendor, v := range ModelVendors() {
		if out[vendor] == "" {
			out[vendor] = v.DefaultUpstream
		}
	}
	return out
}
