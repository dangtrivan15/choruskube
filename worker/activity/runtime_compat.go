package activity

// An empty Runtime in the payload means a run scheduled by an orchestrator that predates runtime
// selection; this pair keeps those runs working until every orchestrator sends the runtime.
const (
	legacyRuntime     = "claude-code"
	legacyModelVendor = "anthropic"
)

// noModelVendor is the vendor value of a runtime that calls no model.
const noModelVendor = "none"

// runtimeOf resolves the runtime and model vendor a node launches with.
func runtimeOf(n Node) (runtime, vendor string) {
	if n.Runtime == "" {
		return legacyRuntime, legacyModelVendor
	}
	return n.Runtime, n.ModelVendor
}

// claudeCodeCompat is the environment the claude-code runtime needs beyond the neutral variables;
// the adapter maps the same values itself, so dropping this loses nothing once it is relied on.
// The Secret-borne token is the execution's job secret, never the real credential.
func claudeCodeCompat(baseURL, standIn string) (env, secretEnv map[string]string) {
	return map[string]string{
			"ANTHROPIC_BASE_URL":                       baseURL,
			"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
		},
		map[string]string{"CLAUDE_CODE_OAUTH_TOKEN": standIn}
}
