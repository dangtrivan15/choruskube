package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestModelProxyDev_writesBaseURLAndSecret_neverPrintsThem(t *testing.T) {
	const realToken = "tok-123"
	var gotAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	}))
	defer upstream.Close()

	dir := t.TempDir()
	bin := filepath.Join(dir, "model-proxy-dev")
	build := exec.Command("go", "build", "-o", bin, ".")
	out, err := build.CombinedOutput()
	require.NoError(t, err, string(out))

	outFile := filepath.Join(dir, "route.json")
	var stderr bytes.Buffer
	cmd := exec.Command(bin, "-out", outFile)
	cmd.Env = append(os.Environ(), "MODEL_PROXY_DEV_TOKEN="+realToken, "MODEL_API_URL_ANTHROPIC="+upstream.URL)
	cmd.Stderr = &stderr
	require.NoError(t, cmd.Start())
	t.Cleanup(func() { _ = cmd.Process.Kill() })

	require.Eventually(t, func() bool {
		b, err := os.ReadFile(outFile)
		return err == nil && len(b) > 0
	}, 20*time.Second, 50*time.Millisecond)

	info, err := os.Stat(outFile)
	require.NoError(t, err)
	assert.Equal(t, os.FileMode(0o600), info.Mode().Perm())

	raw, err := os.ReadFile(outFile)
	require.NoError(t, err)
	var cfg struct {
		BaseURL string `json:"base_url"`
		Secret  string `json:"secret"`
	}
	require.NoError(t, json.Unmarshal(raw, &cfg))
	require.NotEmpty(t, cfg.Secret)
	assert.Contains(t, cfg.BaseURL, "/api/v1/model/anthropic/")

	req, err := http.NewRequest(http.MethodPost, cfg.BaseURL+"/v1/messages", strings.NewReader("{}"))
	require.NoError(t, err)
	req.Header.Set("Authorization", "Bearer "+cfg.Secret)
	resp, err := http.DefaultClient.Do(req)
	require.NoError(t, err)
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	assert.Equal(t, http.StatusOK, resp.StatusCode)
	assert.Equal(t, "Bearer "+realToken, gotAuth)

	require.NoError(t, cmd.Process.Signal(syscall.SIGTERM))
	_ = cmd.Wait()
	assert.NotContains(t, stderr.String(), realToken)
	assert.NotContains(t, stderr.String(), cfg.Secret)
	assert.Contains(t, stderr.String(), "listening on")
}

func TestModelProxyDev_fatalWithoutToken(t *testing.T) {
	dir := t.TempDir()
	bin := filepath.Join(dir, "model-proxy-dev")
	out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput()
	require.NoError(t, err, string(out))
	cmd := exec.Command(bin, "-out", filepath.Join(dir, "r.json"))
	cmd.Env = []string{"PATH=" + os.Getenv("PATH")}
	msg, err := cmd.CombinedOutput()
	require.Error(t, err)
	assert.Contains(t, string(msg), "MODEL_PROXY_DEV_TOKEN")
}
