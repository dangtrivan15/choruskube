package workflow

import (
	"os"
	"path/filepath"
	"testing"

	"go.temporal.io/sdk/worker"
)

// TestReplayRecordedHistories replays every committed fixture under testdata/histories/ against
// the current DAGExecutorWorkflow code. A fixture recorded before a version-gated behavior
// change must still replay without a non-determinism error -- that is the backward-compatibility
// guarantee workflow.GetVersion exists to provide, and this is what proves it holds.
func TestReplayRecordedHistories(t *testing.T) {
	dir := "testdata/histories"
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read %s: %v", dir, err)
	}

	var files []string
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".json" {
			files = append(files, e.Name())
		}
	}
	if len(files) == 0 {
		t.Fatalf("no recorded histories found in %s", dir)
	}

	for _, name := range files {
		name := name
		t.Run(name, func(t *testing.T) {
			replayer := worker.NewWorkflowReplayer()
			replayer.RegisterWorkflow(DAGExecutorWorkflow)
			if err := replayer.ReplayWorkflowHistoryFromJSONFile(nil, filepath.Join(dir, name)); err != nil {
				t.Fatalf("replay %s: %v", name, err)
			}
		})
	}
}
