package worker

import (
	"testing"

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
		"the vendor-keyed name is used":     {map[string]string{"MODEL_API_URL_ANTHROPIC": "http://new.test"}, "http://new.test"},
		"ANTHROPIC_API_URL is ignored":      {map[string]string{"ANTHROPIC_API_URL": "http://old.test"}, anthropic.DefaultUpstream},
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
