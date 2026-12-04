package modelproxy

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestExecutionLiveStatus(t *testing.T) {
	for status, want := range map[string]bool{
		"pending": true, "running": true,
		"paused": false, "awaiting_human": false, "finalizing": false, "completed": false,
		"failed": false, "skipped": false, "invalidated": false, "": false,
	} {
		assert.Equal(t, want, ExecutionLiveStatus(status), "status %q", status)
	}
}
