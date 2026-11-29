package activity

import (
	"bytes"
	"context"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/objectstore"
)

// maxRunLogFieldBytes must exceed 60000 bytes — SignalRequest#feedback's 20000 characters in
// 3-byte UTF-8 — plus the text the server adds around it, or capped reviewer feedback is cut in
// the log every later agent reads.
const maxRunLogFieldBytes = 64 << 10

// capRunLogField cuts s to maxRunLogFieldBytes, never inside a UTF-8 rune, and appends a marker
// reporting what was kept. A value at or under the cap is returned unchanged.
func capRunLogField(s string) string {
	if len(s) <= maxRunLogFieldBytes {
		return s
	}
	cut := maxRunLogFieldBytes
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return fmt.Sprintf("%s\n… [truncated by the run log: %d of %d bytes kept]", s[:cut], cut, len(s))
}

// --- Activity: InitRunLog ---

// InitRunLogParams contains the parameters for initializing a run log in object storage.
type InitRunLogParams struct {
	RunID   uuid.UUID
	OrgSlug string
}

// InitRunLog creates the initial run log file in object storage with a header.
// Called once at workflow start, before any node executes.
func (a *Activities) InitRunLog(ctx context.Context, params InitRunLogParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	baseKey := fmt.Sprintf("runs/%s/run_log.md", params.RunID)
	key := objectstore.PrefixPath(params.OrgSlug, baseKey)
	header := fmt.Sprintf("# Run Log — %s\n", params.RunID)
	return a.objectStoreClient.PutObject(ctx, key, []byte(header))
}

// --- Activity: AppendRunLog ---

// AppendRunLogParams contains the data for a single run log entry.
type AppendRunLogParams struct {
	RunID        uuid.UUID
	OrgSlug      string
	NodeLabel    string
	Status       string // "completed" or "failed"
	Iteration    int
	Result       string
	ErrorMessage string // empty if none
	ArtifactRefs string // JSON string, empty or "{}" if none
	RoutedTo     string // comma-separated target labels, empty for failed/terminal
}

// AppendRunLog reads the existing run log from object storage, appends a new entry, and writes
// it back. This is safe because the DAG executor processes completions sequentially — no
// concurrent appends occur. A repeat whose entry (deterministic from params) is already at the
// log's end writes nothing, so a Temporal retry of this step never duplicates the line every
// later agent reads.
// Result, ErrorMessage and ArtifactRefs are each capped to maxRunLogFieldBytes before
// formatting, so a Worker or agent cannot grow one entry past a fixed size.
func (a *Activities) AppendRunLog(ctx context.Context, params AppendRunLogParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	baseKey := fmt.Sprintf("runs/%s/run_log.md", params.RunID)
	key := objectstore.PrefixPath(params.OrgSlug, baseKey)

	existing, err := a.objectStoreClient.GetObject(ctx, key)
	if err != nil {
		return fmt.Errorf("read run log: %w", err)
	}

	entry := buildRunLogEntry(params)
	// Checked against the log's current end only: a genuine second entry with the same content,
	// appended after something else, must still land.
	if bytes.HasSuffix(existing, []byte(entry)) {
		return nil
	}
	updated := append(existing, []byte(entry)...)
	return a.objectStoreClient.PutObject(ctx, key, updated)
}

// buildRunLogEntry formats a single Markdown entry for the run log.
func buildRunLogEntry(p AppendRunLogParams) string {
	var sb strings.Builder

	// Heading: ## label (status[ → targets], iteration N)
	routing := ""
	if p.RoutedTo != "" {
		routing = " → " + p.RoutedTo
	}
	fmt.Fprintf(&sb, "\n## %s (%s%s, iteration %d)\n", p.NodeLabel, p.Status, routing, p.Iteration)

	// Result — always present
	fmt.Fprintf(&sb, "**Result:** %s\n", capRunLogField(p.Result))

	// Error — omit if empty
	if p.ErrorMessage != "" {
		fmt.Fprintf(&sb, "**Error:** %s\n", capRunLogField(p.ErrorMessage))
	}

	// Artifacts — omit if empty or bare "{}"
	if p.ArtifactRefs != "" && p.ArtifactRefs != "{}" {
		fmt.Fprintf(&sb, "**Artifacts:** %s\n", capRunLogField(p.ArtifactRefs))
	}

	return sb.String()
}
