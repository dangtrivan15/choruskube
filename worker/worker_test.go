package worker

import (
	"context"
	"testing"
	"time"

	"github.com/dangtrivan15/choruskube/worker/activity"
)

type stubProvider struct{}

func (stubProvider) Fleets(context.Context) (Registration, error) { return Registration{}, nil }

func TestConfigValidate(t *testing.T) {
	cases := []struct {
		name    string
		cfg     Config
		wantErr string
	}{
		{
			"ok",
			Config{
				TemporalAddress: "t:7233",
				APIServerURL:    "http://a",
				CallbackURL:     "http://cb",
				Provider:        stubProvider{},
				CredentialPlane: stubCredentialPlane("stub"),
				Executor:        nopExecutor{},
			},
			"",
		},
		{
			"no temporal, static provider",
			Config{APIServerURL: "http://a", CallbackURL: "http://cb", Provider: NewStaticFleetProvider("ns", "q", "tok")},
			"TemporalAddress is required",
		},
		{
			"no temporal, registration provider",
			Config{
				APIServerURL:    "http://a",
				CallbackURL:     "http://cb",
				Provider:        stubProvider{},
				CredentialPlane: stubCredentialPlane("stub"),
				Executor:        nopExecutor{},
			},
			"",
		},
		{"no api server", Config{TemporalAddress: "t:7233", CallbackURL: "http://cb", Provider: stubProvider{}}, "APIServerURL is required"},
		{"no callback", Config{TemporalAddress: "t:7233", APIServerURL: "http://a", Provider: stubProvider{}}, "CallbackURL is required"},
		{"no provider", Config{TemporalAddress: "t:7233", APIServerURL: "http://a", CallbackURL: "http://cb"}, "Provider is required"},
		{
			"no credential plane",
			Config{TemporalAddress: "t:7233", APIServerURL: "http://a", CallbackURL: "http://cb", Provider: stubProvider{}},
			"CredentialPlane is required",
		},
		{
			"no executor",
			Config{
				TemporalAddress: "t:7233",
				APIServerURL:    "http://a",
				CallbackURL:     "http://cb",
				Provider:        stubProvider{},
				CredentialPlane: stubCredentialPlane("stub"),
			},
			"Executor is required",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.cfg.Validate()
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("want nil, got %v", err)
				}
				return
			}
			if err == nil || err.Error() != tc.wantErr {
				t.Fatalf("want %q, got %v", tc.wantErr, err)
			}
		})
	}
}

func TestConfigWithDefaults_FillsCallbackPortWhenZero(t *testing.T) {
	got := Config{}.withDefaults()
	if got.CallbackPort != defaultCallbackPort {
		t.Fatalf("CallbackPort = %d, want the default %d", got.CallbackPort, defaultCallbackPort)
	}
}

func TestConfigWithDefaults_FillsSessionIdleLimitWhenZero(t *testing.T) {
	if got := (Config{}).withDefaults().SessionIdleLimit; got != activity.DefaultIdleLimit {
		t.Fatalf("SessionIdleLimit = %s, want the default %s", got, activity.DefaultIdleLimit)
	}
	if got := (Config{SessionIdleLimit: 20 * time.Second}).withDefaults().SessionIdleLimit; got != 20*time.Second {
		t.Fatalf("SessionIdleLimit = %s, want the configured 20s left untouched", got)
	}
}

func TestConfigWithDefaults_LeavesAnExplicitCallbackPortAlone(t *testing.T) {
	got := Config{CallbackPort: 9999}.withDefaults()
	if got.CallbackPort != 9999 {
		t.Fatalf("CallbackPort = %d, want the configured 9999 left untouched", got.CallbackPort)
	}
}
