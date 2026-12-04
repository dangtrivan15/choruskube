package anthropic

import (
	"net/http"
	"strings"
)

// Vendor is Anthropic's segment in the model proxy's route; a pod's ANTHROPIC_BASE_URL names it,
// so changing it strands every pod launched before the change.
const Vendor = "anthropic"

// DefaultUpstream is Anthropic's API root.
const DefaultUpstream = "https://api.anthropic.com"

// Auth is Anthropic's scheme for the Worker's model proxy: Claude Code presents its stand-in as an
// OAuth bearer, calls only /v1/ paths, and is told its credential was refused by a 401.
type Auth struct{}

// Vendor returns Vendor.
func (Auth) Vendor() string { return Vendor }

// LocalAnswer answers Claude Code's connectivity probe, HEAD or GET on api/hello, with 200.
func (Auth) LocalAnswer(r *http.Request, rest string) (int, bool) {
	if rest == "api/hello" && (r.Method == http.MethodHead || r.Method == http.MethodGet) {
		return http.StatusOK, true
	}
	return 0, false
}

// StandIn returns the request's Bearer value, which Claude Code fills from CLAUDE_CODE_OAUTH_TOKEN.
func (Auth) StandIn(r *http.Request) string {
	auth := r.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "Bearer ") {
		return ""
	}
	return strings.TrimPrefix(auth, "Bearer ")
}

// Allows admits only the API under /v1/, which is all Claude Code calls for a model turn.
func (Auth) Allows(cleanPath string) bool { return strings.HasPrefix(cleanPath, "/v1/") }

// Authorize drops X-Api-Key as well as Authorization: Anthropic accepts either as the caller's
// credential, so one left in place would reach upstream beside the real token.
func (Auth) Authorize(out *http.Request, credential string) {
	out.Header.Del("Authorization")
	out.Header.Del("X-Api-Key")
	out.Header.Set("Authorization", "Bearer "+credential)
}

// Rejected is Anthropic's answer to a token it does not accept: 401.
func (Auth) Rejected(resp *http.Response) bool { return resp.StatusCode == http.StatusUnauthorized }
