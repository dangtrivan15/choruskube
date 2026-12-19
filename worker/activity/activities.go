// Package activity runs the agent-step Temporal activities against the workload API — the only
// application surface a Worker touches.
package activity

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	temporalactivity "go.temporal.io/sdk/activity"
	"go.temporal.io/sdk/temporal"

	"github.com/dangtrivan15/choruskube/worker/callback"
	"github.com/dangtrivan15/choruskube/worker/credential"
	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/github"
	"github.com/dangtrivan15/choruskube/worker/modelproxy"
	"github.com/dangtrivan15/choruskube/worker/workload"
)

// Async completion is signaled with temporalactivity.ErrResultPending. Do NOT substitute a custom
// sentinel: only the SDK's own is intercepted at the framework level to keep the activity "open".

// workloadClient is the subset of *workload.Client this package calls, declared at the point of use
// so a test can inject a fake. *workload.Client satisfies it unchanged.
type workloadClient interface {
	PrepareWorkload(ctx context.Context, params workload.PrepareParams) (*workload.PrepareResponse, error)
	CompleteWorkload(ctx context.Context, params workload.CompleteParams) error
	WriteExecutionLog(ctx context.Context, runID, nodeExecID uuid.UUID, level, message string)
	GetNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (*workload.NodeExecution, error)
}

var _ workloadClient = (*workload.Client)(nil)

// Activities runs agent-step activities against a workload.Client.
type Activities struct {
	client    workloadClient
	executor  executor.Executor
	hashCache *callback.HashCache
	Pending   *PendingCache
	resolver  *templateResolver
	// sessions is nil when the client cannot reach the warm-pod routes; every node then launches
	// its own pod.
	sessions  sessionClient
	idleLimit time.Duration
	// CallbackURL is the endpoint agent pods POST results to. Empty would launch an agent with no
	// way to report back, hanging the activity until StartToClose, so ExecuteAINodeFromSnapshot
	// rejects it up front.
	CallbackURL string

	// credentials is the single authority on what an agent pod launches with — nil fails
	// executeLocally before launch and fails every gate GitHub step, which has no other token
	// source.
	credentials credential.Provider
	// modelCredentials holds, per vendor, each AI run's real credential for the Worker's model
	// proxy; the pod only ever holds a stand-in. A vendor with no store fails executeLocally for
	// an AI node before prepare.
	modelCredentials map[string]*modelproxy.CredentialStore
	gh               *github.Client
}

// SetCredentials sets the provider that decides what an agent pod launches with and where a
// Worker's GitHub token comes from. Call it before registering the Activities with a Temporal
// worker; executeLocally refuses to run without one.
func (a *Activities) SetCredentials(p credential.Provider) { a.credentials = p }

// SetModelCredentials sets, per vendor, the store that vendor's model proxy reads each run's real
// credential from. Call it before registering the Activities; an AI node refuses to launch
// without its vendor's store.
func (a *Activities) SetModelCredentials(stores map[string]*modelproxy.CredentialStore) {
	a.modelCredentials = stores
}

// SetGitHub sets the client for GitHub calls made on the Worker. Call it before registering the
// Activities with a Temporal worker.
func (a *Activities) SetGitHub(c *github.Client) { a.gh = c }

// Registrar is the part of a Temporal worker that registers activities.
type Registrar interface {
	RegisterActivityWithOptions(a interface{}, options temporalactivity.RegisterOptions)
}

// Register registers every activity method of a under its method name. The setters above are
// exported but are not activities, and the SDK panics at Worker start on a method it cannot run.
func Register(r Registrar, a *Activities) {
	r.RegisterActivityWithOptions(a, temporalactivity.RegisterOptions{SkipInvalidStructFunctions: true})
}

// NewWithExecutor returns Activities that run each workload locally through exec. cache is
// populated with each execution's job-secret hash so the Worker's callback server can authenticate
// the agent's completion POST without a round trip. Set CallbackURL on the
// result before registering it with a Temporal worker.
func NewWithExecutor(client workloadClient, exec executor.Executor, cache *callback.HashCache) *Activities {
	// Sessions need an executor that can extend, delete and read a session's pod: without one a
	// pod could be claimed that nothing can ever clean up.
	var sessions sessionClient
	if _, ok := exec.(executor.SessionExecutor); ok {
		sessions, _ = client.(sessionClient)
	}
	slog.Info("warm-pod sessions", "enabled", sessions != nil)
	return &Activities{
		sessions:  sessions,
		idleLimit: DefaultIdleLimit,
		client:    client,
		executor:  exec,
		hashCache: cache,
		Pending:   NewPendingCache(),
		resolver:  newTemplateResolver(),
	}
}

// --- Activity: ExecuteAINodeFromSnapshot ---

// ExecuteAINodeFromSnapshotParams must stay field-for-field identical to the orchestrator's mirror
// of the same name: Temporal's data converter serializes that struct to JSON and deserializes into
// this one, so any divergence in field name, order, or nesting silently drops or blanks data on
// arrival rather than failing loudly.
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

// TaskContext carries the triggering Task's identity, broadcast into config.json's task_context
// for every node execution in a task-triggered run. TaskID == "" means the run was not
// Task-triggered; StoryID/EpicID may independently be "" even when TaskID is set.
type TaskContext struct {
	TaskID     string
	TaskTitle  string
	StoryID    string
	StoryTitle string
	EpicID     string
	EpicTitle  string
	// OpenBlockers lists the triggering Task's own direct, not-yet-done incoming blocking edges,
	// threaded into config.json's task_context.open_blockers. Empty omits the key entirely.
	OpenBlockers []OpenBlockerParam
}

type Session struct {
	// Set only when this iteration resumes a session parked by a previous one: the entrypoint
	// restores the transcript and resumes it through the runtime. Empty starts a fresh session.
	ID           string
	ArtifactPath string
}

// OpenBlockerParam mirrors one entry of state.SnapshotOpenBlocker, flattened into the activity's
// plain-string param shape.
type OpenBlockerParam struct {
	ItemType string
	ItemID   string
	Title    string
	Status   string
}

// CallbackResult is the result type returned when the activity is completed externally
type CallbackResult struct {
	Status       string `json:"status"`
	Result       string `json:"result"`
	ArtifactRefs string `json:"artifact_refs"`
	ErrorMessage string `json:"error_message"`
	// Set only when Status == "rate_limited". ResumeAt is when the org's model
	// quota resets; the workflow sleeps until then rather than failing the node.
	// SessionArtifactPath is empty when the transcript upload failed, in which
	// case the next iteration starts a fresh agent session.
	ResumeAt            time.Time `json:"resume_at"`
	SessionID           string    `json:"session_id"`
	SessionArtifactPath string    `json:"session_artifact_path"`
}

func (a *Activities) ExecuteAINodeFromSnapshot(ctx context.Context, params ExecuteAINodeFromSnapshotParams) (CallbackResult, error) {
	if a.CallbackURL == "" {
		return CallbackResult{}, fmt.Errorf("activities: CallbackURL must be set before executing")
	}
	runID, err := runIDOf(ctx)
	if err != nil {
		return CallbackResult{}, err
	}
	// Params and the scheduling workflow must name the same run; a mismatch is a wiring bug, and
	// continuing would send a pair the server refuses as an unexplained node failure instead of this.
	if runID != params.Identity.RunID {
		return CallbackResult{}, fmt.Errorf("activity params name run %s but its workflow is run %s", params.Identity.RunID, runID)
	}

	// Resolve prompt template
	vars := params.Inputs.Variables
	if vars == nil {
		vars = map[string]string{}
	}
	resolvedPrompt, err := a.resolver.resolve(params.Node.PromptTemplate, vars)
	if err != nil {
		return CallbackResult{}, fmt.Errorf("resolve prompt: %w", err)
	}

	// Append predecessor artifact refs to the prompt. Variables from LoadPredecessorInputs use keys
	// "input.{label}.result" (text, skipped here) and "input.{label}.{filename}" (object path).
	// Anything already in InputArtifacts is skipped: the entrypoint materialises those under
	// /workspace/in/{label}/{filename}, so annotating them would send the agent after a file it has.
	// The two maps spell the file differently ("input.{label}.{filename}" vs "{label}/{filename}"),
	// so compare on the translated key; a filename may contain dots, hence the join over parts[2:].
	var artifactLines []string
	for key, val := range params.Inputs.Variables {
		parts := strings.Split(key, ".")
		if len(parts) < 3 || parts[0] != "input" || parts[len(parts)-1] == "result" {
			continue
		}
		if _, materialised := params.Inputs.InputArtifacts[parts[1]+"/"+strings.Join(parts[2:], ".")]; materialised {
			continue
		}
		artifactLines = append(artifactLines, fmt.Sprintf("- %s: %s", key, val))
	}
	if len(artifactLines) > 0 {
		sort.Strings(artifactLines)
		resolvedPrompt += "\n\n---\n**Predecessor Artifacts**" +
			" (download with `artifact get <object-path> <local-path>`):\n" +
			strings.Join(artifactLines, "\n")
	}

	// Append run-level inputs: attachments the user uploaded at run start, bundled into every
	// node's input_artifacts under the "run_input/" prefix. entrypoint.sh downloads them silently
	// to /workspace/in/run_input/, so without this suffix the model would not know they exist.
	var runInputLines []string
	for key, val := range params.Inputs.InputArtifacts {
		if strings.HasPrefix(key, "run_input/") {
			runInputLines = append(runInputLines, fmt.Sprintf("- %s: %s", key, val))
		}
	}
	if len(runInputLines) > 0 {
		sort.Strings(runInputLines)
		resolvedPrompt += "\n\n---\n**Run Inputs**" +
			" (uploaded at run start, downloaded to `/workspace/in/run_input/`):\n" +
			strings.Join(runInputLines, "\n")
	}

	a.client.WriteExecutionLog(ctx, runID, params.Identity.NodeExecutionID, "info",
		fmt.Sprintf("Prompt resolved (%d chars)", len(resolvedPrompt)))

	configJSON := a.buildConfigJSON(params, resolvedPrompt)

	return a.executeLocally(ctx, runID, params, configJSON)
}

// buildConfigJSON assembles the agent pod's config.json — everything the entrypoint reads to run
// one node execution — with object storage paths prefixed by OrgSlug. Output paths are keyed by
// NodeExecutionID so a re-executed or self-looping node owns its own prefix instead of overwriting
// a prior iteration's artifacts.
func (a *Activities) buildConfigJSON(params ExecuteAINodeFromSnapshotParams, resolvedPrompt string) map[string]interface{} {
	vars := params.Inputs.Variables
	if vars == nil {
		vars = map[string]string{}
	}
	baseOutputPath := fmt.Sprintf("runs/%s/%s/out/", params.Identity.RunID, params.Identity.NodeExecutionID)
	outputPath := prefixPath(params.OrgSlug, baseOutputPath)
	configJSON := map[string]interface{}{
		"node_execution_id": params.Identity.NodeExecutionID.String(),
		"run_id":            params.Identity.RunID.String(),
		"prompt":            resolvedPrompt,
		"callback_url":      a.CallbackURL,
		"output_path":       outputPath,
		"input_artifacts":   params.Inputs.InputArtifacts,
		"executor_type":     params.Node.ExecutorType,
		"api_server_url":    callbackBase(a.CallbackURL),
	}
	// Emitted only when the node names one: a script node of a run without a runtime launches no agent.
	if params.Node.Runtime != "" {
		configJSON["runtime"] = params.Node.Runtime
	}
	// Emitted only when non-empty: an absent key tells the entrypoint every input is best-effort.
	if len(params.Inputs.RequiredInputArtifacts) > 0 {
		configJSON["required_input_artifacts"] = params.Inputs.RequiredInputArtifacts
	}
	if params.Repos.RepoURL != "" {
		configJSON["repo_url"] = params.Repos.RepoURL
	}
	if params.Repos.WorkingBranch != "" {
		configJSON["working_branch"] = params.Repos.WorkingBranch
	}
	if params.Node.Command != "" {
		configJSON["command"] = params.Node.Command
	}
	configJSON["github_token_url"] = workerGitHubTokenURL(a.CallbackURL, params.Identity.RunID, params.Identity.NodeExecutionID)
	baseRunLogPath := fmt.Sprintf("runs/%s/run_log.md", params.Identity.RunID)
	runLogPath := prefixPath(params.OrgSlug, baseRunLogPath)
	configJSON["run_log_path"] = runLogPath
	if params.Node.NeedDecision {
		configJSON["need_decision"] = true
	}
	if params.Node.NeedsPR {
		configJSON["needs_pr"] = true
	}
	if params.Node.RepoSessions {
		configJSON["repo_sessions"] = true
	}
	if params.Node.StoryCommitCheck {
		configJSON["story_commit_check"] = true
	}
	if params.Node.OutputSpec != "" && params.Node.OutputSpec != "{}" {
		configJSON["output_spec"] = params.Node.OutputSpec
	}
	// Emitted only when the template declares a Supervisor: the entrypoint's escalation block is
	// gated on this key, so omitting it keeps that block silent for every other template.
	if params.Node.SupervisorLabel != "" {
		configJSON["supervisor"] = map[string]string{
			"label": params.Node.SupervisorLabel,
			"name":  "Supervisor",
		}
	}
	if params.Node.Iteration > 0 {
		configJSON["iteration"] = params.Node.Iteration
	}
	if len(params.Repos.List) > 0 {
		configJSON["repos"] = params.Repos.List
		if params.Repos.TestAffectedOnly {
			configJSON["test_affected_only"] = true
		}
	} else if tc, ok := vars["run.test_command"]; ok && tc != "" {
		// Single-repo runs don't populate repos[]; expose test_command at the top level so
		// run-all-tests finds it — the repo content lives directly at /workspace/repo, not a
		// /workspace/repo/<name>/ subdirectory.
		configJSON["test_command"] = tc
	}
	if params.Node.Model != "" {
		configJSON["model"] = params.Node.Model
	}
	if params.Node.Effort != "" {
		configJSON["effort"] = params.Node.Effort
	}
	// Written only when configured; otherwise the agent applies its own default budget.
	if params.Node.MaxTurns != "" {
		configJSON["max_turns"] = params.Node.MaxTurns
	}
	if params.Session.ID != "" {
		configJSON["session_id"] = params.Session.ID
		configJSON["session_artifact_path"] = params.Session.ArtifactPath
	}
	if params.Node.MaxRetries != "" {
		configJSON["max_retries"] = params.Node.MaxRetries
	}
	if params.TaskContext.TaskID != "" {
		taskContext := map[string]interface{}{
			"task_id":     params.TaskContext.TaskID,
			"task_title":  params.TaskContext.TaskTitle,
			"story_id":    params.TaskContext.StoryID,
			"story_title": params.TaskContext.StoryTitle,
			"epic_id":     params.TaskContext.EpicID,
			"epic_title":  params.TaskContext.EpicTitle,
		}
		if len(params.TaskContext.OpenBlockers) > 0 {
			openBlockers := make([]map[string]interface{}, 0, len(params.TaskContext.OpenBlockers))
			for _, b := range params.TaskContext.OpenBlockers {
				openBlockers = append(openBlockers, map[string]interface{}{
					"item_type": b.ItemType,
					"item_id":   b.ItemID,
					"title":     b.Title,
					"status":    b.Status,
				})
			}
			taskContext["open_blockers"] = openBlockers
		}
		configJSON["task_context"] = taskContext
	}

	return configJSON
}

// callbackBase is the root of the host the pod already calls back to.
func callbackBase(callbackURL string) string {
	return strings.TrimSuffix(strings.TrimRight(callbackURL, "/"), "/api/v1/callback")
}

// workerGitHubTokenURL addresses the token route on the same host the pod already calls back to.
func workerGitHubTokenURL(callbackURL string, runID, nodeExecID uuid.UUID) string {
	return fmt.Sprintf("%s/api/v1/github-token?run_id=%s&execution_id=%s", callbackBase(callbackURL), runID, nodeExecID)
}

// noModelVendor is the vendor value of a runtime that calls no model.
const noModelVendor = "none"

// workerModelBaseURL addresses vendor's model proxy on the same host the pod already calls back to.
func workerModelBaseURL(callbackURL, vendor string, runID, nodeExecID uuid.UUID) string {
	return modelproxy.BaseURL(callbackBase(callbackURL), vendor, runID, nodeExecID)
}

// executeLocally resolves credentials via prepare, launches the workload itself through
// a.executor, then reports the result via complete.
func (a *Activities) executeLocally(ctx context.Context, runID uuid.UUID, params ExecuteAINodeFromSnapshotParams, configJSON map[string]interface{}) (CallbackResult, error) {
	// Checked before prepare, not just before launch: without a provider there is no authority
	// to decide what the pod launches with, so nothing about this node should proceed at all.
	if a.credentials == nil {
		return CallbackResult{}, errors.New("no credential provider set: call SetCredentials before registering the Activities")
	}
	vendor := params.Node.ModelVendor
	if launchesAgent(params.Node.ExecutorType) {
		if params.Node.Runtime == "" || vendor == "" {
			return CallbackResult{}, temporal.NewNonRetryableApplicationError(
				"the run names no agent runtime or model vendor; the api-server must be a release that names one on every run",
				"NoAgentRuntime", nil)
		}
	}
	if !launchesAgent(params.Node.ExecutorType) || vendor == noModelVendor {
		vendor = ""
	}
	// Refused before prepare: a vendor with no store would leave the proxy unable to serve the
	// pod's model calls, which surfaces only as the agent's own failure.
	if vendor != "" && a.modelCredentials[vendor] == nil {
		return CallbackResult{}, temporal.NewNonRetryableApplicationError(
			fmt.Sprintf("no model credential store for vendor %q: call SetModelCredentials with it before registering the Activities", vendor),
			"UnknownModelVendor", nil)
	}

	prep, err := a.client.PrepareWorkload(ctx, workload.PrepareParams{
		RunID:          runID,
		NodeExecID:     params.Identity.NodeExecutionID,
		TemplateNodeID: params.Identity.TemplateNodeID,
		ConfigJSON:     configJSON,
	})
	if err != nil {
		return CallbackResult{}, fmt.Errorf("prepare workload: %w", err)
	}

	// A fresh secret per execution: the workload proves its identity by presenting it back on
	// its completion callback, verified against the hash cached below.
	secret, _, err := executor.GenerateJobSecret()
	if err != nil {
		return CallbackResult{}, fmt.Errorf("generate job secret: %w", err)
	}

	attached := credential.Agent{}
	if vendor != "" {
		attached.ModelCredential = prep.ModelCredentials[vendor]
	}
	if prep.Registry != nil {
		attached.Registry = &credential.Registry{
			Host:     prep.Registry.Host,
			Username: prep.Registry.Username,
			Password: prep.Registry.Password,
		}
	}
	// The provider is the single authority on what the pod launches with: one holding its own
	// credentials ignores attached and uses only its own; one that holds nothing passes attached
	// straight through.
	agent, err := a.credentials.AgentCredentials(ctx, runID, attached, vendor)
	if err != nil {
		if errors.Is(err, credential.ErrNoModelCredential) {
			return CallbackResult{}, temporal.NewNonRetryableApplicationError(err.Error(), "NoModelCredential", err)
		}
		return CallbackResult{}, fmt.Errorf("agent credentials: %w", err)
	}

	// agent.ModelCredential never reaches the pod, whatever the provider returned: an agent's
	// pod gets only the execution's job secret, any other node none.
	creds := executor.NodeCredentials{Registry: toExecRegistry(agent.Registry)}
	var env map[string]string
	if vendor != "" {
		a.modelCredentials[vendor].Put(runID, agent.ModelCredential)
		env = map[string]string{"CHORUSKUBE_MODEL_BASE_URL": workerModelBaseURL(a.CallbackURL, vendor, runID, params.Identity.NodeExecutionID)}
	}

	execParams := executor.ExecutionParams{
		Environment:     env,
		RunID:           runID,
		NodeExecutionID: params.Identity.NodeExecutionID,
		NodeID:          params.Identity.TemplateNodeID,
		Image:           prep.Image,
		JobSecret:       secret,
		Credentials:     creds,
		ConfigJSON:      configJSON,
		CallbackURL:     a.CallbackURL,
		EnableDocker:    prep.EnableDocker,
		DindImage:       prep.DindImage,
		// The namespace a workload launches into is bound to the executor instance, not passed
		// per call; the single-tenant core executor uses its one Config.Namespace.
		Identity: executor.ExecutionIdentity{
			ServiceAccount: prep.ServiceAccount,
		},
	}
	// Request only: the executor derives every memory limit from the request, so a project sized
	// below the default also gets a smaller limit, and a capped one may not exceed the default.
	if prep.AgentMemoryRequest != "" {
		execParams.AgentResources = &executor.AgentResources{MemoryRequest: prep.AgentMemoryRequest}
	}
	execParams.DindMemoryRequest = prep.DindMemoryRequest
	execParams.MemoryCeilingExempt = prep.MemoryCeilingExempt

	// Captured before launch so the executor can stamp the workload with its own bounds; also
	// the one place that holds Temporal's own addressing for the activity the agent's callbacks
	// must reach, reused below for that.
	info := activityInfo(ctx)
	execParams.Bounds = executor.Bounds{
		ActivityTimeout:  info.StartToCloseTimeout,
		HeartbeatTimeout: info.HeartbeatTimeout,
	}

	var launched launchedWorkload
	if a.sessions != nil {
		launched, err = a.runOnSession(ctx, runID, prep, params.Node.Runtime, env, configJSON, execParams)
		if err != nil {
			return CallbackResult{}, err
		}
	} else {
		result, err := a.executor.Execute(ctx, execParams)
		if err != nil {
			return CallbackResult{}, fmt.Errorf("execute: %w", err)
		}
		launched = launchedWorkload{podName: result.PodName, jobSecretHash: result.JobSecretHash}
		a.hashCache.Put(params.Identity.NodeExecutionID, launched.jobSecretHash)
	}

	// Both caches are populated before complete is even called: the workload can call back the
	// moment it starts, racing this activity's own report to the API server -- CompleteWorkload
	// below is a network round trip a fast (e.g. script) workload can easily win. The session
	// path caches its hash itself, before its own network calls.
	a.Pending.Put(params.Identity.NodeExecutionID, PendingCompletion{
		Namespace:  info.Namespace,
		TaskQueue:  info.TaskQueue,
		WorkflowID: info.WorkflowExecution.ID,
		ActivityID: info.ActivityID,
	})

	if err := a.client.CompleteWorkload(ctx, workload.CompleteParams{
		RunID:         runID,
		NodeExecID:    params.Identity.NodeExecutionID,
		PodName:       launched.podName,
		JobSecretHash: launched.jobSecretHash,
	}); err != nil {
		return CallbackResult{}, fmt.Errorf("complete workload: %w", err)
	}

	slog.Info("agent launched", "node_execution_id", params.Identity.NodeExecutionID, "pod_name", launched.podName)
	a.client.WriteExecutionLog(ctx, runID, params.Identity.NodeExecutionID, "info",
		fmt.Sprintf("Agent launched: %s", launched.podName))

	return CallbackResult{}, temporalactivity.ErrResultPending
}

func toExecRegistry(r *credential.Registry) *executor.RegistryCredentials {
	if r == nil {
		return nil
	}
	return &executor.RegistryCredentials{Host: r.Host, Username: r.Username, Password: r.Password}
}

// launchesAgent is true for the executor types whose pod runs an agent runtime; a human node never
// reaches a launch, and a script node runs none.
func launchesAgent(executorType string) bool {
	return strings.EqualFold(executorType, "ai") || strings.EqualFold(executorType, "both")
}

// --- Activity: DeleteAgentJob ---

type DeleteAgentJobParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
}

func (a *Activities) DeleteAgentJob(ctx context.Context, params DeleteAgentJobParams) error {
	// First, so a delete that fails still leaves the stopped node's secret refused here.
	a.hashCache.Finish(params.NodeExecutionID)
	id, found, err := a.sessionOf(ctx, params.RunID, params.NodeExecutionID)
	if err != nil {
		return err
	}
	if found {
		return a.deleteSessionPod(ctx, params.RunID, params.NodeExecutionID, id)
	}
	return a.executor.Cleanup(ctx, params.NodeExecutionID)
}

// --- Activity: FetchPodLogs ---

type FetchPodLogsParams struct {
	RunID           uuid.UUID
	NodeExecutionID uuid.UUID
	TailLines       int
}

func (a *Activities) FetchPodLogs(ctx context.Context, params FetchPodLogsParams) (string, error) {
	tailLines := params.TailLines
	if tailLines <= 0 {
		tailLines = 50
	}
	id, found, err := a.sessionOf(ctx, params.RunID, params.NodeExecutionID)
	if err != nil {
		// The lookup confirms nothing, so only real logs answer; anything else fails and is retried.
		logs, logsErr := a.executor.GetLogs(ctx, params.NodeExecutionID, tailLines)
		if logsErr != nil || logs == executor.NoPodFound || logs == executor.NoContainerFound {
			return "", err
		}
		slog.Warn("find session for logs", "node_execution_id", params.NodeExecutionID, "error", err)
		return logs, nil
	}
	if found {
		return a.executor.(executor.SessionExecutor).SessionLogs(ctx, params.RunID, params.NodeExecutionID, id, tailLines)
	}
	return a.executor.GetLogs(ctx, params.NodeExecutionID, tailLines)
}

// prefixPath namespaces an object storage key by org slug, so each organization's runs live
// under separate prefixes; orgSlug == "" keeps the legacy unprefixed key.
func prefixPath(orgSlug, key string) string {
	if orgSlug == "" {
		return key
	}
	return orgSlug + "/" + key
}

// varPattern matches {variable.name} style placeholders.
var varPattern = regexp.MustCompile(`\{([a-zA-Z_][a-zA-Z0-9_.]*)\}`)

// templateResolver substitutes {variable} placeholders in a prompt template with values from
// a map. Double-brace sequences ({{...}}) are treated as literal text and are not substituted.
type templateResolver struct{}

func newTemplateResolver() *templateResolver {
	return &templateResolver{}
}

// resolve substitutes all {variable} placeholders in template with the corresponding values
// from vars and returns an error listing any variable referenced but not present in vars.
func (r *templateResolver) resolve(template string, vars map[string]string) (string, error) {
	var missingVars []string

	// Protect double-brace sequences by replacing them with sentinels that
	// contain no braces, so the variable regex cannot match inside them.
	const openSentinel = "\x00OPEN\x00"
	const closeSentinel = "\x00CLOSE\x00"
	protected := strings.ReplaceAll(template, "{{", openSentinel)
	protected = strings.ReplaceAll(protected, "}}", closeSentinel)

	result := varPattern.ReplaceAllStringFunc(protected, func(match string) string {
		key := match[1 : len(match)-1]
		if val, ok := vars[key]; ok {
			return val
		}
		missingVars = append(missingVars, key)
		return match
	})

	result = strings.ReplaceAll(result, openSentinel, "{{")
	result = strings.ReplaceAll(result, closeSentinel, "}}")

	if len(missingVars) > 0 {
		return "", fmt.Errorf("unresolved variables: %v", missingVars)
	}
	return result, nil
}
