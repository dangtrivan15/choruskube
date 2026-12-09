package credential

// Credential file and env names from before credentials were keyed by vendor. They apply to
// vendor anthropic only and go with the compatibility shims: a deployment still setting them
// stops working the day they are deleted.
// legacyVendor is the anthropic adapter's Vendor id; that package imports this one, so the id is
// spelled out here and TestLegacyCredentialNamesFollowTheAdapterVendor in package worker holds the two together.
const legacyVendor = "anthropic"

const (
	legacyAnthropicFile = "claude-oauth-token"
	legacyAnthropicEnv  = "CLAUDE_CODE_OAUTH_TOKEN"
)

// legacyModelCredentialNames returns the legacy file and env of vendor, "" for each when it has
// none.
func legacyModelCredentialNames(vendor string) (file, env string) {
	if vendor == legacyVendor {
		return legacyAnthropicFile, legacyAnthropicEnv
	}
	return "", ""
}

// legacyModelKind returns the health kind an API server older than the vendor-keyed credentials
// accepts for vendor, "" when it has none. That server refuses any other name with 400, so the
// Worker keeps sending this one; only after it switches to the vendor id may the API server drop
// its alias.
func legacyModelKind(vendor string) string {
	if vendor == legacyVendor {
		return "claude"
	}
	return ""
}
