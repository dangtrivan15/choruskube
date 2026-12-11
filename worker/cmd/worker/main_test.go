package main

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// envMap builds a getenv func from a plain map, for tests that don't want to mutate the real
// process environment via t.Setenv.
func envMap(vars map[string]string) func(string) string {
	return func(key string) string { return vars[key] }
}

func TestBuildExecutor_DefaultsToDocker(t *testing.T) {
	env := map[string]string{} // EXECUTOR_TYPE unset
	typ, err := executorTypeOf(env["EXECUTOR_TYPE"])
	require.NoError(t, err)
	assert.Equal(t, "docker", typ)
}

func TestBuildExecutor_RejectsUnknownType(t *testing.T) {
	_, err := executorTypeOf("swarm")
	require.Error(t, err) // must fail loudly, not silently fall back
}

func TestBuildExecutor_K8sSelected(t *testing.T) {
	typ, err := executorTypeOf("k8s")
	require.NoError(t, err)
	assert.Equal(t, "k8s", typ)
}

func TestRefuseRetiredCredentialSource_RefusesAnyValue(t *testing.T) {
	for _, raw := range []string{"local", "control-plane", "x"} {
		err := refuseRetiredCredentialSource(envMap(map[string]string{"CREDENTIAL_SOURCE": raw}))
		require.Error(t, err, "%q", raw)
		assert.Contains(t, err.Error(), "CREDENTIAL_SOURCE")
	}
}

func TestRefuseRetiredCredentialSource_AllowsUnset(t *testing.T) {
	err := refuseRetiredCredentialSource(envMap(map[string]string{}))
	require.NoError(t, err)
}

func TestK8sConfigFromEnv_RetentionFromEnv(t *testing.T) {
	cfg, err := k8sConfigFromEnv(envMap(map[string]string{"WORKLOAD_RETENTION": "5m"}))
	require.NoError(t, err)
	assert.Equal(t, 5*time.Minute, cfg.Retention)
}

func TestK8sConfigFromEnv_RetentionDefaultsToOneHour(t *testing.T) {
	cfg, err := k8sConfigFromEnv(envMap(nil))
	require.NoError(t, err)
	assert.Equal(t, time.Hour, cfg.Retention)
}

func TestK8sConfigFromEnv_InvalidRetentionIsAnError(t *testing.T) {
	_, err := k8sConfigFromEnv(envMap(map[string]string{"WORKLOAD_RETENTION": "soon"}))
	assert.Error(t, err)
}

func TestK8sConfigFromEnv_RejectsMemoryLimit(t *testing.T) {
	_, err := k8sConfigFromEnv(envMap(map[string]string{"K8S_AGENT_MEMORY_LIMIT": "4Gi"}))
	require.Error(t, err, "K8S_AGENT_MEMORY_LIMIT is no longer read and must fail startup, not be silently ignored")
}

func TestDockerConfigFromEnv_RetentionFromEnv(t *testing.T) {
	cfg, err := dockerConfigFromEnv(envMap(map[string]string{"WORKLOAD_RETENTION": "5m"}))
	require.NoError(t, err)
	assert.Equal(t, 5*time.Minute, cfg.Retention)
}

func TestDockerConfigFromEnv_RetentionDefaultsToOneHour(t *testing.T) {
	cfg, err := dockerConfigFromEnv(envMap(nil))
	require.NoError(t, err)
	assert.Equal(t, time.Hour, cfg.Retention)
}

func TestDockerConfigFromEnv_InvalidRetentionIsAnError(t *testing.T) {
	_, err := dockerConfigFromEnv(envMap(map[string]string{"WORKLOAD_RETENTION": "soon"}))
	assert.Error(t, err)
}

func TestDockerConfigFromEnv_StagingDirDefaultsToStablePath(t *testing.T) {
	cfg, err := dockerConfigFromEnv(envMap(nil))
	require.NoError(t, err)
	assert.Equal(t, "/tmp/choruskube-agent-staging", cfg.StagingDir)
}

func TestMain_badModelProxyDrainTimeoutIsFatal(t *testing.T) {
	_, err := baseConfigFromEnv(envMap(map[string]string{"MODEL_PROXY_DRAIN_TIMEOUT": "ten minutes"}))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "MODEL_PROXY_DRAIN_TIMEOUT")
}

func TestMain_modelProxyDrainTimeoutParsedAndUnsetIsZero(t *testing.T) {
	cfg, err := baseConfigFromEnv(envMap(map[string]string{"MODEL_PROXY_DRAIN_TIMEOUT": "90s"}))
	require.NoError(t, err)
	assert.Equal(t, 90*time.Second, cfg.ModelProxyDrainTimeout)

	cfg, err = baseConfigFromEnv(envMap(nil))
	require.NoError(t, err)
	assert.Zero(t, cfg.ModelProxyDrainTimeout)
}

func TestMain_sessionIdleLimitParsedAndUnsetIsTheDefault(t *testing.T) {
	cfg, err := baseConfigFromEnv(envMap(map[string]string{"SESSION_IDLE_LIMIT": "20s"}))
	require.NoError(t, err)
	assert.Equal(t, 20*time.Second, cfg.SessionIdleLimit)

	cfg, err = baseConfigFromEnv(envMap(nil))
	require.NoError(t, err)
	assert.Equal(t, 5*time.Minute, cfg.SessionIdleLimit)
}

func TestMain_badSessionIdleLimitIsFatal(t *testing.T) {
	_, err := baseConfigFromEnv(envMap(map[string]string{"SESSION_IDLE_LIMIT": "soon"}))
	require.Error(t, err)
	assert.Contains(t, err.Error(), "SESSION_IDLE_LIMIT")
}

func TestMain_modelUpstreamsReachConfig(t *testing.T) {
	cfg, err := baseConfigFromEnv(envMap(map[string]string{"MODEL_API_URL_ANTHROPIC": "http://anthropic.test"}))
	require.NoError(t, err)
	assert.Equal(t, "http://anthropic.test", cfg.ModelUpstreams["anthropic"])
}
