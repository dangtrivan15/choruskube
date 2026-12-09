package worker

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/anthropic"
)

func envOf(m map[string]string) func(string) string {
	return func(k string) string { return m[k] }
}

func TestModelUpstreamsFromEnv(t *testing.T) {
	cases := map[string]struct {
		env  map[string]string
		want string
	}{
		"the vendor-keyed name beats the legacy one": {
			map[string]string{"MODEL_API_URL_ANTHROPIC": "http://new.test", "ANTHROPIC_API_URL": "http://old.test"}, "http://new.test"},
		"the legacy name alone is used":     {map[string]string{"ANTHROPIC_API_URL": "http://old.test"}, "http://old.test"},
		"neither gives the adapter default": {nil, anthropic.DefaultUpstream},
	}
	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			got := ModelUpstreamsFromEnv(envOf(c.env))

			assert.Equal(t, map[string]string{anthropic.Vendor: c.want}, got)
		})
	}
}

func TestModelVendorNames(t *testing.T) {
	assert.Equal(t, []string{"anthropic"}, ModelVendorNames())
}

func TestModelVendors_EveryVendorHasAnAuthADefaultAndAChecker(t *testing.T) {
	for name, v := range ModelVendors() {
		require.NotNil(t, v.Auth, name)
		assert.Equal(t, name, v.Auth.Vendor())
		assert.NotEmpty(t, v.DefaultUpstream, name)
		require.NotNil(t, v.NewChecker, name)
		assert.NotNil(t, v.NewChecker(v.DefaultUpstream), name)
	}
}

// credential keeps the legacy anthropic names under a literal vendor id, because the adapter
// imports that package; this holds the literal to the adapter's.
func TestLegacyCredentialNamesFollowTheAdapterVendor(t *testing.T) {
	t.Setenv("CLAUDE_CODE_OAUTH_TOKEN", "legacy-value")
	for _, n := range []string{"MODEL_CREDENTIAL_ANTHROPIC", "GITHUB_PAT", "GITHUB_APP_ID"} {
		t.Setenv(n, "")
	}
	provider := LocalCredentialPlane(t.TempDir(), "", nil).New(PlaneDeps{Credential: func() string { return "" }})
	src, ok := provider.(interface {
		ModelCredential(context.Context, string, uuid.UUID) (string, error)
	})
	require.True(t, ok)

	got, err := src.ModelCredential(context.Background(), anthropic.Vendor, uuid.New())

	require.NoError(t, err)
	assert.Equal(t, "legacy-value", got)
}
