package anthropic

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestAuth_Vendor(t *testing.T) {
	assert.Equal(t, "anthropic", Auth{}.Vendor())
	assert.Equal(t, Vendor, Auth{}.Vendor())
}

func TestAuth_LocalAnswer_onlyTheConnectivityProbe(t *testing.T) {
	for _, tc := range []struct {
		method, rest string
		local        bool
	}{
		{http.MethodHead, "api/hello", true},
		{http.MethodGet, "api/hello", true},
		{http.MethodPost, "api/hello", false},
		{http.MethodGet, "api/hello/x", false},
		{http.MethodGet, "v1/messages", false},
		{http.MethodGet, "", false},
	} {
		status, ok := Auth{}.LocalAnswer(httptest.NewRequest(tc.method, "/x", nil), tc.rest)
		assert.Equal(t, tc.local, ok, "%s %s", tc.method, tc.rest)
		if tc.local {
			assert.Equal(t, http.StatusOK, status, "%s %s", tc.method, tc.rest)
		}
	}
}

func TestAuth_StandIn_isTheBearer(t *testing.T) {
	for header, want := range map[string]string{
		"Bearer job-secret": "job-secret",
		"Bearer ":           "",
		"bearer job-secret": "",
		"Basic job-secret":  "",
		"job-secret":        "",
		"":                  "",
	} {
		r := httptest.NewRequest(http.MethodPost, "/x", nil)
		if header != "" {
			r.Header.Set("Authorization", header)
		}
		assert.Equal(t, want, Auth{}.StandIn(r), "%q", header)
	}

	// An API key is not where Claude Code presents an OAuth stand-in.
	r := httptest.NewRequest(http.MethodPost, "/x", nil)
	r.Header.Set("X-Api-Key", "job-secret")
	assert.Empty(t, Auth{}.StandIn(r))
}

func TestAuth_Allows_onlyV1(t *testing.T) {
	for p, want := range map[string]bool{
		"/v1/messages":              true,
		"/v1/messages/count_tokens": true,
		"/v1/models":                true,
		"/v1":                       false,
		"/v10/messages":             false,
		"/api/oauth/profile":        false,
		"/oauth/profile":            false,
		"/":                         false,
	} {
		assert.Equal(t, want, Auth{}.Allows(p), p)
	}
}

func TestAuth_Authorize_replacesAuthorizationAndDropsXApiKey(t *testing.T) {
	out := httptest.NewRequest(http.MethodPost, "/v1/messages", nil)
	out.Header.Set("Authorization", "Bearer job-secret")
	out.Header.Add("Authorization", "Bearer second")
	out.Header.Set("X-Api-Key", "client-key")
	out.Header.Set("Anthropic-Beta", "oauth-2025-04-20")

	Auth{}.Authorize(out, "real-token")

	assert.Equal(t, []string{"Bearer real-token"}, out.Header.Values("Authorization"))
	assert.Empty(t, out.Header.Values("X-Api-Key"))
	assert.Equal(t, []string{"oauth-2025-04-20"}, out.Header.Values("Anthropic-Beta"))
}

func TestAuth_Authorize_withoutClientCredentials(t *testing.T) {
	out := httptest.NewRequest(http.MethodPost, "/v1/messages", nil)

	Auth{}.Authorize(out, "real-token")

	assert.Equal(t, []string{"Bearer real-token"}, out.Header.Values("Authorization"))
}

func TestAuth_Rejected_onlyA401(t *testing.T) {
	for status, want := range map[int]bool{
		http.StatusUnauthorized:        true,
		http.StatusOK:                  false,
		http.StatusForbidden:           false,
		http.StatusTooManyRequests:     false,
		http.StatusInternalServerError: false,
		529:                            false,
	} {
		assert.Equal(t, want, Auth{}.Rejected(&http.Response{StatusCode: status}), status)
	}
}
