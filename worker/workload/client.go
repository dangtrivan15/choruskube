// Package workload calls the API server's Worker-facing routes: preparing and recording a
// Worker-launched workload, node-execution reads, status and logs, and a run's GitHub token
// scope.
package workload

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Client calls the API server's Worker workload endpoints.
type Client struct {
	baseURL string
	// credential is read per request, not captured once: the renewal loop replaces the process's
	// credential while requests are in flight, and a captured value would outlive it.
	credential func() string
	hc         *http.Client
}

// NewClient returns a Client that authenticates every request to the API server at baseURL
// with a Bearer token from credential. hc defaults to a 30-second-timeout client when nil: a
// workload call made inside a long activity timeout with MaximumAttempts: 1 means an unbounded
// client would let one hung request stall a node for the whole timeout with no retry.
func NewClient(baseURL string, credential func() string, hc *http.Client) *Client {
	// Fail at the wiring mistake here, rather than let the first request panic inside an activity
	// where Temporal would retry a permanent misconfiguration.
	if credential == nil {
		panic("workload.NewClient: credential must not be nil")
	}
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), credential: credential, hc: hc}
}

// APIError represents an HTTP error response from the API server.
type APIError struct {
	StatusCode int
	Body       string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("api error %d: %s", e.StatusCode, e.Body)
}

func (c *Client) do(req *http.Request) ([]byte, error) {
	req.Header.Set("Authorization", "Bearer "+c.credential())
	resp, err := c.hc.Do(req)
	if err != nil {
		return nil, fmt.Errorf("api request failed: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read response body: %w", err)
	}
	if resp.StatusCode >= 400 {
		return nil, &APIError{StatusCode: resp.StatusCode, Body: string(body)}
	}
	return body, nil
}

func (c *Client) doJSON(ctx context.Context, method, path string, reqBody interface{}) ([]byte, error) {
	var bodyReader io.Reader
	if reqBody != nil {
		data, err := json.Marshal(reqBody)
		if err != nil {
			return nil, fmt.Errorf("marshal request body: %w", err)
		}
		bodyReader = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return nil, fmt.Errorf("create request: %w", err)
	}
	if reqBody != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	return c.do(req)
}

// nodeExecPath addresses one node execution within the run that owns it. The run id is part of
// the path, not a body field, because the server authorizes the credential against it.
func nodeExecPath(runID, nodeExecID uuid.UUID) string {
	return fmt.Sprintf("/worker/runs/%s/node-executions/%s", runID, nodeExecID)
}

// workloadPath addresses the workload sub-resource of one node execution.
func workloadPath(runID, nodeExecID uuid.UUID) string {
	return nodeExecPath(runID, nodeExecID) + "/workload"
}

// NodeExecution is the minimal GET response from the node-execution endpoint. Namespace is
// resolved server-side (empty in single-tenant, which runs no per-org namespaces); teardown and
// hash-recovery pass it to the executor to address resources by name without a cluster-wide search.
type NodeExecution struct {
	ID        uuid.UUID `json:"id"`
	Status    string    `json:"status"`
	Namespace string    `json:"namespace"`
	// JobSecretHash is the hash of the secret the execution's pod authenticates with, as the API
	// server recorded it at launch or handover; empty when none is recorded.
	JobSecretHash string `json:"jobSecretHash"`
}

// ErrNotLive is wrapped by a JobSecretHash error that is the API server's answer: the execution is
// not pending or running, or the API server refused it. Any other error means it could not be asked.
var ErrNotLive = errors.New("execution is not pending or running")

// RefusesExecution reports whether an API status is a refusal of the execution itself. 401 (the
// Worker's own credential), 408 and 429 are not: they say nothing about the execution, and are
// answered as retryable.
func RefusesExecution(status int) bool {
	switch status {
	case http.StatusUnauthorized, http.StatusRequestTimeout, http.StatusTooManyRequests:
		return false
	}
	return status >= 400 && status < 500
}

// Live reports whether the execution's pod may still be working. It is an allowlist so a status
// added later fails closed.
func (ne *NodeExecution) Live() bool {
	return ne.Status == "pending" || ne.Status == "running"
}

// UpdateStatusRequest is the PUT body for the node-execution status endpoint.
type UpdateStatusRequest struct {
	Status       string `json:"status"`
	Result       string `json:"result,omitempty"`
	ArtifactRefs string `json:"artifact_refs,omitempty"`
	PodName      string `json:"pod_name,omitempty"`
	ErrorMessage string `json:"error_message,omitempty"`
}

// WriteLogRequest is the POST body for the node-execution logs endpoint.
type WriteLogRequest struct {
	Level   string `json:"level"`
	Message string `json:"message"`
}

// GetNodeExecution reads the current status of a node execution from the API server.
func (c *Client) GetNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (*NodeExecution, error) {
	resp, err := c.doJSON(ctx, http.MethodGet, nodeExecPath(runID, nodeExecID), nil)
	if err != nil {
		return nil, fmt.Errorf("get node execution: %w", err)
	}
	var result NodeExecution
	if err := json.Unmarshal(resp, &result); err != nil {
		return nil, fmt.Errorf("unmarshal node execution: %w", err)
	}
	return &result, nil
}

// JobSecretHash reads the secret hash the API server holds for a node execution; it is an error
// for there to be none or for the execution to be past running: a warm pod outlives its node, so
// a finished node's secret must stop authenticating on the execution's status alone.
func (c *Client) JobSecretHash(ctx context.Context, runID, nodeExecID uuid.UUID) (string, error) {
	ne, err := c.GetNodeExecution(ctx, runID, nodeExecID)
	if err != nil {
		var apiErr *APIError
		if errors.As(err, &apiErr) && RefusesExecution(apiErr.StatusCode) {
			return "", fmt.Errorf("%w: %w", ErrNotLive, err)
		}
		return "", err
	}
	if !ne.Live() {
		return "", fmt.Errorf("%w: execution %s is %s", ErrNotLive, nodeExecID, ne.Status)
	}
	if ne.JobSecretHash != "" {
		return ne.JobSecretHash, nil
	}
	// A pulled node's hash reaches its execution only with the claiming Worker's workload/complete.
	// Until then it is on the session the node acknowledged, and a Worker that crashed in between
	// would otherwise leave the node unable to authenticate anywhere.
	hash, err := c.acknowledgedWorkHash(ctx, runID, nodeExecID)
	if err != nil {
		return "", fmt.Errorf("no job secret hash recorded for execution %s: %w", nodeExecID, err)
	}
	return hash, nil
}

// acknowledgedWorkHash is the hash a warm pod minted for nodeExecID, while the pod is busy with it.
func (c *Client) acknowledgedWorkHash(ctx context.Context, runID, nodeExecID uuid.UUID) (string, error) {
	id, found, err := c.SessionByExecution(ctx, runID, nodeExecID)
	if err != nil {
		return "", err
	}
	if !found {
		return "", errors.New("the execution is on no warm pod")
	}
	s, err := c.GetSession(ctx, runID, id)
	if err != nil {
		return "", err
	}
	if s.State != "busy" || !s.WorkAcknowledged || s.BoundNodeExecutionID == nil || *s.BoundNodeExecutionID != nodeExecID || s.WorkSecretHash == "" {
		return "", errors.New("its warm pod holds no acknowledged secret for it")
	}
	return s.WorkSecretHash, nil
}

// UpdateNodeExecution updates the status and associated fields of a node execution.
func (c *Client) UpdateNodeExecution(ctx context.Context, runID, nodeExecID uuid.UUID, req UpdateStatusRequest) error {
	_, err := c.doJSON(ctx, http.MethodPut, nodeExecPath(runID, nodeExecID)+"/status", req)
	if err != nil {
		return fmt.Errorf("update node execution: %w", err)
	}
	return nil
}

// WriteExecutionLog appends a log line to a node execution's log stream.
func (c *Client) WriteExecutionLog(ctx context.Context, runID, nodeExecID uuid.UUID, level, message string) {
	_, _ = c.doJSON(ctx, http.MethodPost, nodeExecPath(runID, nodeExecID)+"/logs", WriteLogRequest{
		Level:   level,
		Message: message,
	})
}

// prepareWorkloadRequest is the template node a Worker will launch and the config.json it will
// launch with. The API server resolves EnableDocker in PrepareResponse from ConfigJSON's own
// executor_type setting.
type prepareWorkloadRequest struct {
	TemplateNodeID uuid.UUID              `json:"templateNodeId"`
	ConfigJSON     map[string]interface{} `json:"configJson"`
}

// RegistryCredentials is a container registry login a Worker needs to pull a private agent image.
type RegistryCredentials struct {
	Host     string `json:"host"`
	Username string `json:"username"`
	Password string `json:"password"`
}

// PrepareResponse is what a Worker needs to launch a workload itself, resolved server-side from
// the stored graph snapshot and DB-held secrets.
type PrepareResponse struct {
	Image        string `json:"image"`
	EnableDocker bool   `json:"enableDocker"`
	// DindImage is the per-project custom dind sidecar image ref resolved server-side. Empty
	// means no override -- the executor falls back to its own configured default.
	DindImage string `json:"dindImage"`
	// AgentMemoryRequest / DindMemoryRequest are the project's memory requests (Kubernetes
	// quantities). Empty means no override -- the deployment default sizes that container.
	AgentMemoryRequest string `json:"agentMemoryRequest"`
	DindMemoryRequest  string `json:"dindMemoryRequest"`
	// MemoryCeilingExempt lets those requests exceed the deployment's default requests. Absent (an
	// older API server) decodes as false, so a version skew caps rather than uncaps.
	MemoryCeilingExempt bool `json:"memoryCeilingExempt"`
	// ModelCredentials is the run's model credential per vendor.
	ModelCredentials map[string]string    `json:"modelCredentials"`
	Registry         *RegistryCredentials `json:"registryCredentials"`
	Namespace        string               `json:"namespace"`
	ServiceAccount   string               `json:"serviceAccount"`
}

// PrepareParams contains everything needed to resolve a workload's launch inputs via the API
// server, without asking it to launch the container.
type PrepareParams struct {
	RunID          uuid.UUID
	NodeExecID     uuid.UUID
	TemplateNodeID uuid.UUID
	ConfigJSON     map[string]interface{}
}

// PrepareWorkload resolves everything a Worker needs to launch this workload itself — image,
// credentials, and identity.
func (c *Client) PrepareWorkload(ctx context.Context, params PrepareParams) (*PrepareResponse, error) {
	body := prepareWorkloadRequest{
		TemplateNodeID: params.TemplateNodeID,
		ConfigJSON:     params.ConfigJSON,
	}
	path := workloadPath(params.RunID, params.NodeExecID) + "/prepare"
	resp, err := c.doJSON(ctx, http.MethodPost, path, body)
	if err != nil {
		return nil, fmt.Errorf("prepare workload: %w", err)
	}
	var result PrepareResponse
	if err := json.Unmarshal(resp, &result); err != nil {
		return nil, fmt.Errorf("unmarshal prepare workload response: %w", err)
	}
	return &result, nil
}

// CompleteRequest is the wire body CompleteWorkload sends: what a Worker reports back after it
// has launched a workload on its own.
type CompleteRequest struct {
	PodName       string `json:"podName"`
	JobSecretHash string `json:"jobSecretHash"`
}

// CompleteParams identifies the node execution CompleteWorkload records completion for.
type CompleteParams struct {
	RunID         uuid.UUID
	NodeExecID    uuid.UUID
	PodName       string
	JobSecretHash string
}

// CompleteWorkload records the pod name and job secret hash for a workload the Worker launched
// itself, and transitions the node execution to running.
func (c *Client) CompleteWorkload(ctx context.Context, params CompleteParams) error {
	body := CompleteRequest{PodName: params.PodName, JobSecretHash: params.JobSecretHash}
	path := workloadPath(params.RunID, params.NodeExecID) + "/complete"
	if _, err := c.doJSON(ctx, http.MethodPost, path, body); err != nil {
		return fmt.Errorf("complete workload: %w", err)
	}
	return nil
}

// GitHubTokenScope asks the API server what a run's GitHub token should cover: its GitHub-hosted
// repositories and the run permission list, neither a credential. The response body is never
// quoted in an error.
func (c *Client) GitHubTokenScope(ctx context.Context, runID uuid.UUID) ([]string, map[string]string, error) {
	resp, err := c.doJSON(ctx, http.MethodGet, fmt.Sprintf("/worker/runs/%s/github-token-scope", runID), nil)
	if err != nil {
		return nil, nil, fmt.Errorf("get github token scope: %w", err)
	}
	var result struct {
		Repositories []string          `json:"repositories"`
		Permissions  map[string]string `json:"permissions"`
	}
	if err := json.Unmarshal(resp, &result); err != nil {
		return nil, nil, errors.New("get github token scope: response is not the expected JSON")
	}
	return result.Repositories, result.Permissions, nil
}

// sessionsPath addresses a run's warm-pod registry.
func sessionsPath(runID uuid.UUID) string {
	return fmt.Sprintf("/worker/runs/%s/agent-sessions", runID)
}

func sessionPath(runID, sessionID uuid.UUID) string {
	return fmt.Sprintf("%s/%s", sessionsPath(runID), sessionID)
}

// SessionState is the registry's view of one warm pod. The pod writes hello and the work's
// acknowledgement; the claiming Worker writes the work. The Worker only reads the state back.
type SessionState struct {
	State                string          `json:"state"`
	PodName              string          `json:"podName"`
	Hello                bool            `json:"hello"`
	BoundNodeExecutionID *uuid.UUID      `json:"boundNodeExecutionId"`
	Work                 json.RawMessage `json:"work"`
	WorkAcknowledged     bool            `json:"workAcknowledged"`
	WorkSecretHash       string          `json:"workSecretHash"`
	TokenHash            string          `json:"tokenHash"`
	RunFinished          bool            `json:"runFinished"`
	DeadlineAt           time.Time       `json:"deadlineAt"`
}

// CreateSessionParams registers a freshly launched pod, busy with its first node.
type CreateSessionParams struct {
	LaunchSpec           string    `json:"launchSpec"`
	TokenHash            string    `json:"tokenHash"`
	FirstNodeExecutionID uuid.UUID `json:"firstNodeExecutionId"`
	DeadlineAt           time.Time `json:"deadlineAt"`
}

// SessionWork is what a claimed pod is handed: the node's config.json and its environment,
// which never carries the node's secret (the pod mints it).
type SessionWork struct {
	Config map[string]interface{} `json:"config"`
	Env    map[string]string      `json:"env"`
}

type sessionID struct {
	ID uuid.UUID `json:"id"`
}

// transition posts or puts body to a session route that answers 204 when the change applied and
// 409 when a guarded transition lost; the bool is false for 409.
func (c *Client) transition(ctx context.Context, method, path string, body interface{}) (bool, error) {
	_, err := c.doJSON(ctx, method, path, body)
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusConflict {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// CreateSession registers a pod the Worker just launched and returns its session id.
func (c *Client) CreateSession(ctx context.Context, runID uuid.UUID, p CreateSessionParams) (uuid.UUID, error) {
	resp, err := c.doJSON(ctx, http.MethodPost, sessionsPath(runID), p)
	if err != nil {
		return uuid.Nil, fmt.Errorf("create agent session: %w", err)
	}
	var out sessionID
	if err := json.Unmarshal(resp, &out); err != nil {
		return uuid.Nil, fmt.Errorf("unmarshal agent session: %w", err)
	}
	return out.ID, nil
}

// ClaimSession binds a node execution to an idle warm pod of the same launch spec and hands it the
// work. The bool is false when no pod could be claimed.
func (c *Client) ClaimSession(ctx context.Context, runID uuid.UUID, launchSpec string, nodeExecID uuid.UUID, work SessionWork) (uuid.UUID, bool, error) {
	body := struct {
		LaunchSpec      string      `json:"launchSpec"`
		NodeExecutionID uuid.UUID   `json:"nodeExecutionId"`
		Work            SessionWork `json:"work"`
	}{launchSpec, nodeExecID, work}
	resp, err := c.doJSON(ctx, http.MethodPost, sessionsPath(runID)+"/claim", body)
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("claim agent session: %w", err)
	}
	if len(bytes.TrimSpace(resp)) == 0 {
		return uuid.Nil, false, nil
	}
	var out sessionID
	if err := json.Unmarshal(resp, &out); err != nil {
		return uuid.Nil, false, fmt.Errorf("unmarshal agent session: %w", err)
	}
	return out.ID, true, nil
}

// GetSession reads one session.
func (c *Client) GetSession(ctx context.Context, runID, id uuid.UUID) (*SessionState, error) {
	resp, err := c.doJSON(ctx, http.MethodGet, sessionPath(runID, id), nil)
	if err != nil {
		return nil, fmt.Errorf("get agent session: %w", err)
	}
	var out SessionState
	if err := json.Unmarshal(resp, &out); err != nil {
		return nil, fmt.Errorf("unmarshal agent session: %w", err)
	}
	return &out, nil
}

// SessionByExecution finds the session a node execution is bound to; the bool is false when none.
func (c *Client) SessionByExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (uuid.UUID, bool, error) {
	resp, err := c.doJSON(ctx, http.MethodGet, nodeExecPath(runID, nodeExecID)+"/agent-session", nil)
	var apiErr *APIError
	if errors.As(err, &apiErr) && apiErr.StatusCode == http.StatusNotFound {
		return uuid.Nil, false, nil
	}
	if err != nil {
		return uuid.Nil, false, fmt.Errorf("get agent session by execution: %w", err)
	}
	var out sessionID
	if err := json.Unmarshal(resp, &out); err != nil {
		return uuid.Nil, false, fmt.Errorf("unmarshal agent session: %w", err)
	}
	return out.ID, true, nil
}

// EndSessionForExecution ends the session a node execution is bound to; false when it had none.
func (c *Client) EndSessionForExecution(ctx context.Context, runID, nodeExecID uuid.UUID) (bool, error) {
	resp, err := c.doJSON(ctx, http.MethodPost, nodeExecPath(runID, nodeExecID)+"/agent-session/end", nil)
	if err != nil {
		return false, fmt.Errorf("end agent session by execution: %w", err)
	}
	var out struct {
		Ended bool `json:"ended"`
	}
	if err := json.Unmarshal(resp, &out); err != nil {
		return false, fmt.Errorf("unmarshal end response: %w", err)
	}
	return out.Ended, nil
}

type tokenBody struct {
	TokenHash       string    `json:"tokenHash"`
	NodeExecutionID uuid.UUID `json:"nodeExecutionId"`
}

// SessionHello records that the pod is up and listening.
func (c *Client) SessionHello(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error) {
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/hello", tokenBody{TokenHash: tokenHash})
}

// AckSession records the pod's acknowledgement of its work and the hash of the secret it minted.
func (c *Client) AckSession(ctx context.Context, runID, id uuid.UUID, tokenHash string, nodeExecID uuid.UUID, jobSecretHash string) (bool, error) {
	body := struct {
		TokenHash       string    `json:"tokenHash"`
		NodeExecutionID uuid.UUID `json:"nodeExecutionId"`
		JobSecretHash   string    `json:"jobSecretHash"`
	}{tokenHash, nodeExecID, jobSecretHash}
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/ack", body)
}

// ReleaseSession returns the pod to idle.
func (c *Client) ReleaseSession(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error) {
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/release", tokenBody{TokenHash: tokenHash})
}

// EndSession ends the session on the pod's own authority.
func (c *Client) EndSession(ctx context.Context, runID, id uuid.UUID, tokenHash string) (bool, error) {
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/end", tokenBody{TokenHash: tokenHash})
}

// AbandonSession gives up a claim the pod never acknowledged; false (409) means the pod
// acknowledged it or the session moved on, so the caller must re-read before deciding.
func (c *Client) AbandonSession(ctx context.Context, runID, id, nodeExecID uuid.UUID) (bool, error) {
	body := struct {
		NodeExecutionID uuid.UUID `json:"nodeExecutionId"`
	}{nodeExecID}
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/abandon", body)
}

// FinishedSession records that a node bound to the session finished, and whether it succeeded.
func (c *Client) FinishedSession(ctx context.Context, runID, id, nodeExecID uuid.UUID, ok bool) (bool, error) {
	body := struct {
		NodeExecutionID uuid.UUID `json:"nodeExecutionId"`
		OK              bool      `json:"ok"`
	}{nodeExecID, ok}
	return c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/finished", body)
}

// MoveSessionDeadline sets when the registry may consider the pod expired.
func (c *Client) MoveSessionDeadline(ctx context.Context, runID, id uuid.UUID, deadline time.Time) error {
	_, err := c.transition(ctx, http.MethodPut, sessionPath(runID, id)+"/deadline", struct {
		DeadlineAt time.Time `json:"deadlineAt"`
	}{deadline})
	return err
}

// SetSessionPod records the name of the pod serving the session.
func (c *Client) SetSessionPod(ctx context.Context, runID, id uuid.UUID, podName string) error {
	_, err := c.transition(ctx, http.MethodPut, sessionPath(runID, id)+"/pod", struct {
		PodName string `json:"podName"`
	}{podName})
	return err
}

// TouchSession marks the session as recently active.
func (c *Client) TouchSession(ctx context.Context, runID, id uuid.UUID) error {
	_, err := c.transition(ctx, http.MethodPost, sessionPath(runID, id)+"/touch", nil)
	return err
}
