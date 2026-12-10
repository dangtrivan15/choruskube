package docker

import (
	"context"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/dangtrivan15/choruskube/worker/executor"
)

func TestApplyDeadlineFile_OverridesTheLabel(t *testing.T) {
	dir := t.TempDir()
	labelDeadline := time.Unix(1_000, 0)
	g := &janitorGroup{tmpDir: dir, deadline: labelDeadline, hasDeadline: true}

	g.applyDeadlineFile()
	assert.Equal(t, labelDeadline, g.deadline, "no file leaves the label's deadline")

	require.NoError(t, os.WriteFile(filepath.Join(dir, deadlineFile), []byte("5000\n"), 0o600))
	g.applyDeadlineFile()
	assert.Equal(t, time.Unix(5_000, 0), g.deadline)

	require.NoError(t, os.WriteFile(filepath.Join(dir, deadlineFile), []byte("garbage"), 0o600))
	g.applyDeadlineFile()
	assert.Equal(t, time.Unix(5_000, 0), g.deadline, "an unreadable file changes nothing")
}

func sessionExecParams(deadline time.Time) executor.ExecutionParams {
	return executor.ExecutionParams{
		RunID:           uuid.New(),
		Bounds:          testBounds,
		NodeExecutionID: uuid.New(),
		NodeID:          uuid.New(),
		Image:           "alpine:latest",
		Command:         []string{"sleep", "60"},
		JobSecret:       "first-node-secret",
		ConfigJSON:      map[string]any{},
		CallbackURL:     "http://localhost:9090/api/v1/callback",
		Session:         &executor.SessionLaunch{ID: uuid.New(), Token: "session-token-value", Deadline: deadline},
	}
}

func TestDockerSessionDeadlineFile_JanitorHonoursIt(t *testing.T) {
	skipUnlessBindMountWorks(t)
	exec := newTestExecutor(t)
	ctx := context.Background()
	first := time.Now().Add(2 * time.Minute)
	params := sessionExecParams(first)

	result, err := exec.Execute(ctx, params)
	require.NoError(t, err)
	t.Cleanup(func() { _ = exec.CleanupSession(ctx, uuid.Nil, uuid.Nil, params.Session.ID) })
	assert.Equal(t, containerNamePrefix+params.Session.ID.String()[:8], result.PodName)

	c, err := exec.findContainer(ctx, params.Session.ID)
	require.NoError(t, err)
	require.NotNil(t, c)
	inspect, err := exec.client.ContainerInspect(ctx, c.ID)
	require.NoError(t, err)
	assert.Contains(t, inspect.Config.Env, "CHORUSKUBE_SESSION_ID="+params.Session.ID.String())
	assert.Contains(t, inspect.Config.Env, "CHORUSKUBE_SESSION_TOKEN=session-token-value")
	assert.Contains(t, inspect.Config.Env, "JOB_SECRET=first-node-secret")

	file := filepath.Join(c.Labels[labelTmpDir], deadlineFile)
	raw, err := os.ReadFile(file)
	require.NoError(t, err)
	assert.Equal(t, strconv.FormatInt(first.Unix(), 10), string(raw))

	// Past the label's deadline but inside the extended one: the file wins, the container stays.
	extended := time.Now().Add(time.Hour)
	require.NoError(t, exec.ExtendDeadline(ctx, uuid.Nil, uuid.Nil, params.Session.ID, extended))
	raw, err = os.ReadFile(file)
	require.NoError(t, err)
	assert.Equal(t, strconv.FormatInt(extended.Unix(), 10), string(raw))

	exec.sweep(ctx, first.Add(10*time.Minute))
	c, err = exec.findContainer(ctx, params.Session.ID)
	require.NoError(t, err)
	require.NotNil(t, c, "an extended session is not reclaimed at its first deadline")

	exec.sweep(ctx, extended.Add(time.Minute))
	c, err = exec.findContainer(ctx, params.Session.ID)
	require.NoError(t, err)
	assert.Nil(t, c, "reclaimed once the extended deadline passes")
}

func TestDockerCleanupSession_RemovesContainerAndStaging(t *testing.T) {
	skipUnlessBindMountWorks(t)
	exec := newTestExecutor(t)
	ctx := context.Background()
	params := sessionExecParams(time.Now().Add(time.Hour))

	_, err := exec.Execute(ctx, params)
	require.NoError(t, err)
	c, err := exec.findContainer(ctx, params.Session.ID)
	require.NoError(t, err)
	require.NotNil(t, c)
	staging := c.Labels[labelTmpDir]

	require.NoError(t, exec.CleanupSession(ctx, uuid.Nil, uuid.Nil, params.Session.ID))

	c, err = exec.findContainer(ctx, params.Session.ID)
	require.NoError(t, err)
	assert.Nil(t, c)
	_, err = os.Stat(staging)
	assert.True(t, os.IsNotExist(err), "staging dir removed")
	assert.NoError(t, exec.CleanupSession(ctx, uuid.Nil, uuid.Nil, params.Session.ID), "idempotent")
}

func TestDockerExtendDeadline_UnknownSessionIsAnError(t *testing.T) {
	skipUnlessBindMountWorks(t)
	exec := newTestExecutor(t)
	assert.Error(t, exec.ExtendDeadline(context.Background(), uuid.Nil, uuid.Nil, uuid.New(), time.Now().Add(time.Minute)))
}

func TestWriteDeadlineFile_ReplacesAtomicallyAndLeavesNoTemp(t *testing.T) {
	dir := t.TempDir()
	for _, sec := range []int64{100, 200} {
		require.NoError(t, writeDeadlineFile(dir, time.Unix(sec, 0)))
		raw, err := os.ReadFile(filepath.Join(dir, deadlineFile))
		require.NoError(t, err)
		assert.Equal(t, strconv.FormatInt(sec, 10), string(raw))
	}
	entries, err := os.ReadDir(dir)
	require.NoError(t, err)
	assert.Len(t, entries, 1, "no temp file left behind")
}
