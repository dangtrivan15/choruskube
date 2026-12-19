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
type BranchCleanupRepo struct {
	GitRepoID     uuid.UUID `json:"gitRepoId"`
	OwnerRepo     string    `json:"ownerRepo"`
	DefaultBranch string    `json:"defaultBranch"`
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

	runBranch := runBranchPrefix + p.RunID.String()
	counts := map[string]int{}
	taskBranchesDeleted := 0
	for _, repo := range p.Repos {
		if err := ctx.Err(); err != nil {
			return res, err
		}
		outcome, err := a.cleanupBranch(ctx, tok.Value, p.RunID, repo, runBranch)
		if err != nil {
			return res, err
		}
		o := BranchCleanupOutcome{GitRepoID: repo.GitRepoID, OwnerRepo: repo.OwnerRepo, Outcome: outcome}
		// A completed run merged every Task's work, so its Task branches go unless the run branch's
		// cleanup hit an error. A blocked run's are weighed only beside a run branch that was found:
		// without it, they may hold the only copy of the run's work.
		if outcome == BranchCleanupDeleted || outcome == BranchCleanupKeptAhead ||
			(outcome == BranchCleanupNotFound && p.RunCompleted) {
			o.TaskBranches, err = a.cleanupTaskBranches(ctx, tok.Value, p.RunID, repo, p.RunCompleted)
			if err != nil {
				return res, err
			}
		}
		res.Outcomes = append(res.Outcomes, o)
		counts[outcome]++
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

// cleanupBranch deletes branch once it is not ahead of repo's default branch. It returns a non-nil
// error only once ctx is done, which fails the step for Temporal to retry; turned into an outcome
// instead, every remaining branch would read SKIPPED_ERROR and the step would end without a retry.
func (a *Activities) cleanupBranch(ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, branch string) (string, error) {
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
	return a.deleteBranch(ctx, token, runID, repo, branch)
}

// deleteBranch deletes branch whatever it compares as. Its error is cleanupBranch's.
func (a *Activities) deleteBranch(ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, branch string) (string, error) {
	recordHeartbeat(ctx)
	if err := a.gh.DeleteRef(ctx, token, repo.OwnerRepo, "heads/"+branch); err != nil {
		return branchFault(ctx, runID, repo, branch, "delete", err)
	}
	return BranchCleanupDeleted, nil
}

// cleanupTaskBranches lists the run's Task branches in repo: a completed run's are deleted, and a
// blocked run's go through cleanupBranch like its run branch. A listing fault keeps them all. Its
// error is cleanupBranch's.
func (a *Activities) cleanupTaskBranches(
	ctx context.Context, token string, runID uuid.UUID, repo BranchCleanupRepo, runCompleted bool,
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

	cleanup := a.cleanupBranch
	if runCompleted {
		cleanup = a.deleteBranch
	}
	var out []BranchCleanupTaskBranch
	for _, ref := range refs {
		branch, ok := taskBranchOf(ref, prefix)
		if !ok {
			continue
		}
		if err := ctx.Err(); err != nil {
			return out, err
		}
		outcome, err := cleanup(ctx, token, runID, repo, branch)
		if err != nil {
			return out, err
		}
		out = append(out, BranchCleanupTaskBranch{Branch: branch, Outcome: outcome})
	}
	return out, nil
}

// taskBranchOf returns ref's branch name when it is prefix followed by a Task id in canonical
// lowercase form. Anything looser could delete a branch a person or another run named alike:
// uuid.Parse alone also accepts upper case, braces, a urn: prefix and no hyphens.
func taskBranchOf(ref, prefix string) (string, bool) {
	branch, ok := strings.CutPrefix(ref, "refs/heads/")
	if !ok {
		return "", false
	}
	id, ok := strings.CutPrefix(branch, prefix)
	if !ok {
		return "", false
	}
	if u, err := uuid.Parse(id); err != nil || u.String() != id {
		return "", false
	}
	return branch, true
}

// branchFault reads a failed compare or delete: a done ctx is cleanupBranch's error, a 404 is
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
