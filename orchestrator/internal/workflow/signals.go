package workflow

import (
	"encoding/json"
	"time"

	"github.com/google/uuid"
)

// Signal channel names — must match the Java API server's untyped signal calls.
// Human decision uses per-node channel names to avoid signal consumption/routing issues:
// Temporal signal channels consume messages on Receive — if multiple goroutines listen
// on the same channel, only one gets the signal and it's not re-delivered to others.
// Using per-node channels (e.g., "human-decision-{execID}") ensures each goroutine
// receives only its own signal.
const (
	SignalHumanDecisionPrefix = "human-decision-" // append execID for per-node channel
	SignalPause               = "pause"
	SignalResume              = "resume"
	SignalCancel              = "cancel"
)

// HumanDecisionSignal is the payload for the "human-decision-{execID}" signal
type HumanDecisionSignal struct {
	NodeExecutionID string `json:"nodeExecutionId"`
	Decision        string `json:"decision"` // "approved" or "rejected"
	Feedback        string `json:"feedback"`
	AttachmentRefs  string `json:"attachmentRefs,omitempty"` // NEW: gate attachment object storage refs
	// ApprovalID is set only when the approval is finalized in steps; empty is a final decision.
	ApprovalID string `json:"approvalId,omitempty"`
}

// UpdateHumanDecision is the one Workflow Update a run's human gates are decided through; the
// payload names the gate. The sender sets each Update's id from the gate and the reviewer's click,
// and that id is also the decision's claim id.
const UpdateHumanDecision = "human-decision"

// HumanDecisionUpdate is the payload of the "human-decision" Update. ApprovedCandidates,
// ListedDeletions and ConfirmedWaits are a claim's ClaimGateDecisionRequest extras, passed through
// to the API unread.
//
// AcceptBy is when the sender stops waiting and tells the reviewer nothing was recorded: an Update
// the workflow sees after it is refused, so a late delivery cannot decide behind that answer.
type HumanDecisionUpdate struct {
	NodeExecutionID    string          `json:"nodeExecutionId"`
	Decision           string          `json:"decision"`
	Feedback           string          `json:"feedback,omitempty"`
	AttachmentRefs     string          `json:"attachmentRefs,omitempty"`
	ApprovedCandidates json.RawMessage `json:"approvedCandidates,omitempty"`
	ListedDeletions    []uuid.UUID     `json:"listedDeletions,omitempty"`
	ConfirmedWaits     []uuid.UUID     `json:"confirmedWaits,omitempty"`
	AcceptBy           *time.Time      `json:"acceptBy,omitempty"`
}

// HumanDecisionUpdateResult is what an admitted decision's claim recorded.
type HumanDecisionUpdateResult struct {
	ClaimID    string `json:"claimId"`
	Outcome    string `json:"outcome"`
	Decision   string `json:"decision"`
	ApprovalID string `json:"approvalId,omitempty"`
}

const (
	SignalRetryNode = "retry-node"
)

// RetryNodeSignal is the payload for the "retry-node" signal
type RetryNodeSignal struct {
	TemplateNodeID string `json:"templateNodeId"`
}
