/**
 * docker.ts — Docker-CLI helpers for e2e specs that need to see what the Docker executor
 * actually launched: `specs/workload-lifetime.spec.ts` (container/volume/staging-dir reclaim),
 * `specs/agent-run-scope.spec.ts` (an agent's real `JOB_SECRET`, presented from inside its container) and
 * `specs/agent-session.spec.ts` (which pod served which node, when a warm pod ended, and what a
 * Worker restart does to it), `specs/story-run.spec.ts` (what Test's driver printed) and
 * `specs/gate-decision-recovery.spec.ts` (pausing the orchestrator, restarting a crashed api-server).
 *
 * The REST API has no route for raw container/volume inspection -- the Worker's Docker executor
 * is the only thing that ever talks to the daemon directly (see
 * `worker/executor/docker/docker.go`) -- so these shell out to the `docker` CLI instead, reading
 * back the same `choruskube/*` labels that executor stamps on every object it creates.
 */
import { execFile, type ChildProcess } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

// util.promisify's own type for execFile omits the `.child` property Node attaches to the
// returned promise (documented at nodejs.org/api/child_process.html#child_processexecfilefile-args-options-callback);
// this is the minimal cast to reach it without `any`.
function childOf(promise: ReturnType<typeof run>): ChildProcess {
  return (promise as unknown as { child: ChildProcess }).child;
}

// Reads the signed URL off stdin rather than argv (see `putFromWorkload`), then PUTs `$1` (the
// body) to it and prints only the HTTP status code.
const CURL_PUT_SCRIPT = 'url=$(cat); curl -s -o /dev/null -w "%{http_code}" -X PUT --data-binary "$1" "$url"';

export interface WorkloadObjects {
  /** Names of containers (the agent container and/or its DinD sidecar) labelled for the run. */
  containers: string[];
  /** Names of volumes (`ck-dind-data-*` and/or `ck-workspace-*`) labelled for the run. */
  volumes: string[];
}

function splitLines(out: string): string[] {
  return out
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Every container and volume carrying `choruskube/run-id=runId`, across every exec-id the run
 * ever launched -- stopped or running, so a workload the janitor hasn't swept yet still shows up.
 */
export async function workloadObjectsForRun(runId: string): Promise<WorkloadObjects> {
  const label = `label=choruskube/run-id=${runId}`;
  const [containersOut, volumesOut] = await Promise.all([
    run("docker", ["ps", "-a", "--filter", label, "--format", "{{.Names}}"]),
    run("docker", ["volume", "ls", "--filter", label, "--format", "{{.Name}}"]),
  ]);
  return {
    containers: splitLines(containersOut.stdout),
    volumes: splitLines(volumesOut.stdout),
  };
}

/**
 * Name of the compose stack's one `worker` service container, found by its
 * `com.docker.compose.service` label rather than a guessed container name -- compose prefixes
 * and suffixes that name in ways that vary by compose version and project name.
 */
async function findWorkerContainer(): Promise<string | null> {
  const { stdout } = await run("docker", [
    "ps",
    "-a",
    "--filter",
    "label=com.docker.compose.service=worker",
    "--format",
    "{{.Names}}",
  ]);
  return splitLines(stdout)[0] ?? null;
}

// Must match the DOCKER_STAGING_DIR the worker service is given in docker-compose.e2e.yaml
// (the `agent-staging-dir` anchor) -- both the core and cloud e2e stacks keep this identical so
// this spec runs unchanged against either.
const E2E_STAGING_BASE = "/tmp/choruskube-e2e-staging";

// Run inside the worker container with the staging base as $1: prints each staged config.json's
// directory and content, each followed by a NUL. The worker image has no JSON parser, so the run a
// directory belongs to is read here, from the parsed config: a directory is named for the session
// or node it was staged for, never for the run.
const STAGED_CONFIGS_SCRIPT = `
for config in "$1"/ck-config-*/config.json; do
  content=$(cat "$config" 2> /dev/null) || continue
  printf '%s\\0%s\\0' "\${config%/config.json}" "$content"
done
`;

/**
 * Staging directories left inside the worker container's own `DOCKER_STAGING_DIR` for runId.
 *
 * Runs inside the worker container via `docker exec`, rather than reading this host's
 * filesystem directly: DOCKER_STAGING_DIR is bind-mounted at an identical path on both sides
 * for a local Docker daemon, but nothing about this spec guarantees it is run on the same host
 * as the daemon.
 */
export async function stagingDirsForRun(runId: string): Promise<string[]> {
  const workerContainer = await findWorkerContainer();
  if (!workerContainer) {
    return [];
  }
  // Every staged config in full, a real-prompt one included: far past execFile's 1 MiB default.
  const { stdout } = await run(
    "docker",
    ["exec", workerContainer, "sh", "-c", STAGED_CONFIGS_SCRIPT, "sh", E2E_STAGING_BASE],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  const fields = stdout.split("\0");
  const dirs: string[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    let config: unknown;
    try {
      config = JSON.parse(fields[i + 1]);
    } catch {
      // Still being written, so staged for a node launching now: never one of a finished run's.
      continue;
    }
    if (typeof config === "object" && config !== null && (config as { run_id?: unknown }).run_id === runId) {
      dirs.push(fields[i]);
    }
  }
  return dirs;
}

export interface AgentWorkload {
  /** The `JOB_SECRET` the node runs with. */
  jobSecret: string;
  /** The `output_path` in the node's own config. */
  outputPath: string;
  /** The `api_server_url` in the node's own config: its Worker's root, where its CLIs call. */
  apiServerUrl: string;
  /** The agent container's own name, for a `docker exec` run inside it (e.g. {@link putFromWorkload}). */
  container: string;
}

// An exec runs as the agent user, as nodes do: the container starts as root, and root without
// CAP_SYS_PTRACE cannot read a node's environment.
const AGENT_UID = "1000";

// Run inside an agent container with the node's execution id as $1; prints
// "<JOB_SECRET>\t<output_path>\t<api_server_url>" when the container runs that node, else exits 3. On a
// warm pod the container's own environment and /workspace/config.json hold only its first node's: each
// node, the first included, runs with its secret in its processes' environment and its config in the
// copy they name in CHORUSKUBE_CONFIG. That copy is one path the loop rewrites for each node, so a
// process is matched by the NODE_EXECUTION_ID the driver exported to it: an earlier node's leftover
// names the same config, but its own node. Each environment is read once, because a node's short-lived
// child can exit between two reads.
const NODE_WORKLOAD_SCRIPT = `
field() { printf '%s\\n' "$1" | sed -n "s/^$2=//p" | head -n 1; }
node_of() { jq -r '.node_execution_id // empty' "$1" 2> /dev/null; }
roots_of() { jq -r '"\\(.output_path // "")\\t\\(.api_server_url // "")"' "$1"; }
for env in /proc/[0-9]*/environ; do
  vars=$(tr '\\0' '\\n' 2> /dev/null < "$env") || continue
  [ "$(field "$vars" NODE_EXECUTION_ID)" = "$1" ] || continue
  secret=$(field "$vars" JOB_SECRET)
  config=$(field "$vars" CHORUSKUBE_CONFIG)
  config=\${config:-/workspace/config.json}
  if [ -n "$secret" ] && [ "$(node_of "$config")" = "$1" ]; then
    printf '%s\\t%s\\n' "$secret" "$(roots_of "$config")"
    exit 0
  fi
done
# PID 1 is the node itself on a pod without a session, else a root session loop the agent user
# cannot read: then the node's own processes have not started yet.
secret=$(field "$(tr '\\0' '\\n' 2> /dev/null < /proc/1/environ)" JOB_SECRET)
if [ -n "$secret" ] && [ "$(node_of /workspace/config.json)" = "$1" ]; then
  printf '%s\\t%s\\n' "$secret" "$(roots_of /workspace/config.json)"
  exit 0
fi
exit 3
`;

// The script's exit status for a container that runs other work, not the node asked for.
const NOT_THIS_NODE = 3;

/**
 * The `JOB_SECRET`, `output_path` and `api_server_url` of execId, a running node of runId, and the
 * container running it. A node's container is not named for it: a warm pod is labelled with its
 * session, and serves nodes it pulled after launch. Polls, since a node reads running just before its
 * processes start.
 */
export async function agentWorkload(runId: string, execId: string): Promise<AgentWorkload> {
  const failures = new Map<string, string>();
  try {
    const deadline = Date.now() + 60_000;
    for (;;) {
      for (const { name, state } of await agentContainersForRun(runId)) {
        if (state !== "running") continue;
        const found = await nodeWorkloadIn(name, execId, failures);
        if (found) return { ...found, container: name };
      }
      if (Date.now() > deadline) {
        const why = [...failures].map(([container, failure]) => `${container}: ${failure}`).join("; ");
        const failed = why ? ` (docker exec failed: ${why})` : "";
        throw new Error(`no running agent container of run ${runId} runs it${failed}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  } catch (err) {
    // A fresh error holding one line: the original carries docker's stdout and stderr, so a report
    // that prints it can carry the container environment, secret included.
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`agentWorkload(${execId}): ${message.split("\n")[0]}`);
  }
}

/**
 * execId's secret, output path and api root if `container` runs it, else null. A `docker exec` that
 * failed for another reason than the container running other work is recorded in `failures`, by
 * container, as its exit status and last line of stderr: the script prints the secret only to
 * stdout, and only when it succeeds.
 */
async function nodeWorkloadIn(
  container: string,
  execId: string,
  failures: Map<string, string>,
): Promise<Omit<AgentWorkload, "container"> | null> {
  let stdout: string;
  try {
    ({ stdout } = await run("docker", [
      "exec",
      "-u",
      AGENT_UID,
      container,
      "bash",
      "-c",
      NODE_WORKLOAD_SCRIPT,
      "bash",
      execId,
    ]));
  } catch (err) {
    const { code, stderr } = err as { code?: unknown; stderr?: unknown };
    if (code === NOT_THIS_NODE) {
      failures.delete(container);
    } else {
      const lastLine = String(stderr ?? "")
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        .pop();
      failures.set(container, `exit ${String(code)}${lastLine ? `: ${lastLine}` : ""}`);
    }
    return null;
  }
  const [jobSecret, outputPath, apiServerUrl] = stdout.replace(/\n$/, "").split("\t");
  if (!jobSecret || !outputPath || !apiServerUrl) {
    throw new Error(
      `the container running exec id ${execId} names no JOB_SECRET, output_path or api_server_url for it`,
    );
  }
  return { jobSecret, outputPath, apiServerUrl };
}

/** The node `container` was launched for: the one its mounted /workspace/config.json names. */
export async function launchedNodeOf(container: string): Promise<string> {
  const { stdout } = await run("docker", [
    "exec",
    "-u",
    AGENT_UID,
    container,
    "jq",
    "-r",
    ".node_execution_id // empty",
    "/workspace/config.json",
  ]);
  return stdout.trim();
}

/**
 * PUTs `body` to `signedUrl` from inside `container` (the agent, not this host, so the request
 * goes through whatever network the workload actually has) and returns only the HTTP status
 * code. `signedUrl` reaches the container over the exec's stdin, never this host's argv: a failed
 * `execFile` rejects with the full command line, which a test report would then print.
 */
export async function putFromWorkload(container: string, signedUrl: string, body: string): Promise<number> {
  const promise = run("docker", ["exec", "-i", "-u", AGENT_UID, container, "sh", "-c", CURL_PUT_SCRIPT, "sh", body]);
  childOf(promise).stdin?.end(signedUrl);
  const { stdout } = await promise;
  return Number(stdout.trim());
}

export interface ProbeResult {
  status: number;
  /** The body as a JSON object; `{}` for an empty body or any other. */
  json: Record<string, unknown>;
}

/** {@link probeAsNode}'s curl output, its body then `\n<status>`, split apart. */
export function parseProbeOutput(stdout: string): ProbeResult {
  const cut = stdout.lastIndexOf("\n");
  const status = cut < 0 ? NaN : Number(stdout.slice(cut + 1));
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    // Never the output: it can hold what the route answered, a signed URL included.
    throw new Error("probe: curl printed no HTTP status");
  }
  let body: unknown;
  try {
    body = JSON.parse(stdout.slice(0, cut));
  } catch {
    body = {};
  }
  const isObject = typeof body === "object" && body !== null && !Array.isArray(body);
  return { status, json: isObject ? (body as Record<string, unknown>) : {} };
}

/** One call a probe makes as a node: `path` is under the node's `api_server_url`, its Worker. */
export interface ProbeRequest {
  method: string;
  path: string;
  bearer: string;
  body?: string;
}

/** What a probe runs: `docker` with `args`, writing `stdin` to it. */
export interface ProbeInvocation {
  args: string[];
  stdin: string;
}

/**
 * The invocation of {@link probeAsNode}, or of {@link probeAsEndedNode} given `ended`. The bearer goes
 * only in curl's config on stdin: a failed `execFile` rejects with the full command line, which a test
 * report would then print.
 */
export function probeInvocation(w: AgentWorkload, req: ProbeRequest, ended?: WorkloadNetwork): ProbeInvocation {
  const args = ended
    ? ["run", "--rm", "-i", "--pull", "never", "-u", AGENT_UID, "--network", ended.network]
    : ["exec", "-i", "-u", AGENT_UID, w.container];
  if (ended) {
    args.push("--entrypoint", "curl", ended.image);
  } else {
    args.push("curl");
  }
  args.push("-q", "-K", "-", "-s", "-w", "\\n%{http_code}", "--max-time", "30", "-X", req.method);
  if (req.body !== undefined) {
    args.push("-H", "Content-Type: application/json", "--data-raw", req.body);
  }
  args.push(`${w.apiServerUrl}${req.path}`);
  const stdin = `header = "Authorization: Bearer ${req.bearer.replace(/[\\"]/g, "\\$&")}"\n`;
  return { args, stdin };
}

/**
 * Calls `path` under w's `api_server_url`, its Worker, from inside w's container as the node's own
 * CLIs do.
 */
export async function probeAsNode(
  w: AgentWorkload,
  method: string,
  path: string,
  bearer: string,
  body?: string,
): Promise<ProbeResult> {
  const req = { method, path, bearer, body };
  return runProbe("probeAsNode", req, probeInvocation(w, req));
}

/** The image w's container runs and the one network it is on, for {@link probeAsEndedNode}. */
export interface WorkloadNetwork {
  image: string;
  network: string;
}

/** Read while w's container still exists: a cancel removes it. */
export async function workloadNetworkOf(w: AgentWorkload): Promise<WorkloadNetwork> {
  const format = "{{.Config.Image}}\t{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}";
  const [image, names = ""] = (await inspect(w.container, format)).trim().split("\t");
  const networks = names.split(/\s+/).filter((n) => n.length > 0);
  if (!image || networks.length !== 1) {
    throw new Error(`workloadNetworkOf(${w.container}): no image, or ${networks.length} networks rather than one`);
  }
  return { image, network: networks[0] };
}

/**
 * {@link probeAsNode} for a node whose container is gone: the same call, from a fresh container of its
 * image on its network, as a process that outlived the node would make it.
 */
export async function probeAsEndedNode(
  w: AgentWorkload,
  from: WorkloadNetwork,
  method: string,
  path: string,
  bearer: string,
  body?: string,
): Promise<ProbeResult> {
  const req = { method, path, bearer, body };
  return runProbe("probeAsEndedNode", req, probeInvocation(w, req, from));
}

async function runProbe(caller: string, req: ProbeRequest, { args, stdin }: ProbeInvocation): Promise<ProbeResult> {
  const where = `${caller}(${req.method} ${req.path})`;
  const input = { failed: false };
  let stdout: string;
  try {
    const promise = run("docker", args);
    const pipe = childOf(promise).stdin;
    // docker can exit before reading its stdin: an EPIPE with no listener is an uncaught exception,
    // which ends the whole Playwright worker.
    pipe?.on("error", () => {
      input.failed = true;
    });
    pipe?.end(stdin);
    ({ stdout } = await promise);
  } catch (err) {
    // The rejection carries the container's stdout and stderr, so only its exit status is kept.
    const { code } = err as { code?: unknown };
    throw new Error(`${where}: exit ${String(code)}`);
  }
  if (input.failed) {
    // curl then ran without the bearer, so its answer says nothing about it.
    throw new Error(`${where}: docker did not take the bearer on stdin`);
  }
  return parseProbeOutput(stdout);
}

export interface AgentContainer {
  name: string;
  /** What `$HOSTNAME` reads inside the container. */
  hostname: string;
  /** Docker's state: `running`, `exited`, ... */
  state: string;
}

/**
 * The agent containers labelled for runId, running or stopped, without their DinD sidecars. A warm
 * pod is one container that serves several of the run's nodes. A container removed between the
 * listing and its inspection is left out.
 */
export async function agentContainersForRun(runId: string): Promise<AgentContainer[]> {
  const { stdout } = await run("docker", [
    "ps",
    "-a",
    "--filter",
    `label=choruskube/run-id=${runId}`,
    "--format",
    '{{.Names}}\t{{.Label "choruskube/dind"}}',
  ]);
  const names = splitLines(stdout)
    .map((line) => line.split("\t"))
    .filter(([, dind]) => dind !== "true")
    .map(([name]) => name);
  const containers: AgentContainer[] = [];
  for (const name of names) {
    try {
      const { stdout: out } = await run("docker", [
        "inspect",
        "--format",
        "{{.Config.Hostname}}\t{{.State.Status}}",
        name,
      ]);
      const [hostname, state] = out.trim().split("\t");
      containers.push({ name, hostname, state });
    } catch {
      // Gone since the listing: the janitor reclaimed it.
    }
  }
  return containers;
}

/**
 * The idle limit, in seconds, a warm pod was launched with, or null when its environment names none
 * and its session loop keeps its own default. The template hands back only that one variable: the
 * same environment holds the pod's `JOB_SECRET` and session token.
 */
export async function sessionIdleSeconds(container: string): Promise<number | null> {
  const { stdout } = await run("docker", [
    "inspect",
    "--format",
    '{{range .Config.Env}}{{if eq (index (split . "=") 0) "CHORUSKUBE_SESSION_IDLE_SECONDS"}}{{.}}{{end}}{{end}}',
    container,
  ]);
  const value = stdout.trim().split("=")[1];
  return value ? Number(value) : null;
}

/**
 * Every line the run's agent containers printed. A script node's driver reports some outcomes, such
 * as a passing story commit check, only there: never in the node's execution log or its artifacts.
 */
export async function agentLogLinesForRun(runId: string): Promise<string[]> {
  const lines: string[] = [];
  for (const { name } of await agentContainersForRun(runId)) {
    try {
      const { stdout, stderr } = await run("docker", ["logs", name], { maxBuffer: 64 * 1024 * 1024 });
      lines.push(...`${stdout}\n${stderr}`.split("\n").map((line) => line.trim()));
    } catch {
      // Gone since the listing: the janitor reclaimed it.
    }
  }
  return lines;
}

/** The lines a warm pod's session loop logged, oldest first: they say when and why its session ended. */
export async function sessionLoopLines(container: string): Promise<string[]> {
  try {
    const { stdout, stderr } = await run("docker", ["logs", container], { maxBuffer: 64 * 1024 * 1024 });
    return `${stdout}\n${stderr}`
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("session-loop:"));
  } catch (err) {
    // A failed execFile carries the whole log in its message; only the first line is kept.
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`sessionLoopLines(${container}): ${message.split("\n")[0]}`);
  }
}

// Run inside an agent container: a session probe held with `--hold release` returns once this exists.
const RELEASE_PROBE_SCRIPT = ": > /tmp/session-probe-release";

/** Lets the session probe `container` runs under `--hold release` finish. */
export async function releaseHeldProbe(container: string): Promise<void> {
  await run("docker", ["exec", "-u", AGENT_UID, container, "sh", "-c", RELEASE_PROBE_SCRIPT]);
}

// The Worker logs this once it polls its Fleet's task queue again (worker/run.go).
const WORKER_SERVING = "serving fleet:";

// docker restart's own cap: the Worker's SIGTERM grace, then the start.
const WORKER_RESTART_CAP_MS = 90_000;
const WORKER_SERVE_WAIT_MS = 120_000;

/** The longest restartWorker waits before it fails with its own error. */
export const RESTART_WORKER_MAX_MS = WORKER_RESTART_CAP_MS + WORKER_SERVE_WAIT_MS;

/**
 * Restarts the Worker that launched runId's agent containers, and returns once the new process
 * serves its Fleet again. It is the compose `worker` service on the network those containers
 * joined, so a stack that is not this run's is never touched. The stop is a SIGTERM, as a deploy
 * sends, so the Worker drains first; docker kills it only after 60 s.
 */
export async function restartWorker(runId: string): Promise<void> {
  const worker = await workerOfRun(runId);
  const before = (await inspect(worker, "{{.State.StartedAt}}")).trim();
  await run("docker", ["restart", "--time", "60", worker], { timeout: WORKER_RESTART_CAP_MS });
  const deadline = Date.now() + WORKER_SERVE_WAIT_MS;
  for (;;) {
    const startedAt = (await inspect(worker, "{{.State.StartedAt}}")).trim();
    if (startedAt !== before) {
      const { stdout, stderr } = await run("docker", ["logs", "--since", startedAt, worker], {
        maxBuffer: 16 * 1024 * 1024,
      });
      if (`${stdout}\n${stderr}`.includes(WORKER_SERVING)) return;
    }
    if (Date.now() > deadline) {
      const within = `${WORKER_SERVE_WAIT_MS} ms`;
      throw new Error(`restartWorker(${runId}): ${worker} did not serve its Fleet again within ${within}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}

async function inspect(container: string, format: string): Promise<string> {
  const { stdout } = await run("docker", ["inspect", "--format", format, container]);
  return stdout;
}

async function workerOfRun(runId: string): Promise<string> {
  const [agent] = await agentContainersForRun(runId);
  if (!agent) {
    throw new Error(`run ${runId} has no agent container to find its Worker by`);
  }
  const networks = (await inspect(agent.name, "{{range $name, $_ := .NetworkSettings.Networks}}{{$name}} {{end}}"))
    .trim()
    .split(/\s+/)
    .filter((n) => n.length > 0);
  const workers = new Set<string>();
  for (const network of networks) {
    const { stdout } = await run("docker", [
      "ps",
      "--filter",
      "label=com.docker.compose.service=worker",
      "--filter",
      `network=${network}`,
      "--format",
      "{{.Names}}",
    ]);
    splitLines(stdout).forEach((name) => workers.add(name));
  }
  if (workers.size !== 1) {
    const names = [...workers].join(", ");
    throw new Error(`run ${runId}'s agent containers share a network with ${workers.size} Workers: ${names}`);
  }
  return [...workers][0];
}


/** The port the suite reaches the api-server on, as the API client resolves it. */
function suiteApiPort(): string {
  const url = new URL(process.env.E2E_API_URL ?? "http://localhost:28080");
  return url.port || (url.protocol === "https:" ? "443" : "80");
}

/**
 * The container of the compose service `service` in the stack whose api-server publishes the suite's API
 * port, stopped or running. The stack is read off that api-server's compose project, so a service of
 * another stack on the same daemon is never touched. Call it while the api-server runs: a stopped
 * container publishes no port.
 */
export async function stackServiceContainer(service: string): Promise<string> {
  const { stdout } = await run("docker", [
    "ps",
    "--filter",
    "label=com.docker.compose.service=api-server",
    "--format",
    '{{.Label "com.docker.compose.project"}}\t{{.Ports}}',
  ]);
  const port = suiteApiPort();
  const projects = new Set(
    splitLines(stdout)
      .map((line) => line.split("\t"))
      .filter(([, ports = ""]) => ports.split(",").some((p) => p.trim().split("->")[0].endsWith(`:${port}`)))
      .map(([project]) => project),
  );
  if (projects.size !== 1) {
    throw new Error(`stackServiceContainer(${service}): ${projects.size} running api-servers publish port ${port}`);
  }
  const [project] = [...projects];
  const { stdout: names } = await run("docker", [
    "ps",
    "-a",
    "--filter",
    `label=com.docker.compose.project=${project}`,
    "--filter",
    `label=com.docker.compose.service=${service}`,
    "--format",
    "{{.Names}}",
  ]);
  const found = splitLines(names);
  if (found.length !== 1) {
    throw new Error(`stackServiceContainer(${service}): compose project ${project} has ${found.length} of them`);
  }
  return found[0];
}

/** Docker's state of `container`: `running`, `paused`, `exited`, ... */
export async function containerState(container: string): Promise<string> {
  return (await inspect(container, "{{.State.Status}}")).trim();
}

/** Freezes every process of `container`, as a host that stops scheduling it would. */
export async function pauseContainer(container: string): Promise<void> {
  await run("docker", ["pause", container]);
}

/** Lets a container {@link pauseContainer} froze run again; nothing if it is not paused. */
export async function unpauseContainer(container: string): Promise<void> {
  if ((await containerState(container)) === "paused") {
    await run("docker", ["unpause", container]);
  }
}

/** Starts a stopped container again; nothing if it is running. */
export async function startContainer(container: string): Promise<void> {
  await run("docker", ["start", container]);
}
