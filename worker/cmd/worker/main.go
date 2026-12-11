// Command worker is the default entrypoint for a ChorusKube Worker process: it reads its
// configuration from the environment, resolves which Fleet it serves, and runs agent-step
// activities until terminated.
package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"

	"github.com/dangtrivan15/choruskube/worker"
	"github.com/dangtrivan15/choruskube/worker/activity"
	"github.com/dangtrivan15/choruskube/worker/executor"
	"github.com/dangtrivan15/choruskube/worker/executor/docker"
	"github.com/dangtrivan15/choruskube/worker/executor/k8s"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	if err := refuseRetiredCredentialSource(os.Getenv); err != nil {
		log.Fatalf("%v", err)
	}

	cfg, err := baseConfigFromEnv(os.Getenv)
	if err != nil {
		log.Fatalf("%v", err)
	}

	// worker.Run requires an Executor, so a binary that cannot construct one must fail fast here.
	executorType, err := executorTypeOf(os.Getenv("EXECUTOR_TYPE"))
	if err != nil {
		log.Fatalf("invalid EXECUTOR_TYPE: %v", err)
	}
	switch executorType {
	case "k8s":
		// In-cluster config: this path always runs as a pod inside the target cluster, never on
		// a developer workstation -- there is no kubeconfig fallback.
		restCfg, err := rest.InClusterConfig()
		if err != nil {
			log.Fatalf("in-cluster kubernetes config: %v", err)
		}
		clientset, err := kubernetes.NewForConfig(restCfg)
		if err != nil {
			log.Fatalf("create kubernetes client: %v", err)
		}
		k8sCfg, err := k8sConfigFromEnv(os.Getenv)
		if err != nil {
			log.Fatalf("k8s executor config: %v", err)
		}
		k8sExec := k8s.NewKubernetesExecutor(clientset, k8sCfg)
		// Fail fast at boot on a missing/malformed agent pod template rather than at the first
		// agent launch: the Worker is the sole consumer, so this is where that misconfiguration
		// surfaces.
		if err := k8sExec.ValidatePodTemplate(ctx); err != nil {
			log.Fatalf("agent pod template: %v", err)
		}
		cfg.Executor = k8sExec
	case "docker":
		dockerCfg, err := dockerConfigFromEnv(os.Getenv)
		if err != nil {
			log.Fatalf("docker executor config: %v", err)
		}
		dockerExec, err := docker.New(dockerCfg)
		if err != nil {
			log.Fatalf("create docker executor: %v", err)
		}
		defer dockerExec.Close()
		cfg.Executor = dockerExec
	}

	if p := os.Getenv("WORKER_CALLBACK_PORT"); p != "" {
		port, err := strconv.Atoi(p)
		if err != nil {
			log.Fatalf("invalid WORKER_CALLBACK_PORT %q: %v", p, err)
		}
		cfg.CallbackPort = port
	}

	capabilities, err := worker.ParseCapabilitiesEnv(os.Getenv("WORKER_CAPABILITIES"))
	if err != nil {
		log.Fatalf("invalid WORKER_CAPABILITIES: %v", err)
	}

	// Resolved here, not in Config: which Fleet this process serves is the one setting with two
	// legitimate answers, and Config.Validate can only see that a Provider was supplied.
	// LookupEnv, not Getenv: an exported-but-empty FLEET_TOKEN means "I meant to register and my
	// credential did not arrive", which must fail rather than fall through to the static path.
	fleetToken, fleetTokenSet := os.LookupEnv("FLEET_TOKEN")
	provider, err := worker.FleetSource{
		APIServerURL:  cfg.APIServerURL,
		FleetToken:    fleetToken,
		FleetTokenSet: fleetTokenSet,
		Namespace:     os.Getenv("TEMPORAL_NAMESPACE"),
		TaskQueue:     os.Getenv("TEMPORAL_TASK_QUEUE"),
		// Only the static path needs this: the registration path is handed a credential, or
		// falls back to the Fleet token it registered with.
		InternalToken: os.Getenv("WORKER_INTERNAL_TOKEN"),
		Capabilities:  capabilities,
	}.Provider(nil)
	if err != nil {
		log.Fatalf("%v: set FLEET_TOKEN to register with the API server, "+
			"or TEMPORAL_NAMESPACE, TEMPORAL_TASK_QUEUE and WORKER_INTERNAL_TOKEN to serve one "+
			"Fleet without registering", err)
	}
	cfg.Provider = provider

	// Fail on a missing required setting here, before Run ever reaches the network: a bad
	// config would otherwise surface first as an opaque registration HTTP error.
	if err := cfg.Validate(); err != nil {
		log.Fatalf("invalid worker config: %v", err)
	}

	if err := worker.Run(ctx, cfg); err != nil {
		log.Fatalf("worker exited: %v", err)
	}
}

// baseConfigFromEnv builds the part of worker.Config that comes straight from the environment.
// A malformed MODEL_PROXY_DRAIN_TIMEOUT or SESSION_IDLE_LIMIT is an error: a typo must not silently
// fall back to the default.
func baseConfigFromEnv(getenv func(string) string) (worker.Config, error) {
	var drain time.Duration
	if raw := getenv("MODEL_PROXY_DRAIN_TIMEOUT"); raw != "" {
		d, err := time.ParseDuration(raw)
		if err != nil {
			return worker.Config{}, fmt.Errorf("invalid MODEL_PROXY_DRAIN_TIMEOUT %q: %w", raw, err)
		}
		drain = d
	}
	idleLimit, err := activity.ParseIdleLimit(getenv(activity.IdleLimitEnv))
	if err != nil {
		return worker.Config{}, err
	}
	cfg := worker.Config{
		TemporalAddress: getenv("TEMPORAL_ADDRESS"),
		APIServerURL:    getenv("API_SERVER_URL"),
		CallbackURL:     getenv("CALLBACK_URL"),
		// Opt-in, so a deployment against a TLS Temporal cannot lose TLS by omission.
		TemporalTLSDisabled:    getenv("TEMPORAL_TLS_DISABLED") == "true",
		GitHubAPIURL:           getenv("GITHUB_API_URL"),
		ModelUpstreams:         worker.ModelUpstreamsFromEnv(getenv),
		ModelProxyDrainTimeout: drain,
		SessionIdleLimit:       idleLimit,
	}
	// This binary always holds its own credentials: there is no other plane to offer it.
	cfg.CredentialPlane = worker.LocalCredentialPlane(
		getenv("CREDENTIALS_DIR"), cfg.GitHubAPIURL, cfg.ModelUpstreams)
	return cfg, nil
}

// executorTypeOf validates EXECUTOR_TYPE, defaulting an unset value to "docker" rather than
// silently accepting any string -- a typo must fail startup, not fall back to the wrong executor.
func executorTypeOf(raw string) (string, error) {
	switch raw {
	case "":
		return "docker", nil
	case "docker", "k8s":
		return raw, nil
	default:
		return "", fmt.Errorf("unknown EXECUTOR_TYPE %q: must be \"docker\" or \"k8s\"", raw)
	}
}

// refuseRetiredCredentialSource fails startup if CREDENTIAL_SOURCE is set to anything at all: this
// binary always holds its own credentials now, so the variable has nothing left to select between
// and a value set by an un-upgraded deployment manifest would silently go unread otherwise.
func refuseRetiredCredentialSource(getenv func(string) string) error {
	if getenv("CREDENTIAL_SOURCE") != "" {
		return errors.New("CREDENTIAL_SOURCE is no longer read: this Worker always holds its own credentials; unset it")
	}
	return nil
}

// k8sConfigFromEnv builds a k8s.Config from environment variables, resolved through getenv so
// this is testable without mutating the process environment.
func k8sConfigFromEnv(getenv func(string) string) (k8s.Config, error) {
	// The memory limit is derived from the request now, so a still-set limit would be silently
	// ignored while the operator believes it applies.
	if getenv("K8S_AGENT_MEMORY_LIMIT") != "" {
		return k8s.Config{}, fmt.Errorf("K8S_AGENT_MEMORY_LIMIT is no longer read: the agent memory limit is derived from K8S_AGENT_MEMORY_REQUEST; unset it")
	}
	retention, err := executor.ParseRetention(getenv(executor.RetentionEnv))
	if err != nil {
		return k8s.Config{}, err
	}
	return k8s.Config{
		// The single namespace this core executor launches every agent Job into and tears
		// it down within -- a multi-tenant deployment overrides per org via WithNamespace.
		Namespace:            envOrDefault(getenv, "K8S_NAMESPACE", "choruskube"),
		AgentServiceAccount:  envOrDefault(getenv, "K8S_AGENT_SERVICE_ACCOUNT", "choruskube-agent"),
		AgentPodTemplateName: envOrDefault(getenv, "K8S_AGENT_POD_TEMPLATE_NAME", "choruskube-agent-pod-template"),
		TemplateNamespace:    envOrDefault(getenv, "K8S_TEMPLATE_NAMESPACE", "choruskube"),
		// Default agent-container sizing, overridable per execution by the api-server. The
		// executor pins no numbers of its own; these env defaults are the deployment's.
		AgentResources: executor.AgentResources{
			CPURequest:    envOrDefault(getenv, "K8S_AGENT_CPU_REQUEST", "200m"),
			MemoryRequest: envOrDefault(getenv, "K8S_AGENT_MEMORY_REQUEST", "2Gi"),
			CPULimit:      envOrDefault(getenv, "K8S_AGENT_CPU_LIMIT", "1"),
		},
		Retention: retention,
	}, nil
}

// dockerConfigFromEnv builds a docker.Config from environment variables, resolved through
// getenv so this is testable without mutating the process environment.
func dockerConfigFromEnv(getenv func(string) string) (docker.Config, error) {
	retention, err := executor.ParseRetention(getenv(executor.RetentionEnv))
	if err != nil {
		return docker.Config{}, err
	}
	dockerStagingDir := getenv("DOCKER_STAGING_DIR")
	if dockerStagingDir == "" {
		// A named, stable path rather than the package's own blank-means-OS-temp-dir default:
		// in Docker-out-of-Docker deployments this directory is bind-mounted into the host
		// daemon at an identical path, which an ephemeral per-process temp dir cannot be.
		dockerStagingDir = "/tmp/choruskube-agent-staging"
	}
	return docker.Config{
		Host:       getenv("DOCKER_HOST"),
		Network:    getenv("DOCKER_NETWORK"),
		StagingDir: dockerStagingDir,
		DindImage:  getenv("DIND_IMAGE"),
		Retention:  retention,
	}, nil
}

func envOrDefault(getenv func(string) string, key, def string) string {
	if v := getenv(key); v != "" {
		return v
	}
	return def
}
