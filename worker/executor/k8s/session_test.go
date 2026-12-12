package k8s

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"

	coreexec "github.com/dangtrivan15/choruskube/worker/executor"
)

func sessionParams(deadline time.Time) coreexec.ExecutionParams {
	p := newTestParams()
	p.Session = &coreexec.SessionLaunch{ID: uuid.New(), Token: "session-token-value", Deadline: deadline}
	return p
}

func TestK8sExecute_SessionNamesEnvAndDeadline(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace, AgentServiceAccount: "choruskube-agent"})
	params := sessionParams(time.Now().Add(20 * time.Minute))
	short := params.Session.ID.String()[:8]

	result, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)
	assert.Equal(t, "agent-s-"+short, result.PodName)
	assert.Equal(t, coreexec.HashSecret(params.JobSecret), result.JobSecretHash)

	ctx := context.Background()
	job, err := fakeClient.BatchV1().Jobs(testNamespace).Get(ctx, "agent-s-"+short, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, params.RunID.String(), job.Labels[labelRunID])
	assert.Equal(t, params.RunID.String(), job.Spec.Template.Labels[labelRunID])

	require.NotNil(t, job.Spec.ActiveDeadlineSeconds)
	assert.InDelta(t, 20*60, *job.Spec.ActiveDeadlineSeconds, 5)

	c := job.Spec.Template.Spec.Containers[0]
	var sessionEnv *corev1.EnvVar
	for i := range c.Env {
		assert.NotEqual(t, sessionTokenEnv, c.Env[i].Name, "the token must not be a literal in the spec")
		assert.NotContains(t, c.Env[i].Value, params.Session.Token)
		if c.Env[i].Name == sessionIDEnv {
			sessionEnv = &c.Env[i]
		}
	}
	require.NotNil(t, sessionEnv)
	assert.Equal(t, params.Session.ID.String(), sessionEnv.Value)
	require.Len(t, c.EnvFrom, 1)
	assert.Equal(t, "job-secret-s-"+short, c.EnvFrom[0].SecretRef.Name)

	secret, err := fakeClient.CoreV1().Secrets(testNamespace).Get(ctx, "job-secret-s-"+short, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Equal(t, []byte(params.Session.Token), secret.Data[sessionTokenEnv])
	assert.Equal(t, []byte(params.JobSecret), secret.Data["JOB_SECRET"], "the first node's secret is still mounted")

	cm, err := fakeClient.CoreV1().ConfigMaps(testNamespace).Get(ctx, "config-s-"+short, metav1.GetOptions{})
	require.NoError(t, err)
	assert.Contains(t, cm.Data["config.json"], "run_id")
}

func TestK8sExecute_NoSessionKeepsExecutionNames(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	params := newTestParams()

	result, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)
	assert.Equal(t, "agent-"+params.NodeExecutionID.String()[:8], result.PodName)
	secret, err := fakeClient.CoreV1().Secrets(testNamespace).Get(context.Background(), "job-secret-"+params.NodeExecutionID.String()[:8], metav1.GetOptions{})
	require.NoError(t, err)
	assert.NotContains(t, secret.Data, sessionTokenEnv)
}

func TestK8sExtendDeadline_PatchesJob(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	params := sessionParams(time.Now().Add(10 * time.Minute))
	_, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)

	name := "agent-s-" + params.Session.ID.String()[:8]
	ctx := context.Background()
	job, err := fakeClient.BatchV1().Jobs(testNamespace).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	started := metav1.NewTime(time.Now().Add(-3 * time.Minute))
	job.Status.StartTime = &started
	_, err = fakeClient.BatchV1().Jobs(testNamespace).UpdateStatus(ctx, job, metav1.UpdateOptions{})
	require.NoError(t, err)

	require.NoError(t, exec.ExtendDeadline(ctx, uuid.Nil, uuid.Nil, params.Session.ID, time.Now().Add(30*time.Minute)))

	job, err = fakeClient.BatchV1().Jobs(testNamespace).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, job.Spec.ActiveDeadlineSeconds)
	assert.InDelta(t, 33*60, *job.Spec.ActiveDeadlineSeconds, 5, "counts from the Job's start, 3 minutes ago")
}

// Before the Job has started (no status.startTime), the deadline counts from its creation.
func TestK8sExtendDeadline_NotYetStartedCountsFromCreation(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	params := sessionParams(time.Now().Add(10 * time.Minute))
	_, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)
	name := "agent-s-" + params.Session.ID.String()[:8]
	ctx := context.Background()
	job, err := fakeClient.BatchV1().Jobs(testNamespace).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.Nil(t, job.Status.StartTime)
	job.CreationTimestamp = metav1.NewTime(time.Now().Add(-2 * time.Minute))
	_, err = fakeClient.BatchV1().Jobs(testNamespace).Update(ctx, job, metav1.UpdateOptions{})
	require.NoError(t, err)

	require.NoError(t, exec.ExtendDeadline(ctx, uuid.Nil, uuid.Nil, params.Session.ID, time.Now().Add(10*time.Minute)))

	job, err = fakeClient.BatchV1().Jobs(testNamespace).Get(ctx, name, metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, job.Spec.ActiveDeadlineSeconds)
	assert.InDelta(t, 12*60, *job.Spec.ActiveDeadlineSeconds, 5)
}

// A deadline already behind the Job's start still patches a positive value; zero or less would be
// refused by the API server.
func TestK8sExtendDeadline_PastDeadlineClampsToOneSecond(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	params := sessionParams(time.Now().Add(10 * time.Minute))
	_, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)

	require.NoError(t, exec.ExtendDeadline(context.Background(), uuid.Nil, uuid.Nil, params.Session.ID, time.Now().Add(-time.Hour)))

	job, err := fakeClient.BatchV1().Jobs(testNamespace).Get(context.Background(), "agent-s-"+params.Session.ID.String()[:8], metav1.GetOptions{})
	require.NoError(t, err)
	require.NotNil(t, job.Spec.ActiveDeadlineSeconds)
	assert.EqualValues(t, 1, *job.Spec.ActiveDeadlineSeconds)
}

func TestK8sExtendDeadline_MissingJobIsAnError(t *testing.T) {
	exec := NewKubernetesExecutor(fake.NewSimpleClientset(), Config{Namespace: testNamespace})
	assert.Error(t, exec.ExtendDeadline(context.Background(), uuid.Nil, uuid.Nil, uuid.New(), time.Now().Add(time.Minute)))
}

func TestK8sCleanupSession_DeletesAll(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	params := sessionParams(time.Now().Add(10 * time.Minute))
	params.Credentials.Registry = &coreexec.RegistryCredentials{Host: "r.example", Username: "u", Password: "p"}
	_, err := exec.Execute(context.Background(), params)
	require.NoError(t, err)

	require.NoError(t, exec.CleanupSession(context.Background(), uuid.Nil, uuid.Nil, params.Session.ID))
	assertNoLeftoverWorkloadObjects(t, fakeClient)

	require.NoError(t, exec.CleanupSession(context.Background(), uuid.Nil, uuid.Nil, params.Session.ID), "idempotent")
}

func TestK8sCleanupSession_LeavesAnotherSessionAlone(t *testing.T) {
	fakeClient := fake.NewSimpleClientset()
	exec := NewKubernetesExecutor(fakeClient, Config{Namespace: testNamespace})
	keep := sessionParams(time.Now().Add(10 * time.Minute))
	_, err := exec.Execute(context.Background(), keep)
	require.NoError(t, err)

	require.NoError(t, exec.CleanupSession(context.Background(), uuid.Nil, uuid.Nil, uuid.New()))

	jobs, err := fakeClient.BatchV1().Jobs(testNamespace).List(context.Background(), metav1.ListOptions{})
	require.NoError(t, err)
	assert.Len(t, jobs.Items, 1)
}
