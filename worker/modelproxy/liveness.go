package modelproxy

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// ErrExecutionNotLive is wrapped by an ExecutionLive error that is the API's answer: a non-live
// status, or a refusal of the execution. Any other error means the API could not be asked, which
// the proxy answers with a retryable 503 so an API blip does not fail a live agent.
var ErrExecutionNotLive = errors.New("execution is not live")

// LiveExecutions says whether an execution may still call upstream through the proxy.
type LiveExecutions interface {
	// RunOf answers from memory: the run this process launched execID for, until it completes.
	RunOf(execID uuid.UUID) (uuid.UUID, bool)
	// ExecutionLive fails unless execID belongs to runID and the API server records it as pending or running.
	ExecutionLive(ctx context.Context, runID, execID uuid.UUID) error
}
