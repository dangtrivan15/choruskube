package activity

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/orchestrator/internal/apiclient"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/objectstore"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/prompt"
	"github.com/dangtrivan15/choruskube/orchestrator/internal/state"
)

type Activities struct {
	client            *apiclient.Client
	resolver          *prompt.Resolver
	objectStoreClient objectstore.ObjectStore
}

func NewActivities(client *apiclient.Client, resolver *prompt.Resolver, objectStoreClient objectstore.ObjectStore) *Activities {
	return &Activities{client: client, resolver: resolver, objectStoreClient: objectStoreClient}
}

// --- Run authority guard ---
//
// A run's workflow can execute in a namespace whose Worker is operated by the tenant that
// owns the run. Temporal has no finer-grained permission than namespace-wide write access, so
// that Worker can answer a workflow task with a scheduled activity call carrying any RunID it
// chooses. guardRun confines such a call to the run that actually scheduled it.

const workflowIDPrefix = "choruskube-run-"

func runIDFromWorkflowID(workflowID string) (uuid.UUID, error) {
	if !strings.HasPrefix(workflowID, workflowIDPrefix) {
		return uuid.Nil, fmt.Errorf("workflow id %q is not a run's", workflowID)
	}
	id, err := uuid.Parse(strings.TrimPrefix(workflowID, workflowIDPrefix))
	if err != nil {
		return uuid.Nil, fmt.Errorf("workflow id %q carries no run id: %w", workflowID, err)
	}
	return id, nil
}

// requireRunMatches rejects params naming a run other than the one whose workflow scheduled this
// activity. The workflow id is assigned by the api-server and fixed in history, so a worker
// answering a workflow task cannot forge it -- which is what keeps a namespace-wide write claim
// from reaching another tenant's run.
func requireRunMatches(workflowID string, claimed uuid.UUID) error {
	actual, err := runIDFromWorkflowID(workflowID)
	if err != nil {
		return err
	}
	if actual != claimed {
		return fmt.Errorf("activity claims run %s but was scheduled by run %s", claimed, actual)
	}
	return nil
}

// activityInfo is temporalactivity.GetInfo behind a seam: activity.GetInfo panics outside a
// real Temporal activity context, and the SDK's test harness cannot pin a chosen workflow id,
// so tests substitute this var instead of a live worker. Never reassigned outside _test.go.
var activityInfo = temporalactivity.GetInfo

// guardRun is called first by every activity taking a RunID on its params.
func guardRun(ctx context.Context, claimed uuid.UUID) error {
	return requireRunMatches(activityInfo(ctx).WorkflowExecution.ID, claimed)
}

// --- Activity: CreateNodeExecution ---

type CreateNodeExecParams struct {
	WorkflowRunID  uuid.UUID
	TemplateNodeID uuid.UUID
	GraphVersion   int
	Iteration      int // 0 means use DB default (1)
	Label          string
}

func (a *Activities) CreateNodeExecution(ctx context.Context, params CreateNodeExecParams) (uuid.UUID, error) {
	if err := guardRun(ctx, params.WorkflowRunID); err != nil {
		return uuid.Nil, err
	}
	exec, err := a.client.CreateNodeExecution(ctx, params.WorkflowRunID, state.CreateNodeExecutionParams{
		WorkflowRunID:  params.WorkflowRunID,
		TemplateNodeID: params.TemplateNodeID,
		GraphVersion:   params.GraphVersion,
		Iteration:      params.Iteration,
		Label:          params.Label,
	})
	if err != nil {
		// Detect 429 (quota exceeded) and wrap as non-retryable to prevent retry storm.
		// Monthly quota exhaustion won't resolve for days — retrying is wasteful.
		var apiErr *apiclient.APIError
		if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusTooManyRequests {
			return uuid.Nil, temporal.NewNonRetryableApplicationError(
				fmt.Sprintf("organization quota exceeded: %s", apiErr.Body),
				"QUOTA_EXCEEDED",
				err,
			)
		}
		return uuid.Nil, fmt.Errorf("create node execution: %w", err)
	}
	return exec.ID, nil
}

// CallbackResult is the result type returned when the activity is completed externally.
// Kept for Temporal replay: existing workflow histories reference this type.
type CallbackResult struct {
	Status              string    `json:"status"`
	Result              string    `json:"result"`
	ArtifactRefs        string    `json:"artifact_refs"`
	ErrorMessage        string    `json:"error_message"`
	ResumeAt            time.Time `json:"resume_at"`
	SessionID           string    `json:"session_id"`
	SessionArtifactPath string    `json:"session_artifact_path"`
}

// --- Activity: UpdateWorkflowRunStatus ---

type UpdateRunStatusParams struct {
	RunID  uuid.UUID
	Status string
}

func (a *Activities) UpdateWorkflowRunStatus(ctx context.Context, params UpdateRunStatusParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	return a.client.UpdateWorkflowRunStatus(ctx, params.RunID, params.Status)
}

// --- Activity: GetGraphRuntime ---

func (a *Activities) GetGraphRuntime(ctx context.Context, runID uuid.UUID) (string, error) {
	if err := guardRun(ctx, runID); err != nil {
		return "", err
	}
	return a.client.GetGraphRuntime(ctx, runID)
}

// --- Activity stubs: dispatched to the Worker's task queue, never executed here ---
//
// The workflow function references these methods to derive the Temporal activity type name.
// All calls route to params.WorkerTaskQueue, so the orchestrator's worker never receives
// them. The bodies exist solely so the code compiles and the activity type name resolves.

// ExecuteAINodeFromSnapshotParams is kept for the workflow to reference. Its shape is grouped
// by concern (Identity/Node/Inputs/Repos/TaskContext/Session) and must stay field-for-field
// identical to the Worker's mirror of the same name -- Temporal's data converter serializes this
// struct to JSON on this side and deserializes into the Worker's, so any divergence in field
// name, order, or nesting silently drops or blanks data on arrival instead of failing loudly.
type ExecuteAINodeFromSnapshotParams struct {
	Identity    Identity
	Node        Node
	Inputs      Inputs
	Repos       Repos
	TaskContext TaskContext
	Session     Session
	// OrgSlug namespaces object storage paths; empty = legacy unprefixed paths.
	OrgSlug string
}

type Identity struct {
	NodeExecutionID uuid.UUID
	RunID           uuid.UUID
	TemplateNodeID  uuid.UUID
}

type Node struct {
	ExecutorType   string // "ai" or "script"
	Command        string // for script executor
	PromptTemplate string
	Model          string // optional override; empty = agent default
	Effort         string // optional override; empty = agent default
	// Per-node turn/retry budget, as configured strings. Empty = agent default
	// (the entrypoint's own 100 turns / 3 attempts); the entrypoint validates
	// any value it is given.
	MaxTurns        string
	MaxRetries      string
	OutputSpec      string // JSON string describing required output files; "" or "{}" = no enforcement
	SupervisorLabel string // label of the template's routing-hub node; "" = template declares none
	Iteration       int
	NeedDecision    bool // true if node has conditional edges and is AI type
	NeedsPR         bool // true if node must open/register a PR before finishing (config_overrides.needs_pr)
	RepoSessions    bool // true if the agent runs one agent session per repo (config_overrides.repo_sessions)
	// StoryCommitCheck asks the driver to check, after a passing script, that every Task of the Story
	// run's set is merged with its commit on the tested branch (config_overrides.story_commit_check).
	StoryCommitCheck bool
	// Runtime and ModelVendor are the run's agent runtime and model vendor, copied from the
	// run inputs; "" = the run recorded none.
	Runtime     string
	ModelVendor string
}

type Inputs struct {
	InputArtifacts map[string]string
	Variables      map[string]string
	// RequiredInputArtifacts names the InputArtifacts keys whose absence must fail the node.
	// Everything else is best-effort: several declarations legitimately reference a prior
	// iteration that does not exist on iteration 1.
	RequiredInputArtifacts []string
}

type Repos struct {
	RepoURL          string
	WorkingBranch    string
	List             []map[string]any
	TestAffectedOnly bool
}

// TaskContext carries the triggering Task's identity, broadcast into config.json's
// task_context for every node execution in a task-triggered run. TaskID == "" means the run
// wasn't started from a Task; StoryID/EpicID may independently be "" if that level no longer
// resolves even though TaskID is set.
type TaskContext struct {
	TaskID     string
	TaskTitle  string
	StoryID    string
	StoryTitle string
	EpicID     string
	EpicTitle  string
	// OpenBlockers lists the triggering Task's own direct, not-yet-done incoming blocking
	// edges, threaded into config.json's task_context.open_blockers. Empty
	// (nil or zero-length) omits the key entirely, matching how task_context itself is
	// omitted when TaskID == "".
	OpenBlockers []OpenBlockerParam
}

type Session struct {
	// Set only when this iteration resumes a session parked by a previous one.
	// The entrypoint restores the transcript and resumes the agent's session; empty
	// means start a fresh session.
	ID           string
	ArtifactPath string
}

type OpenBlockerParam struct {
	ItemType string
	ItemID   string
	Title    string
	Status   string
}

func (a *Activities) ExecuteAINodeFromSnapshot(_ context.Context, _ ExecuteAINodeFromSnapshotParams) (CallbackResult, error) {
	return CallbackResult{}, fmt.Errorf("activity dispatched to Worker task queue, not the orchestrator")
}

// --- Activity: WriteReviewHistory ---

type WriteReviewHistoryParams struct {
	WorkflowRunID   uuid.UUID
	LoopGroup       string
	Iteration       int
	ReviewerType    string
	ArtifactRefs    string
	NodeExecutionID uuid.UUID
}

func (a *Activities) WriteReviewHistory(ctx context.Context, params WriteReviewHistoryParams) error {
	if err := guardRun(ctx, params.WorkflowRunID); err != nil {
		return err
	}
	return a.client.CreateReviewHistory(ctx, params.WorkflowRunID, state.CreateReviewHistoryParams{
		WorkflowRunID:   params.WorkflowRunID,
		LoopGroup:       params.LoopGroup,
		Iteration:       params.Iteration,
		ReviewerType:    params.ReviewerType,
		ArtifactRefs:    params.ArtifactRefs,
		NodeExecutionID: params.NodeExecutionID,
	})
}

// --- Activity: LoadPredecessorInputs ---

type LoadPredecessorInputsParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
}

func (a *Activities) LoadPredecessorInputs(ctx context.Context, params LoadPredecessorInputsParams) (map[string]string, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return nil, err
	}
	if params.NodeExecutionID == uuid.Nil {
		return map[string]string{}, nil
	}

	preds, err := a.client.GetCompletedPredecessors(ctx, params.RunID, params.NodeExecutionID)
	if err != nil {
		return nil, fmt.Errorf("load predecessor artifacts: %w", err)
	}

	vars := map[string]string{}
	for _, pred := range preds {
		label := pred.Label

		// Always use namespaced form: input.<label>.result
		// With transitive resolution, prompts consistently reference by label
		if pred.Result != "" {
			vars[fmt.Sprintf("input.%s.result", label)] = pred.Result
		}

		var refs map[string]string
		if err := json.Unmarshal([]byte(pred.ArtifactRefs), &refs); err != nil {
			temporalactivity.GetLogger(ctx).Warn("skipping artifact_refs for predecessor: unmarshal failed",
				"label", label, "error", err)
			continue
		}
		for key, val := range refs {
			vars[fmt.Sprintf("input.%s.%s", label, key)] = val
		}
	}
	return vars, nil
}

// --- Activity: LoadRequiredInputArtifacts ---

type LoadRequiredInputArtifactsParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
}

// LoadRequiredInputArtifactsResult mirrors state.InputArtifactManifest. It is a distinct type
// because Temporal serialises activity results into workflow history: keeping the wire shape here
// means a later change to the internal model cannot silently alter replay of existing histories.
type LoadRequiredInputArtifactsResult struct {
	Artifacts map[string]string
	Required  []string
}

// LoadRequiredInputArtifacts resolves the files to place under /workspace/in/ for this node.
//
// This is separate from LoadPredecessorInputs, which produces prompt *variables*. That path can
// only name a predecessor's output directory, never a file inside it, so it leaves the agent to
// guess the filename. This one resolves exact object paths.
func (a *Activities) LoadRequiredInputArtifacts(
	ctx context.Context,
	params LoadRequiredInputArtifactsParams,
) (LoadRequiredInputArtifactsResult, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return LoadRequiredInputArtifactsResult{}, err
	}
	if params.NodeExecutionID == uuid.Nil {
		return LoadRequiredInputArtifactsResult{}, nil
	}

	manifest, err := a.client.GetInputArtifacts(ctx, params.RunID, params.NodeExecutionID)
	if err != nil {
		return LoadRequiredInputArtifactsResult{}, fmt.Errorf("load input artifact manifest: %w", err)
	}
	return LoadRequiredInputArtifactsResult{Artifacts: manifest.Artifacts, Required: manifest.Required}, nil
}

// --- Activity: LoadReviewHistoryJSON ---

type LoadReviewHistoryJSONParams struct {
	RunID     uuid.UUID
	LoopGroup string
}

func (a *Activities) LoadReviewHistoryJSON(ctx context.Context, params LoadReviewHistoryJSONParams) (string, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return "", err
	}
	reviews, err := a.client.GetReviewHistory(ctx, params.RunID, params.LoopGroup)
	if err != nil {
		return "[]", fmt.Errorf("load review history: %w", err)
	}
	if len(reviews) == 0 {
		return "[]", nil
	}
	data, err := json.Marshal(reviews)
	if err != nil {
		return "[]", fmt.Errorf("marshal review history: %w", err)
	}
	return string(data), nil
}

// --- Activity: WriteExecutionLog ---

type WriteExecutionLogParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	Level           string
	Message         string
}

// executionLogIDNamespace is a fixed, arbitrary UUID used only as uuid.NewSHA1's namespace below.
// It carries no meaning of its own, but it must never change: every log id derived against it
// would change too, and a retry in flight across the change would stop matching the id its
// earlier attempt already wrote under.
var executionLogIDNamespace = uuid.MustParse("c4e95f03-8e46-4ee7-8214-c49b1a23b9d8")

// executionLogID derives a stable id for one scheduled WriteExecutionLog activity from its
// workflow id, workflow run id and activity id -- all three stay the same across Temporal's
// retries of one scheduled activity, so a retry fixes the same id and the API's insert-if-absent
// drops the repeat instead of writing the log line twice.
func executionLogID(info temporalactivity.Info) uuid.UUID {
	identity := info.WorkflowExecution.ID + "/" + info.WorkflowExecution.RunID + "/" + info.ActivityID
	return uuid.NewSHA1(executionLogIDNamespace, []byte(identity))
}

func (a *Activities) WriteExecutionLog(ctx context.Context, params WriteExecutionLogParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	logID := executionLogID(activityInfo(ctx))
	return a.client.WriteExecutionLog(ctx, params.RunID, params.NodeExecutionID, logID, params.Level, params.Message)
}

// --- Activity: UpdateNodeExecutionStatus ---

type UpdateNodeExecStatusParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	Status          string
	Result          *string
	ErrorMessage    *string
	ArtifactRefs    *string // NEW: nil → field omitted from PUT body; set for completed human gate nodes
	FinalizeMode    *string // nil → field omitted, leaving the node's finalize mode as it is
}

func (a *Activities) UpdateNodeExecutionStatus(ctx context.Context, params UpdateNodeExecStatusParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	return a.client.UpdateNodeExecution(ctx, params.RunID, params.NodeExecutionID, state.UpdateNodeExecutionParams{
		Status:       params.Status,
		Result:       params.Result,
		ErrorMessage: params.ErrorMessage,
		ArtifactRefs: params.ArtifactRefs, // NEW
		FinalizeMode: params.FinalizeMode,
	})
}

type DeleteAgentJobParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
}

func (a *Activities) DeleteAgentJob(_ context.Context, _ DeleteAgentJobParams) error {
	return fmt.Errorf("activity dispatched to Worker task queue, not the orchestrator")
}

type FetchPodLogsParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	TailLines       int
}

func (a *Activities) FetchPodLogs(_ context.Context, _ FetchPodLogsParams) (string, error) {
	return "", fmt.Errorf("activity dispatched to Worker task queue, not the orchestrator")
}

// --- Activity: GetNodeDecision ---

// DecisionRefusedType types the error of a stored decision the API refuses to release.
const DecisionRefusedType = apiclient.DecisionRefusedType

type GetNodeDecisionParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
}

func (a *Activities) GetNodeDecision(ctx context.Context, params GetNodeDecisionParams) (string, error) {
	if err := guardRun(ctx, params.RunID); err != nil {
		return "", err
	}
	return a.client.GetNodeDecision(ctx, params.RunID, params.NodeExecutionID)
}

// --- Activity: SetNodeDecision ---

type SetNodeDecisionParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	Decision        string
}

func (a *Activities) SetNodeDecision(ctx context.Context, params SetNodeDecisionParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	return a.client.SetNodeDecision(ctx, params.RunID, params.NodeExecutionID, params.Decision)
}

// --- Activity: SetTraversedEdges ---

type SetTraversedEdgesParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	EdgeIDs         []uuid.UUID
}

func (a *Activities) SetTraversedEdges(ctx context.Context, params SetTraversedEdgesParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	return a.client.SetTraversedEdges(ctx, params.RunID, params.NodeExecutionID, params.EdgeIDs)
}

// --- Activity: ReportEdgeStates ---

type ReportEdgeStatesParams struct {
	RunID uuid.UUID
	Edges []state.EdgeStateEntry
}

func (a *Activities) ReportEdgeStates(ctx context.Context, params ReportEdgeStatesParams) error {
	if err := guardRun(ctx, params.RunID); err != nil {
		return err
	}
	return a.client.PutEdgeStates(ctx, params.RunID, params.Edges)
}
