package activity

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/dangtrivan15/choruskube/worker/github"
)

// The outcomes CleanupRunBranches answers with, in BranchCleanupResult.Outcomes[i].Outcome. The
// orchestrator copies these constants verbatim.
const (
	BranchCleanupDeleted      = "DELETED"
	BranchCleanupKeptAhead    = "KEPT_AHEAD"
	BranchCleanupNotFound     = "NOT_FOUND"
	BranchCleanupSkippedError = "SKIPPED_ERROR"
)

// runBranchPrefix must equal the orchestrator's working_branch format; a mismatch compares and
// deletes nothing, because every repo's run branch would then simply not exist under this name.
const runBranchPrefix = "choruskube-run-"

// taskBranchInfix must match the Task branch name a story run's agents push,
// <run branch>-task-<task id>; a mismatch lists no Task branch, so every one is kept for good.
const taskBranchInfix = "-task-"

// The BranchCleanup* types are copied verbatim by the orchestrator. Temporal's JSON converter
// makes these tags the wire contract, so a rename on one side blanks fields silently instead of
// failing.

// BranchCleanupRepo is one repo to compare and, if not ahead, delete the run branch for.
// MergedTaskIDs are the run's Tasks merged in this repo; a sender that omits them gets the rule
// for every other Task branch, which deletes less.
type BranchCleanupRepo struct {
	GitRepoID     uuid.UUID   `json:"gitRepoId"`
	OwnerRepo     string      `json:"ownerRepo"`
	DefaultBranch string      `json:"defaultBranch"`
	MergedTaskIDs []uuid.UUID `json:"mergedTaskIds,omitempty"`
}

// BranchCleanupParams is CleanupRunBranches' input. RunCompleted is false for a blocked run, and
// a sender that omits it gets the blocked run's rule, which deletes less.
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

// CleanupRunBranches best-effort deletes an ended run's run branch in each repo, once it is not
// ahead of the default branch, and the run's Task branches beside it. A fault on one branch never
// stops the next: only a token failure or a cancelled context fails the step, the one case
// Temporal retries.
func (a *Activities) CleanupRunBranches(ctx context.Context, p BranchCleanupParams) (BranchCleanupResult, error) {
	res := BranchCleanupResult{Outcomes: []BranchCleanupOutcome{}}
	if err := bindRun(ctx, p.RunID, "branch cleanup", "BranchCleanupRunBinding"); err != nil {
		return res, err
	}
	if len(p.Repos) == 0 {
		return res, nil
	}
	if a.credentials == nil || a.gh == nil {
		return res, errors.New("this Worker has no GitHub credentials or client configured")
	}
	tok, err := a.credentials.GitHubToken(ctx, p.RunID)
	if err != nil {
		return res, fmt.Errorf("obtain GitHub token for run %s: %w", p.RunID, err)
	}
	if strings.TrimSpace(tok.Value) == "" {
		return res, errors.New("credential provider returned a blank GitHub token")
	}

	counts := map[string]int{}
	taskBranchesDeleted := 0
	for _, repo := range p.Repos {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		o, err := a.cleanupRepo(ctx, tok.Value, p, repo)
		if err != nil {
			return res, err
		}
		res.Outcomes = append(res.Outcomes, o)
		counts[o.Outcome]++
		for _, tb := range o.TaskBranches {
			if tb.Outcome == BranchCleanupDeleted {
				taskBranchesDeleted++
			}
		}
	}
	slog.Info("run branch cleanup", "run_id", p.RunID,
		"deleted", counts[BranchCleanupDeleted], "kept_ahead", counts[BranchCleanupKeptAhead],
		"not_found", counts[BranchCleanupNotFound], "skipped_error", counts[BranchCleanupSkippedError],
		"task_branches_deleted", taskBranchesDeleted)
	return res, nil
}

// cleanupRepo compares repo's run branch, cleans up the run's Task branches beside it, and only
// then deletes the run branch: deleted first, a retry after a fault in between would find no run
// branch and weigh no Task branch. Its error is compareBranch's.
func (a *Activities) cleanupRepo(ctx context.Context, token string, p BranchCleanupParams, repo BranchCleanupRepo) (BranchCleanupOutcome, error) {
	o := BranchCleanupOutcome{GitRepoID: repo.GitRepoID, OwnerRepo: repo.OwnerRepo}
	runBranch := runBranchPrefix + p.RunID.String()
	kept, err := a.compareBranch(ctx, token, p.RunID, repo, runBranch)
	if err != nil {
		return o, err
	}
	// A completed run's merged Tasks are on its story branch, so their branches go whatever they
	// compare as. Any other Task branch can hold a dropped Task's only copy: it is weighed only
	// beside a run branch that was found, and goes only when not ahead.
	merged := map[uuid.UUID]bool{}
	if p.RunCompleted {
		for _, id := range repo.MergedTaskIDs {
			merged[id] = true
		}
	}
	runBranchFound := kept == "" || kept == BranchCleanupKeptAhead
	if runBranchFound || (kept == BranchCleanupNotFound && len(merged) > 0) {
		o.TaskBranches, err = a.cleanupTaskBranches(ctx, token, p.RunID, repo, merged, runBranchFound)
		if err != nil {
			return o, err
		}
	}
	o.Outcome = kept
	if kept == "" {
		o.Outcome, err = a.deleteBranch(ctx, token, p.RunID, repo, runBranch)
	}
	return o, err
}

// compareBranch answers "" when branch is not ahead of repo's default branch, so it may go, or
// the outcome that keeps it. It returns a non-nil error only once ctx is done, which fails the
// step for Temporal to retry; turned into an outcome instead, every remaining branch would read
// SKIPPED_ERROR and the step would end without a retry.
func (a *Activities) compareBranch(ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, branch string) (string, error) {
	defaultBranch := strings.TrimSpace(repo.DefaultBranch)
	if defaultBranch == "" || defaultBranch == branch {
		return skipBranch(runID, repo, branch,
			fmt.Errorf("planned default branch %q is blank or is the branch itself", repo.DefaultBranch))
	}

	recordHeartbeat(ctx)
	ahead, err := a.gh.Compare(ctx, token, repo.OwnerRepo, defaultBranch, branch)
	switch {
	case err != nil:
		return branchFault(ctx, runID, repo, branch, "compare", err)
	case ahead > 0:
		return BranchCleanupKeptAhead, nil
	case ahead < 0:
		// GitHub never sends a negative ahead_by, so this is a malformed answer, not "not ahead".
		return skipBranch(runID, repo, branch, fmt.Errorf("compare answered ahead_by %d", ahead))
	}
	return "", nil
}

// cleanupBranch deletes branch once it is not ahead of repo's default branch. Its error is
// compareBranch's.
func (a *Activities) cleanupBranch(ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, branch string) (string, error) {
	kept, err := a.compareBranch(ctx, token, runID, repo, branch)
	if err != nil || kept != "" {
		return kept, err
	}
	return a.deleteBranch(ctx, token, runID, repo, branch)
}

// deleteBranch deletes branch whatever it compares as. Its error is compareBranch's.
func (a *Activities) deleteBranch(ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, branch string) (string, error) {
	recordHeartbeat(ctx)
	if err := a.gh.DeleteRef(ctx, token, repo.OwnerRepo, "heads/"+branch); err != nil {
		return branchFault(ctx, runID, repo, branch, "delete", err)
	}
	return BranchCleanupDeleted, nil
}

// cleanupTaskBranches lists the run's Task branches in repo. A merged Task's is deleted; any
// other goes through cleanupBranch beside a run branch that was found, and is otherwise left alone
// and not reported. A listing fault keeps them all. Its error is compareBranch's.
func (a *Activities) cleanupTaskBranches(
	ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo,
	merged map[uuid.UUID]bool, runBranchFound bool,
) ([]BranchCleanupTaskBranch, error) {
	prefix := runBranchPrefix + runID.String() + taskBranchInfix
	recordHeartbeat(ctx)
	refs, err := a.gh.MatchingRefs(ctx, token, repo.OwnerRepo, "heads/"+prefix)
	if err != nil {
		if cerr := ctx.Err(); cerr != nil {
			return nil, cerr
		}
		warnSkipped(runID, repo, prefix, fmt.Errorf("list Task branches: %w", err))
		return nil, nil
	}

	var out []BranchCleanupTaskBranch
	for _, ref := range refs {
		branch, taskID, ok := taskBranchOf(ref, prefix)
		if !ok {
			continue
		}
		if err := ctx.Err(); err != nil {
			return out, err
		}
		var outcome string
		switch {
		case merged[taskID]:
			outcome, err = a.deleteBranch(ctx, token, runID, repo, branch)
		case runBranchFound:
			outcome, err = a.cleanupBranch(ctx, token, runID, repo, branch)
		default:
			continue
		}
		if err != nil {
			return out, err
		}
		out = append(out, BranchCleanupTaskBranch{Branch: branch, Outcome: outcome})
	}
	return out, nil
}

// taskBranchOf returns ref's branch name and Task id when it is prefix followed by a Task id in
// canonical lowercase form. Anything looser could delete a branch a person or another run named
// alike: uuid.Parse alone also accepts upper case, braces, a urn: prefix and no hyphens.
func taskBranchOf(ref, prefix string) (string, uuid.UUID, bool) {
	branch, ok := strings.CutPrefix(ref, "refs/heads/")
	if !ok {
		return "", uuid.Nil, false
	}
	id, ok := strings.CutPrefix(branch, prefix)
	if !ok {
		return "", uuid.Nil, false
	}
	u, err := uuid.Parse(id)
	if err != nil || u.String() != id {
		return "", uuid.Nil, false
	}
	return branch, u, true
}

// branchFault reads a failed compare or delete: a done ctx is compareBranch's error, a 404 is
// NOT_FOUND, and anything else keeps the branch as SKIPPED_ERROR.
func branchFault(ctx context.Context, runID uuid.UUID, repo BranchCleanupRepo, branch, call string, err error) (string, error) {
	if cerr := ctx.Err(); cerr != nil {
		return "", cerr
	}
	if isNotFound(err) {
		return BranchCleanupNotFound, nil
	}
	return skipBranch(runID, repo, branch, fmt.Errorf("%s: %w", call, err))
}

func skipBranch(runID uuid.UUID, repo BranchCleanupRepo, branch string, cause error) (string, error) {
	warnSkipped(runID, repo, branch, cause)
	return BranchCleanupSkippedError, nil
}

// warnSkipped logs why a branch was kept. cause must never carry the token; the github client's
// errors hold neither it nor a response body.
func warnSkipped(runID uuid.UUID, repo BranchCleanupRepo, branch string, cause error) {
	attrs := []any{"run_id", runID, "repo", repo.OwnerRepo, "branch", branch, "error", cause}
	var apiErr *github.APIError
	if errors.As(cause, &apiErr) {
		attrs = append(attrs, "status", apiErr.Status)
	}
	slog.Warn("run branch cleanup skipped a repo", attrs...)
}

func isNotFound(err error) bool {
	var apiErr *github.APIError
	return errors.As(err, &apiErr) && apiErr.Status == http.StatusNotFound
}
