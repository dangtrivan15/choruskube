package activity

import (
	"context"
	"fmt"

	"github.com/google/uuid"
)

// The outcomes the Worker answers with, in BranchCleanupResult.Outcomes[i].Outcome.
const (
	BranchCleanupDeleted      = "DELETED"
	BranchCleanupKeptAhead    = "KEPT_AHEAD"
	BranchCleanupNotFound     = "NOT_FOUND"
	BranchCleanupSkippedError = "SKIPPED_ERROR"
)

// The Worker's branch-cleanup types, copied field for field. Temporal's JSON converter makes
// these tags the wire contract, so a rename on one side blanks fields silently instead of failing.

// BranchCleanupRepo is one repo the Worker should compare and, if not ahead, delete the run
// branch for. MergedTaskIDs are the run's Tasks merged in this repo; a Worker that gets none
// applies the rule for every other Task branch, which deletes less.
type BranchCleanupRepo struct {
	GitRepoID     uuid.UUID   `json:"gitRepoId"`
	OwnerRepo     string      `json:"ownerRepo"`
	DefaultBranch string      `json:"defaultBranch"`
	MergedTaskIDs []uuid.UUID `json:"mergedTaskIds,omitempty"`
}

// BranchCleanupParams is the Worker step's input, dispatched to the run's own task queue.
// RunCompleted is false for a blocked run, and a Worker that gets no field applies the blocked
// run's rule, which deletes less.
type BranchCleanupParams struct {
	RunID        uuid.UUID           `json:"runId"`
	Repos        []BranchCleanupRepo `json:"repos"`
	RunCompleted bool                `json:"runCompleted"`
}

// BranchCleanupTaskBranch is one of the run's Task branches in a repo and what became of it, one
// of the BranchCleanup* constants above.
type BranchCleanupTaskBranch struct {
	Branch  string `json:"branch"`
	Outcome string `json:"outcome"`
}

// BranchCleanupOutcome.Outcome is the run branch's, one of the BranchCleanup* constants above.
type BranchCleanupOutcome struct {
	GitRepoID    uuid.UUID                 `json:"gitRepoId"`
	OwnerRepo    string                    `json:"ownerRepo"`
	Outcome      string                    `json:"outcome"`
	TaskBranches []BranchCleanupTaskBranch `json:"taskBranches,omitempty"`
}

// BranchCleanupResult carries one outcome per planned repo.
type BranchCleanupResult struct {
	Outcomes []BranchCleanupOutcome `json:"outcomes"`
}

// BranchCleanupPlanParams names the run whose repos to plan cleanup for.
type BranchCleanupPlanParams struct {
	RunID uuid.UUID
}

// BranchCleanupPlan is the read-only answer PlanBranchCleanup hands to the Worker step.
type BranchCleanupPlan struct {
	Repos []BranchCleanupRepo `json:"repos"`
}

// PlanBranchCleanup reads which repos a completed run touched, and each one's owner/repo slug,
// default branch and merged Tasks, from the API server. Returns the client's error untouched: a 400/404/409
// rejection is a *temporal.ApplicationError the SDK already reads as non-retryable, and wrapping
// it here would hide that from the workflow.
func (a *Activities) PlanBranchCleanup(ctx context.Context, p BranchCleanupPlanParams) (BranchCleanupPlan, error) {
	if err := guardRun(ctx, p.RunID); err != nil {
		return BranchCleanupPlan{}, err
	}
	resp, err := a.client.GetBranchCleanupPlan(ctx, p.RunID)
	if err != nil {
		return BranchCleanupPlan{}, err
	}
	repos := make([]BranchCleanupRepo, len(resp.Repos))
	for i, r := range resp.Repos {
		repos[i] = BranchCleanupRepo(r)
	}
	return BranchCleanupPlan{Repos: repos}, nil
}

// CleanupRunBranches is dispatched to the Worker's task queue and never runs here. The method
// exists so the workflow can derive the activity type name from it.
func (a *Activities) CleanupRunBranches(_ context.Context, _ BranchCleanupParams) (BranchCleanupResult, error) {
	return BranchCleanupResult{}, fmt.Errorf("activity dispatched to Worker task queue, not the orchestrator")
}
