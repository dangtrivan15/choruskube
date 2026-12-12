// Package k8s implements executor.Executor by launching agent workloads as Kubernetes Jobs.
// It is generic and tenant-agnostic: an instance is bound to one namespace (Config.Namespace) and
// launches with whatever service account and credentials its ExecutionParams carry, resolving no
// organization, namespace, or credential itself (WithNamespace derives a per-org copy).
// See docs/decisions/2026-09-05---01-worker-owns-tenant-agnostic-executor.md.
package k8s

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"math/big"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
	"sigs.k8s.io/yaml"

	coreexec "github.com/dangtrivan15/choruskube/worker/executor"
)

const (
	// labelApp is a stable convention so operators can recognize this package's Job/Pods.
	labelAppKey = "app"
	labelApp    = "choruskube-agent"
	// exec-id/run-id are for operators to read, not lookup keys: teardown addresses resources by
	// deterministic name, needing only namespaced delete rights, never a cluster-scoped label list.
	labelExecID = "choruskube/exec-id"
	labelRunID  = "choruskube/run-id"

	configMapPrefix = "config-"
	jobSecretPrefix = "job-secret-"
	regcredPrefix   = "regcred-"
	jobPrefix       = "agent-"

	// sessionKeyPrefix keeps a session's resource names apart from any execution's.
	sessionKeyPrefix = "s-"
	sessionIDEnv     = "CHORUSKUBE_SESSION_ID"
	sessionTokenEnv  = "CHORUSKUBE_SESSION_TOKEN"

	dindInitContainerName = "dind"
	agentContainerName    = "agent"

	workspaceVolumeName = "workspace"
	workspaceMountPath  = "/workspace"

	// logLimitBytes keeps GetLogs' return under the callback payload's upstream size ceiling.
	logLimitBytes = 64 * 1024

	podTemplateDataKey = "template.yaml"
)

// Config configures a KubernetesExecutor.
type Config struct {
	// Namespace scopes every client call this instance makes -- the Job, ConfigMap, and Secret(s)
	// it creates, and the resources its teardown addresses by name. WithNamespace copies with only
	// this field changed.
	Namespace string

	// AgentServiceAccount is the ServiceAccount agent pods run under when
	// params.Identity.ServiceAccount is empty.
	AgentServiceAccount string

	// AgentPodTemplateName names the wrapper ConfigMap (in TemplateNamespace) holding the
	// operator's agent PodTemplate: its scheduling fields apply to every agent pod
	// (applyTemplateScheduling), its DinD parts only when a launch sets EnableDocker
	// (addDindSupport). Empty launches unsteered pods and fails any launch requesting Docker.
	AgentPodTemplateName string

	// TemplateNamespace is the namespace holding the AgentPodTemplateName wrapper
	// ConfigMap -- the api-server's own namespace, not an org namespace.
	TemplateNamespace string

	// AgentResources is the default agent-container CPU/memory, overridable per-execution via
	// ExecutionParams.AgentResources. All fields empty runs the agent as BestEffort. The dind
	// sidecar keeps the template's resources except a per-execution ExecutionParams.DindMemoryRequest.
	// No memory limit is configured anywhere: each container's is derivedMemoryLimit of its request.
	AgentResources coreexec.AgentResources

	// Retention is how long a finished Job is kept before its TTLSecondsAfterFinished removes it,
	// floored per launch by coreexec.Bounds.Retention against that node's own heartbeat timeout.
	Retention time.Duration
}

// podTemplateStore is the agent PodTemplate cache and its lock, shared by pointer across
// KubernetesExecutor copies so they coordinate one cache.
type podTemplateStore struct {
	mu    sync.Mutex
	cache map[string]*corev1.PodTemplate
}

// KubernetesExecutor implements executor.Executor by launching agent workloads as Kubernetes
// Jobs in its configured namespace (Config.Namespace).
type KubernetesExecutor struct {
	client kubernetes.Interface
	config Config

	// templates is shared by pointer across WithNamespace copies so per-org instances coordinate
	// one agent PodTemplate cache.
	templates *podTemplateStore
}

// NewKubernetesExecutor returns a KubernetesExecutor that issues Kubernetes API calls through
// client.
func NewKubernetesExecutor(client kubernetes.Interface, cfg Config) *KubernetesExecutor {
	return &KubernetesExecutor{
		client:    client,
		config:    cfg,
		templates: &podTemplateStore{cache: map[string]*corev1.PodTemplate{}},
	}
}

var (
	_ coreexec.Executor        = (*KubernetesExecutor)(nil)
	_ coreexec.SessionExecutor = (*KubernetesExecutor)(nil)
)

// WithNamespace returns a copy of k that launches into and tears down within ns. The copy shares
// k's client and pod-template cache (pointer); only config.Namespace differs. A multi-tenant
// deployment uses it to obtain a per-org executor.
func (k *KubernetesExecutor) WithNamespace(ns string) *KubernetesExecutor {
	cp := *k
	cp.config.Namespace = ns
	return &cp
}

// Execute launches params as a new Kubernetes Job in k.config.Namespace: a ConfigMap for
// config.json, a Secret for JOB_SECRET (and each Credentials.SecretEnv pair), an optional
// registry pull Secret, then the Job, owner-ref'ing the ConfigMap/Secret(s) to it for GC.
func (k *KubernetesExecutor) Execute(ctx context.Context, params coreexec.ExecutionParams) (coreexec.ExecutionResult, error) {
	// Refused before anything is created: an unbounded Job would never reach its own
	// ActiveDeadlineSeconds/TTLSecondsAfterFinished, so nothing short of a human ever reclaims it.
	if params.Bounds.ActivityTimeout <= 0 {
		return coreexec.ExecutionResult{}, fmt.Errorf("execute: activity timeout must be positive, got %s", params.Bounds.ActivityTimeout)
	}

	ns := k.config.Namespace
	execIDShort := resourceKey(params)

	configBytes, err := json.MarshalIndent(params.ConfigJSON, "", "  ")
	if err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("marshal config.json: %w", err)
	}

	hash := coreexec.HashSecret(params.JobSecret)

	cmName := configMapPrefix + execIDShort
	secretName := jobSecretPrefix + execIDShort
	regcredName := regcredPrefix + execIDShort
	jobName := jobPrefix + execIDShort

	labels := execLabels(params)

	serviceAccount := params.Identity.ServiceAccount
	if serviceAccount == "" {
		serviceAccount = k.config.AgentServiceAccount
	}

	// The Job is built and sized before anything is created, so a refused request or template
	// leaves no JOB_SECRET Secret behind for a failed unwind to orphan.
	job := k.buildJob(jobName, ns, serviceAccount, secretName, cmName, regcredName, params)

	if err := k.pinAgentContainerResources(job, params.AgentResources, params.MemoryCeilingExempt); err != nil {
		return coreexec.ExecutionResult{}, err
	}

	if err := k.applyTemplateScheduling(ctx, job); err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("apply pod template scheduling: %w", err)
	}

	if params.EnableDocker {
		if err := k.addDindSupport(ctx, job, params.DindImage, params.DindMemoryRequest, params.MemoryCeilingExempt); err != nil {
			return coreexec.ExecutionResult{}, fmt.Errorf("add dind support: %w", err)
		}
	}

	cm := &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: cmName, Namespace: ns, Labels: labels},
		Data:       map[string]string{"config.json": string(configBytes)},
	}
	createdCM, err := k.client.CoreV1().ConfigMaps(ns).Create(ctx, cm, metav1.CreateOptions{})
	if err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("create configmap: %w", err)
	}

	// Create fails on a retry that finds its own prior partial output, and no caller-side handle
	// can remove it later, so each resource created below is unwound here on any later failure.
	success := false
	defer func() {
		if !success {
			_ = k.client.CoreV1().ConfigMaps(ns).Delete(context.WithoutCancel(ctx), cmName, metav1.DeleteOptions{})
		}
	}()

	// The caller names the credential pairs; this package reads no node type and names only JOB_SECRET and its session token.
	secretData := map[string][]byte{"JOB_SECRET": []byte(params.JobSecret)}
	if params.Session != nil {
		// Delivered through envFrom with the rest of the Secret, never as a literal in the spec.
		secretData[sessionTokenEnv] = []byte(params.Session.Token)
	}
	for k, v := range params.Credentials.SecretEnv {
		secretData[k] = []byte(v)
	}
	secret := &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: secretName, Namespace: ns, Labels: labels},
		Data:       secretData,
	}
	createdSecret, err := k.client.CoreV1().Secrets(ns).Create(ctx, secret, metav1.CreateOptions{})
	if err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("create secret: %w", err)
	}
	defer func() {
		if !success {
			_ = k.client.CoreV1().Secrets(ns).Delete(context.WithoutCancel(ctx), secretName, metav1.DeleteOptions{})
		}
	}()

	// Ephemeral per-execution pull secret: kubelet reads it via imagePullSecrets and the same
	// payload mounts as the in-pod Docker client config (DOCKER_CONFIG). Owner-ref'd to the Job
	// so it's GC'd with it -- the org's registry credential row stays the only durable copy.
	reg := params.Credentials.Registry
	var createdRegcred *corev1.Secret
	if reg != nil {
		dockerConfigJSON, err := buildDockerConfigJSON(reg)
		if err != nil {
			return coreexec.ExecutionResult{}, fmt.Errorf("marshal dockerconfigjson: %w", err)
		}
		regcred := &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{Name: regcredName, Namespace: ns, Labels: labels},
			Type:       corev1.SecretTypeDockerConfigJson,
			Data:       map[string][]byte{corev1.DockerConfigJsonKey: dockerConfigJSON},
		}
		createdRegcred, err = k.client.CoreV1().Secrets(ns).Create(ctx, regcred, metav1.CreateOptions{})
		if err != nil {
			return coreexec.ExecutionResult{}, fmt.Errorf("create regcred secret: %w", err)
		}
		defer func() {
			if !success {
				_ = k.client.CoreV1().Secrets(ns).Delete(context.WithoutCancel(ctx), regcredName, metav1.DeleteOptions{})
			}
		}()
	}

	createdJob, err := k.client.BatchV1().Jobs(ns).Create(ctx, job, metav1.CreateOptions{})
	if err != nil {
		if !apierrors.IsAlreadyExists(err) {
			return coreexec.ExecutionResult{}, fmt.Errorf("create job: %w", err)
		}
		// Already exists -- an activity retry after a transient failure that actually
		// landed the Job. Fetch it so owner-refs below still run.
		createdJob, err = k.client.BatchV1().Jobs(ns).Get(ctx, jobName, metav1.GetOptions{})
		if err != nil {
			return coreexec.ExecutionResult{}, fmt.Errorf("get existing job: %w", err)
		}
	}
	// Unwinds the Job itself once an ownership write below fails -- the ConfigMap/Secret(s)
	// defers above already cover themselves. Background propagation so this call doesn't block
	// on Pod deletion.
	defer func() {
		if !success {
			propagation := metav1.DeletePropagationBackground
			_ = k.client.BatchV1().Jobs(ns).Delete(context.WithoutCancel(ctx), jobName,
				metav1.DeleteOptions{PropagationPolicy: &propagation})
		}
	}()

	// Owner references so the ConfigMap and Secret(s) are GC'd with the Job. Mandatory: an
	// ownerless Secret holding a credential or job secret would otherwise outlive the Job that
	// is supposed to bound its lifetime, so a failed Update here fails the launch instead.
	ownerRef := metav1.OwnerReference{
		APIVersion: "batch/v1",
		Kind:       "Job",
		Name:       createdJob.Name,
		UID:        createdJob.UID,
	}
	createdCM.OwnerReferences = append(createdCM.OwnerReferences, ownerRef)
	if _, err := k.client.CoreV1().ConfigMaps(ns).Update(ctx, createdCM, metav1.UpdateOptions{}); err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("set owner reference on configmap %s: %w", cmName, err)
	}

	createdSecret.OwnerReferences = append(createdSecret.OwnerReferences, ownerRef)
	if _, err := k.client.CoreV1().Secrets(ns).Update(ctx, createdSecret, metav1.UpdateOptions{}); err != nil {
		return coreexec.ExecutionResult{}, fmt.Errorf("set owner reference on secret %s: %w", secretName, err)
	}

	if createdRegcred != nil {
		createdRegcred.OwnerReferences = append(createdRegcred.OwnerReferences, ownerRef)
		if _, err := k.client.CoreV1().Secrets(ns).Update(ctx, createdRegcred, metav1.UpdateOptions{}); err != nil {
			return coreexec.ExecutionResult{}, fmt.Errorf("set owner reference on secret %s: %w", regcredName, err)
		}
	}

	success = true
	return coreexec.ExecutionResult{PodName: jobName, JobSecretHash: hash}, nil
}

// buildJob assembles the inline Job spec: the "agent" container, base volumes, and -- when a
// registry credential is present -- the regcred volume/mounts and DOCKER_CONFIG env. Resource
// pinning, template scheduling and DinD are spliced on afterward by pinAgentContainerResources,
// applyTemplateScheduling and addDindSupport.
func (k *KubernetesExecutor) buildJob(
	jobName, ns, serviceAccount, secretName, cmName, regcredName string,
	params coreexec.ExecutionParams,
) *batchv1.Job {
	envFrom := []corev1.EnvFromSource{
		{SecretRef: &corev1.SecretEnvSource{LocalObjectReference: corev1.LocalObjectReference{Name: secretName}}},
	}

	// readOnlyRootFilesystem is intentionally false: the agent's tools (git, gh, the agent CLI, gradle)
	// write under $HOME on the image-baked rootfs, which RORFS would mount EROFS. sysbox-runc, each
	// node's drop to the agent user, dropped capabilities, and restartPolicy=Never compensate.
	agentCaps := []corev1.Capability{}
	for _, c := range coreexec.AgentCapabilities() {
		agentCaps = append(agentCaps, corev1.Capability(c))
	}
	agentContainer := corev1.Container{
		Name:            agentContainerName,
		Image:           params.Image,
		Command:         params.Command,
		ImagePullPolicy: corev1.PullAlways,
		// Root only for the session loop, which runs every node as the image's agent user; no
		// privilege escalation, so a node can never regain what the loop holds.
		SecurityContext: &corev1.SecurityContext{
			RunAsUser:                int64Ptr(0),
			RunAsNonRoot:             boolPtr(false),
			AllowPrivilegeEscalation: boolPtr(false),
			ReadOnlyRootFilesystem:   boolPtr(false),
			Capabilities:             &corev1.Capabilities{Drop: []corev1.Capability{"ALL"}, Add: agentCaps},
		},
		EnvFrom: envFrom,
		VolumeMounts: []corev1.VolumeMount{
			{Name: workspaceVolumeName, MountPath: workspaceMountPath},
			{Name: "config", MountPath: "/workspace/config.json", SubPath: "config.json"},
			{Name: "tmp", MountPath: "/tmp"},
		},
	}

	// The caller supplies every extra env var; this package injects only the session ids and the
	// Secret's JOB_SECRET/token and DOCKER_CONFIG (below).
	for envName, envValue := range params.Environment {
		agentContainer.Env = append(agentContainer.Env, corev1.EnvVar{Name: envName, Value: envValue})
	}
	if params.Session != nil {
		agentContainer.Env = append(agentContainer.Env, corev1.EnvVar{Name: sessionIDEnv, Value: params.Session.ID.String()})
	}

	volumes := []corev1.Volume{
		{Name: workspaceVolumeName, VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
		{
			Name: "config",
			VolumeSource: corev1.VolumeSource{
				ConfigMap: &corev1.ConfigMapVolumeSource{LocalObjectReference: corev1.LocalObjectReference{Name: cmName}},
			},
		},
		{Name: "tmp", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
	}

	var imagePullSecrets []corev1.LocalObjectReference
	if params.Credentials.Registry != nil {
		// $DOCKER_CONFIG must be a writable directory: `docker buildx` creates its builder-state
		// subdir there at bootstrap and a read-only secret mount breaks it ("read-only file
		// system"). So a writable emptyDir holds /etc/regcred and only config.json is overlaid RO.
		volumes = append(volumes,
			corev1.Volume{Name: "docker-config", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}},
			corev1.Volume{
				Name: "regcred",
				VolumeSource: corev1.VolumeSource{
					Secret: &corev1.SecretVolumeSource{
						SecretName: regcredName,
						Items:      []corev1.KeyToPath{{Key: corev1.DockerConfigJsonKey, Path: "config.json"}},
					},
				},
			},
		)
		agentContainer.VolumeMounts = append(agentContainer.VolumeMounts,
			corev1.VolumeMount{Name: "docker-config", MountPath: "/etc/regcred"},
			corev1.VolumeMount{Name: "regcred", MountPath: "/etc/regcred/config.json", SubPath: "config.json", ReadOnly: true},
		)
		agentContainer.Env = append(agentContainer.Env, corev1.EnvVar{Name: "DOCKER_CONFIG", Value: "/etc/regcred"})
		imagePullSecrets = []corev1.LocalObjectReference{{Name: regcredName}}
	}

	return &batchv1.Job{
		ObjectMeta: metav1.ObjectMeta{
			Name:      jobName,
			Namespace: ns,
			Labels: map[string]string{
				labelAppKey: labelApp,
				labelRunID:  params.RunID.String(),
				labelExecID: params.NodeExecutionID.String(),
			},
		},
		Spec: batchv1.JobSpec{
			BackoffLimit:          int32Ptr(0),
			ActiveDeadlineSeconds: int64Ptr(ceilSeconds(launchDeadline(params))),
			// Clamped: an unclamped retention past int32 seconds wraps, possibly below its floor.
			TTLSecondsAfterFinished: int32Ptr(int32(min(ceilSeconds(params.Bounds.Retention(k.config.Retention)), math.MaxInt32))),
			Template: corev1.PodTemplateSpec{
				ObjectMeta: metav1.ObjectMeta{
					Labels: map[string]string{labelAppKey: labelApp, labelRunID: params.RunID.String()},
				},
				Spec: corev1.PodSpec{
					ServiceAccountName:           serviceAccount,
					ImagePullSecrets:             imagePullSecrets,
					AutomountServiceAccountToken: boolPtr(false),
					RestartPolicy:                corev1.RestartPolicyNever,
					Containers:                   []corev1.Container{agentContainer},
					Volumes:                      volumes,
				},
			},
		},
	}
}

// resourceKey is the suffix of every resource name a launch creates: the session's id for a warm
// pod, else the execution's.
func resourceKey(params coreexec.ExecutionParams) string {
	if params.Session != nil {
		return sessionKeyPrefix + params.Session.ID.String()[:8]
	}
	return params.NodeExecutionID.String()[:8]
}

// Cleanup removes all Kubernetes resources for executionID in k.config.Namespace: the Job
// (foreground propagation, so Pods go before the Job object), its ConfigMap, and Secret(s). Each
// is addressed by deterministic name, not a cluster-wide label search, so this needs only
// namespaced delete rights, never a cluster-scoped grant. Idempotent: a missing resource is fine.
func (k *KubernetesExecutor) Cleanup(ctx context.Context, executionID uuid.UUID) error {
	return k.deleteByKey(ctx, executionID.String()[:8])
}

// CleanupSession removes the Job, ConfigMap and Secrets of a warm-pod session, addressed by name
// like Cleanup. Idempotent.
func (k *KubernetesExecutor) CleanupSession(ctx context.Context, _, _, sessionID uuid.UUID) error {
	return k.deleteByKey(ctx, sessionKeyPrefix+sessionID.String()[:8])
}

func (k *KubernetesExecutor) deleteByKey(ctx context.Context, key string) error {
	namespace := k.config.Namespace
	execIDShort := key

	propagation := metav1.DeletePropagationForeground
	if err := k.client.BatchV1().Jobs(namespace).Delete(ctx, jobPrefix+execIDShort, metav1.DeleteOptions{PropagationPolicy: &propagation}); err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete job: %w", err)
	}
	if err := k.client.CoreV1().ConfigMaps(namespace).Delete(ctx, configMapPrefix+execIDShort, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete configmap: %w", err)
	}
	if err := k.client.CoreV1().Secrets(namespace).Delete(ctx, jobSecretPrefix+execIDShort, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete secret: %w", err)
	}
	if err := k.client.CoreV1().Secrets(namespace).Delete(ctx, regcredPrefix+execIDShort, metav1.DeleteOptions{}); err != nil && !apierrors.IsNotFound(err) {
		return fmt.Errorf("delete regcred secret: %w", err)
	}
	return nil
}

// ExtendDeadline moves a session Job's activeDeadlineSeconds so the Job ends at deadline: the
// field counts from the Job's start, so it is set to deadline minus that start.
func (k *KubernetesExecutor) ExtendDeadline(ctx context.Context, _, _, sessionID uuid.UUID, deadline time.Time) error {
	namespace := k.config.Namespace
	jobName := jobPrefix + sessionKeyPrefix + sessionID.String()[:8]
	job, err := k.client.BatchV1().Jobs(namespace).Get(ctx, jobName, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("get session job: %w", err)
	}
	start := job.CreationTimestamp.Time
	if job.Status.StartTime != nil {
		start = job.Status.StartTime.Time
	}
	secs := ceilSeconds(deadline.Sub(start))
	if secs < 1 {
		secs = 1
	}
	patch := []byte(fmt.Sprintf(`{"spec":{"activeDeadlineSeconds":%d}}`, secs))
	if _, err := k.client.BatchV1().Jobs(namespace).Patch(ctx, jobName, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		return fmt.Errorf("extend session job deadline: %w", err)
	}
	return nil
}

// SessionLogs is GetLogs for a warm-pod session's Job.
func (k *KubernetesExecutor) SessionLogs(ctx context.Context, _, _, sessionID uuid.UUID, tailLines int) (string, error) {
	return k.logsByJob(ctx, jobPrefix+sessionKeyPrefix+sessionID.String()[:8], tailLines)
}

// Terminate patches executionID's Job with activeDeadlineSeconds=1 so the Job controller stops it
// almost immediately, rather than deleting it -- Cleanup removes the Job and children separately.
// Idempotent: an already-gone Job is not an error.
func (k *KubernetesExecutor) Terminate(ctx context.Context, executionID uuid.UUID) error {
	namespace := k.config.Namespace
	jobName := jobPrefix + executionID.String()[:8]
	patch := []byte(`{"spec":{"activeDeadlineSeconds":1}}`)
	if _, err := k.client.BatchV1().Jobs(namespace).Patch(ctx, jobName, types.MergePatchType, patch, metav1.PatchOptions{}); err != nil {
		if apierrors.IsNotFound(err) {
			return nil
		}
		return fmt.Errorf("terminate job: %w", err)
	}
	return nil
}

// GetLogs returns up to the last tailLines of executionID's agent container, capped at 64KB and
// preceded by podStatusSummary. The Pod is found by the built-in job-name label -- a namespaced
// LIST, never cluster-wide. Errors (pod not scheduled or already reaped) come back as text: log
// retrieval is best-effort.
func (k *KubernetesExecutor) GetLogs(ctx context.Context, executionID uuid.UUID, tailLines int) (string, error) {
	return k.logsByJob(ctx, jobPrefix+executionID.String()[:8], tailLines)
}

func (k *KubernetesExecutor) logsByJob(ctx context.Context, jobName string, tailLines int) (string, error) {
	namespace := k.config.Namespace
	if _, err := k.client.BatchV1().Jobs(namespace).Get(ctx, jobName, metav1.GetOptions{}); err != nil {
		if apierrors.IsNotFound(err) {
			return coreexec.NoPodFound, nil
		}
		return "", fmt.Errorf("get job: %w", err)
	}

	pods, err := k.client.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{LabelSelector: "job-name=" + jobName})
	if err != nil {
		return "", fmt.Errorf("list pods: %w", err)
	}
	if len(pods.Items) == 0 {
		return coreexec.NoPodFound, nil
	}
	pod := &pods.Items[0]
	summary := podStatusSummary(pod)

	tail := int64(tailLines)
	stream, err := k.client.CoreV1().Pods(namespace).GetLogs(pod.Name, &corev1.PodLogOptions{
		Container: agentContainerName,
		TailLines: &tail,
	}).Stream(ctx)
	if err != nil {
		return summary + fmt.Sprintf("(failed to read logs: %s)", err), nil
	}
	defer stream.Close()

	data, err := io.ReadAll(stream)
	if err != nil {
		return summary + fmt.Sprintf("(failed to read logs: %s)", err), nil
	}
	if len(data) == 0 {
		return summary + "(no logs available)", nil
	}
	// Cap before prepending: trimming the combined text from the front would drop the summary.
	if len(data) > logLimitBytes {
		data = data[len(data)-logLimitBytes:]
	}
	return summary + string(data), nil
}

// podStatusSummary states why pod or its agent container stopped, one newline-terminated line per
// fact, and is "" when neither carries a reason -- so a healthy pod's logs are returned unchanged.
// An evicted or killed agent's logs are often unreadable, leaving this the only record of the cause.
func podStatusSummary(pod *corev1.Pod) string {
	var b strings.Builder
	if pod.Status.Reason != "" || pod.Status.Message != "" {
		b.WriteString("pod")
		if pod.Status.Reason != "" {
			b.WriteString(" " + pod.Status.Reason)
		}
		if pod.Status.Message != "" {
			b.WriteString(": " + pod.Status.Message)
		}
		b.WriteString("\n")
	}
	for _, cs := range pod.Status.ContainerStatuses {
		if cs.Name != agentContainerName {
			continue
		}
		term := cs.State.Terminated
		if term == nil {
			term = cs.LastTerminationState.Terminated
		}
		if term == nil {
			continue
		}
		reason := term.Reason
		if reason == "" {
			reason = "terminated"
		}
		fmt.Fprintf(&b, "container %s %s (exit code %d)", agentContainerName, reason, term.ExitCode)
		if term.Message != "" {
			b.WriteString(": " + term.Message)
		}
		b.WriteString("\n")
	}
	return b.String()
}

// ResolveJobSecretHash reads JOB_SECRET back from executionID's Secret and returns its SHA-256
// hash, recovering the hash cache after a Worker restart. runID is ignored: the namespace is
// fixed (a multi-tenant overlay uses runID to pick the namespace before delegating here).
func (k *KubernetesExecutor) ResolveJobSecretHash(ctx context.Context, _, executionID uuid.UUID) (string, error) {
	namespace := k.config.Namespace
	secretName := jobSecretPrefix + executionID.String()[:8]
	secret, err := k.client.CoreV1().Secrets(namespace).Get(ctx, secretName, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return "", fmt.Errorf("%w: execution %s", coreexec.ErrNoJobSecret, executionID)
		}
		return "", fmt.Errorf("get secret: %w", err)
	}
	raw, ok := secret.Data["JOB_SECRET"]
	if !ok {
		return "", fmt.Errorf("secret %s/%s missing JOB_SECRET", namespace, secretName)
	}
	return coreexec.HashSecret(string(raw)), nil
}

// HealthCheck verifies the Kubernetes API server is reachable via version discovery -- a call
// that needs no RBAC and no namespace, so the probe never depends on a cluster-scoped grant.
func (k *KubernetesExecutor) HealthCheck(ctx context.Context) error {
	_, err := k.client.Discovery().ServerVersion()
	return err
}

// launchDeadline is how long the workload may run from its start: the node's own deadline, or a
// session's first deadline, which also covers the idle wait after the node.
func launchDeadline(params coreexec.ExecutionParams) time.Duration {
	if params.Session != nil && !params.Session.Deadline.IsZero() {
		return time.Until(params.Session.Deadline)
	}
	return params.Bounds.Deadline()
}

func execLabels(params coreexec.ExecutionParams) map[string]string {
	return map[string]string{
		labelAppKey: labelApp,
		labelExecID: params.NodeExecutionID.String(),
	}
}

// --- Resource sizing ---

// pinAgentContainerResources pins explicit CPU/memory on the "agent" container. Values come from
// the per-execution override when set, else the deployment default (Config.AgentResources); this
// package chooses no sizing and knows no node type. The namespace ships no LimitRange to supply
// defaults, so the CPU request and limit and the memory request must all resolve, or none
// (BestEffort). The memory limit is always derived from the memory request.
func (k *KubernetesExecutor) pinAgentContainerResources(job *batchv1.Job, override *coreexec.AgentResources, ceilingExempt bool) error {
	def := k.config.AgentResources
	cpuRequest := resolveResource(override, func(r coreexec.AgentResources) string { return r.CPURequest }, def.CPURequest)
	memoryRequest := resolveResource(override, func(r coreexec.AgentResources) string { return r.MemoryRequest }, def.MemoryRequest)
	cpuLimit := resolveResource(override, func(r coreexec.AgentResources) string { return r.CPULimit }, def.CPULimit)
	// Nothing configured: run BestEffort rather than failing.
	if cpuRequest == "" && memoryRequest == "" && cpuLimit == "" {
		return nil
	}
	// Partial config is a mistake, not an intent — fail loudly rather than ship a half-sized pod.
	for name, val := range map[string]string{"cpu request": cpuRequest, "memory request": memoryRequest, "cpu limit": cpuLimit} {
		if val == "" {
			return fmt.Errorf("agent %s not configured (set the deployment default or a per-execution override)", name)
		}
	}

	// Values can come from a per-project setting, so a bad one fails this launch, never the process.
	parsed := map[string]resource.Quantity{}
	for name, val := range map[string]string{"cpu request": cpuRequest, "memory request": memoryRequest, "cpu limit": cpuLimit} {
		q, err := resource.ParseQuantity(val)
		if err != nil {
			return fmt.Errorf("agent %s %q: %w", name, val, err)
		}
		parsed[name] = q
	}
	if err := requestWithinLimit("agent cpu", parsed["cpu request"], parsed["cpu limit"]); err != nil {
		return err
	}
	if !ceilingExempt && override != nil && override.MemoryRequest != "" {
		var ceiling *resource.Quantity
		if def.MemoryRequest != "" {
			q, err := resource.ParseQuantity(def.MemoryRequest)
			if err != nil {
				return fmt.Errorf("agent memory request default %q: %w", def.MemoryRequest, err)
			}
			ceiling = &q
		}
		if err := requestWithinCeiling("agent memory", parsed["memory request"], ceiling); err != nil {
			return err
		}
	}

	containers := job.Spec.Template.Spec.Containers
	for i := range containers {
		if containers[i].Name != agentContainerName {
			continue
		}
		containers[i].Resources = corev1.ResourceRequirements{
			Requests: corev1.ResourceList{
				corev1.ResourceCPU:    parsed["cpu request"],
				corev1.ResourceMemory: parsed["memory request"],
			},
			Limits: corev1.ResourceList{
				corev1.ResourceCPU:    parsed["cpu limit"],
				corev1.ResourceMemory: derivedMemoryLimit(parsed["memory request"]),
			},
		}
		return nil
	}
	return fmt.Errorf("agent container not found in job %s", job.Name)
}

// requestWithinLimit fails a request above its limit before any object is created; the API server
// would reject the Job anyway, but with a validation error that hides which setting caused it.
func requestWithinLimit(what string, request, limit resource.Quantity) error {
	if request.Cmp(limit) > 0 {
		return fmt.Errorf("%s request %s exceeds its limit %s", what, request.String(), limit.String())
	}
	return nil
}

// requestWithinCeiling refuses a capped execution's memory request above the deployment's default
// request, the most one project may reserve on a shared data plane. With no default (nil) there is
// nothing to allow it against, so any request is refused rather than left unbounded.
func requestWithinCeiling(what string, request resource.Quantity, ceiling *resource.Quantity) error {
	if ceiling == nil {
		return fmt.Errorf("%s request %s: the deployment sets no default request, so a capped project may not set one", what, request.String())
	}
	if request.Cmp(*ceiling) > 0 {
		return fmt.Errorf("%s request %s exceeds the deployment default %s, the most a capped project may reserve", what, request.String(), ceiling.String())
	}
	return nil
}

// memoryLimitHeadroomPercent sizes every memory limit from its request. Requests are sized from
// owned memory (RSS), but the limit must also hold the hot file cache: at the limit the kernel drops
// that cache first, so a limit just above the request thrashes I/O long before any OOM kill.
const memoryLimitHeadroomPercent = 140

// derivedMemoryLimit is memoryLimitHeadroomPercent of request, rounded up to a whole Mi.
func derivedMemoryLimit(request resource.Quantity) resource.Quantity {
	// big.Int, not int64: a mistyped huge request must not overflow into a tiny limit.
	scaled := new(big.Int).Mul(big.NewInt(request.Value()), big.NewInt(memoryLimitHeadroomPercent))
	perMi := big.NewInt(100 << 20)
	limitMi := scaled.Add(scaled, new(big.Int).Sub(perMi, big.NewInt(1))).Div(scaled, perMi)
	return resource.MustParse(limitMi.String() + "Mi")
}

// resolveResource returns the override's field when set and non-empty, else the deployment default.
func resolveResource(override *coreexec.AgentResources, field func(coreexec.AgentResources) string, def string) string {
	if override != nil {
		if v := field(*override); v != "" {
			return v
		}
	}
	return def
}

// --- Template scheduling ---

// applyTemplateScheduling copies the operator-supplied PodTemplate's scheduling fields --
// nodeSelector, affinity, tolerations, topologySpreadConstraints, priorityClassName -- onto every
// agent pod, DinD or not. As with runtimeClassName/hostUsers in addDindSupport, a field the
// template sets (non-empty) replaces the inline value whole, never merged; a field it leaves unset
// keeps the inline value. No-op when Config.AgentPodTemplateName is empty; a configured template
// that cannot be loaded fails the launch rather than letting it run unsteered.
func (k *KubernetesExecutor) applyTemplateScheduling(ctx context.Context, job *batchv1.Job) error {
	if k.config.AgentPodTemplateName == "" {
		return nil
	}
	tmpl, err := k.loadPodTemplate(ctx)
	if err != nil {
		return err
	}
	// The cached template outlives this Job: sharing its maps/slices/pointers would let an in-place
	// edit of one launch's pod rewrite the template for every later launch.
	src := tmpl.Template.Spec.DeepCopy()
	podSpec := &job.Spec.Template.Spec

	if len(src.NodeSelector) > 0 {
		podSpec.NodeSelector = src.NodeSelector
	}
	if src.Affinity != nil {
		podSpec.Affinity = src.Affinity
	}
	if len(src.Tolerations) > 0 {
		podSpec.Tolerations = src.Tolerations
	}
	if len(src.TopologySpreadConstraints) > 0 {
		podSpec.TopologySpreadConstraints = src.TopologySpreadConstraints
	}
	if src.PriorityClassName != "" {
		podSpec.PriorityClassName = src.PriorityClassName
	}
	return nil
}

// --- DinD support ---

// addDindSupport splices the operator-supplied PodTemplate (loadPodTemplate) onto the inline Job:
// pod-level runtimeClassName/hostUsers, the "dind" init container (deep-copied so the cached
// template is never mutated), and the template agent's env/volumeMounts/volumes. dindImageOverride
// replaces the template's dind image and dindMemoryRequest its memory request, each when non-empty.
// The template's memory request caps that request unless ceilingExempt; whichever request applies
// sets the memory limit via derivedMemoryLimit.
func (k *KubernetesExecutor) addDindSupport(ctx context.Context, job *batchv1.Job, dindImageOverride, dindMemoryRequest string, ceilingExempt bool) error {
	tmpl, err := k.loadPodTemplate(ctx)
	if err != nil {
		return err
	}
	templateSpec := tmpl.Template.Spec
	podSpec := &job.Spec.Template.Spec

	if templateSpec.RuntimeClassName != nil {
		podSpec.RuntimeClassName = templateSpec.RuntimeClassName
	}
	if templateSpec.HostUsers != nil {
		podSpec.HostUsers = templateSpec.HostUsers
	}

	var templateDind *corev1.Container
	for i := range templateSpec.InitContainers {
		if templateSpec.InitContainers[i].Name == dindInitContainerName {
			templateDind = &templateSpec.InitContainers[i]
			break
		}
	}
	if templateDind == nil {
		return fmt.Errorf("PodTemplate %q missing required init container %q", k.config.AgentPodTemplateName, dindInitContainerName)
	}
	dind := templateDind.DeepCopy()
	if dindImageOverride != "" {
		dind.Image = dindImageOverride
	}
	if dindMemoryRequest != "" {
		q, err := resource.ParseQuantity(dindMemoryRequest)
		if err != nil {
			return fmt.Errorf("dind memory request %q: %w", dindMemoryRequest, err)
		}
		if !ceilingExempt {
			var ceiling *resource.Quantity
			if templateRequest, ok := dind.Resources.Requests[corev1.ResourceMemory]; ok {
				ceiling = &templateRequest
			}
			if err := requestWithinCeiling("dind memory", q, ceiling); err != nil {
				return err
			}
		}
		if dind.Resources.Requests == nil {
			dind.Resources.Requests = corev1.ResourceList{}
		}
		dind.Resources.Requests[corev1.ResourceMemory] = q
	}
	// A template with no memory request leaves the sidecar unlimited, as the operator wrote it.
	if request, ok := dind.Resources.Requests[corev1.ResourceMemory]; ok {
		if dind.Resources.Limits == nil {
			dind.Resources.Limits = corev1.ResourceList{}
		}
		dind.Resources.Limits[corev1.ResourceMemory] = derivedMemoryLimit(request)
	}
	// dockerd resolves bind-mount sources on its own filesystem: without the agent's workspace at the
	// same path, every bind mount from the checkout silently comes up as an empty directory. A
	// template that already mounts the path keeps its mount — Kubernetes rejects a duplicate path.
	if !hasMountAt(dind.VolumeMounts, workspaceMountPath) {
		dind.VolumeMounts = append(dind.VolumeMounts, corev1.VolumeMount{Name: workspaceVolumeName, MountPath: workspaceMountPath})
	}
	podSpec.InitContainers = append(podSpec.InitContainers, *dind)

	var templateAgent *corev1.Container
	for i := range templateSpec.Containers {
		if templateSpec.Containers[i].Name == agentContainerName {
			templateAgent = &templateSpec.Containers[i]
			break
		}
	}
	if templateAgent == nil {
		return fmt.Errorf("PodTemplate %q missing required container %q", k.config.AgentPodTemplateName, agentContainerName)
	}

	if len(podSpec.Containers) == 0 || podSpec.Containers[0].Name != agentContainerName {
		return fmt.Errorf("expected first container to be %q", agentContainerName)
	}
	inlineAgent := &podSpec.Containers[0]
	inlineAgent.Env = append(inlineAgent.Env, templateAgent.Env...)
	inlineAgent.VolumeMounts = append(inlineAgent.VolumeMounts, templateAgent.VolumeMounts...)

	podSpec.Volumes = append(podSpec.Volumes, templateSpec.Volumes...)
	return nil
}

func hasMountAt(mounts []corev1.VolumeMount, path string) bool {
	for _, m := range mounts {
		if m.MountPath == path {
			return true
		}
	}
	return false
}

// ValidatePodTemplate loads and parses the agent PodTemplate once (also warming the cache),
// erroring if its wrapper ConfigMap is missing or malformed. Call it at startup so a missing-
// template misconfiguration fails fast rather than at the first launch.
func (k *KubernetesExecutor) ValidatePodTemplate(ctx context.Context) error {
	_, err := k.loadPodTemplate(ctx)
	return err
}

// loadPodTemplate fetches the agent PodTemplate from its wrapper ConfigMap
// (Config.AgentPodTemplateName in Config.TemplateNamespace, "template.yaml" key), caching it for
// the life of the process: an edit to the template takes effect only after a Worker restart.
func (k *KubernetesExecutor) loadPodTemplate(ctx context.Context) (*corev1.PodTemplate, error) {
	name := k.config.AgentPodTemplateName

	k.templates.mu.Lock()
	if cached, ok := k.templates.cache[name]; ok {
		k.templates.mu.Unlock()
		return cached, nil
	}
	k.templates.mu.Unlock()

	wrapper, err := k.client.CoreV1().ConfigMaps(k.config.TemplateNamespace).Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		if apierrors.IsNotFound(err) {
			return nil, fmt.Errorf("required PodTemplate wrapper ConfigMap %q not found in namespace %q", name, k.config.TemplateNamespace)
		}
		return nil, fmt.Errorf("get pod template wrapper configmap: %w", err)
	}
	raw, ok := wrapper.Data[podTemplateDataKey]
	if !ok || strings.TrimSpace(raw) == "" {
		return nil, fmt.Errorf("wrapper ConfigMap %q missing required %q data key", name, podTemplateDataKey)
	}
	var tmpl corev1.PodTemplate
	if err := yaml.Unmarshal([]byte(raw), &tmpl); err != nil {
		return nil, fmt.Errorf("unmarshal PodTemplate from wrapper ConfigMap %q: %w", name, err)
	}
	// A declared dind memory limit would be silently replaced by the derived one, so the operator
	// would believe a limit that no pod runs with.
	for _, c := range tmpl.Template.Spec.InitContainers {
		if _, ok := c.Resources.Limits[corev1.ResourceMemory]; ok && c.Name == dindInitContainerName {
			return nil, fmt.Errorf("PodTemplate %q: remove the %q container's memory limit; it is derived from its memory request", name, dindInitContainerName)
		}
	}

	k.templates.mu.Lock()
	k.templates.cache[name] = &tmpl
	k.templates.mu.Unlock()
	return &tmpl, nil
}

// --- Misc helpers ---

// buildDockerConfigJSON renders reg as a Docker CLI config.json ("auths" keyed by registry host)
// -- the kubernetes.io/dockerconfigjson shape, so it serves both as the image-pull Secret payload
// and, via DOCKER_CONFIG, the in-pod docker client's credentials.
func buildDockerConfigJSON(reg *coreexec.RegistryCredentials) ([]byte, error) {
	doc := map[string]any{
		"auths": map[string]any{
			reg.Host: map[string]string{
				"username": reg.Username,
				"password": reg.Password,
				"auth":     base64.StdEncoding.EncodeToString([]byte(reg.Username + ":" + reg.Password)),
			},
		},
	}
	return json.Marshal(doc)
}

func boolPtr(b bool) *bool    { return &b }
func int32Ptr(i int32) *int32 { return &i }
func int64Ptr(i int64) *int64 { return &i }

// ceilSeconds rounds d up to whole seconds: Kubernetes' ActiveDeadlineSeconds/
// TTLSecondsAfterFinished are integer seconds, and rounding down would let either fire before
// the bound it is meant to enforce has actually elapsed.
func ceilSeconds(d time.Duration) int64 {
	if d <= 0 {
		return 0
	}
	return int64((d + time.Second - 1) / time.Second)
}
