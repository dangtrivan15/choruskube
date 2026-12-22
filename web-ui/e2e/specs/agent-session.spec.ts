import { test, expect } from "../fixtures";
import {
  uniqueName,
  type RepoGroupSummary,
  type TestApiClient,
  type WorkflowRun,
} from "../helpers/api-client";
import {
  agentContainersForRun,
  agentWorkload,
  releaseHeldProbe,
  RESTART_WORKER_MAX_MS,
  restartWorker,
  sessionIdleSeconds,
  sessionLoopLines,
  type AgentContainer,
} from "../helpers/docker";

/**
 * A warm agent pod outlives its node and serves its run's next one, cleaned up in between — see
 * docs/decisions/2026-12-11---01-an-agent-pod-outlives-its-node.md.
 *
 * Every agent node of the e2e-session-* templates runs mock-agent.sh's session_probe. It writes to
 * result.txt its pod's hostname and, for each place a node can leave a trace, the markers of the
 * earlier nodes whose traces it still sees there; then it leaves its own, marked with its node's
 * label. The api-server exposes no session state, so a pod is the container the Docker executor
 * launched for it, and a session's end is what its loop logged. It also reports the uid it ran as
 * and whether it could read PID 1's environ, where the pod's session loop holds the session token —
 * see docs/decisions/2026-12-11---03-a-node-runs-as-the-agent-user-under-a-root-session-loop.md.
 *
 * A probe run with `--hold release` stays busy until the spec releases it through its pod, so a
 * test that needs a node busy waits on that state instead of on a hold long enough for the machine.
 */

const TRACES = [
  "out",
  "tmp",
  "process",
  "untracked",
  "tracked",
  "ignored",
  "config",
  "cache",
  "claude_home",
] as const;
type Traces = Record<(typeof TRACES)[number], string[]>;

const NO_TRACES = Object.fromEntries(TRACES.map((t) => [t, []])) as unknown as Traces;

const FINISHED = ["completed", "failed", "awaiting_retry", "cancelled"];

// The playwright.config.ts project, and the tag it selects, that run the Worker-restart test alone,
// after every other spec.
const WORKER_RESTART_PROJECT = "worker-restart";
const WORKER_RESTART_TAG = "@worker-restart";

interface Probe {
  hostname: string;
  uid: string;
  pid1Environ: string;
  seen: Traces;
  /** The probe sleeps the probe saw once its own ran: the positive control for `seen.process`. */
  processAfter: string[];
}

async function probeOf(api: TestApiClient, run: WorkflowRun, label: string): Promise<Probe> {
  const exec = run.nodeExecutions.find((ne) => ne.label === label);
  if (!exec) {
    throw new Error(`run ${run.id} has no ${label} node`);
  }
  const fields = new Map<string, string>();
  for (const line of (await api.getArtifactText(run.id, exec.id, "result.txt")).split("\n")) {
    const eq = line.indexOf("=");
    if (eq > 0) fields.set(line.slice(0, eq), line.slice(eq + 1));
  }
  const markers = (key: string) => (fields.get(key) ?? "").split(" ").filter((m) => m.length > 0);
  return {
    hostname: fields.get("hostname") ?? "",
    uid: fields.get("uid") ?? "",
    pid1Environ: fields.get("pid1_environ") ?? "",
    seen: Object.fromEntries(TRACES.map((t) => [t, markers(t)])) as unknown as Traces,
    processAfter: markers("process_after"),
  };
}

async function startSessionRun(
  api: TestApiClient,
  templateName: string,
  project: RepoGroupSummary,
  inputs: Record<string, string> = {},
): Promise<WorkflowRun> {
  const template = await api.getTemplateByName(templateName);
  return api.startRun({
    graphTemplateId: template.id,
    name: uniqueName(templateName),
    inputs: { software_project_id: project.id, ...inputs },
  });
}

function running(containers: AgentContainer[]): AgentContainer[] {
  return containers.filter((c) => c.state === "running");
}

// The two reuse tests read one run, started by whichever of them this worker runs first.
let reuseRun: Promise<WorkflowRun> | undefined;

function finishedReuseRun(api: TestApiClient, project: RepoGroupSummary): Promise<WorkflowRun> {
  reuseRun ??= startSessionRun(api, "e2e-session-reuse", project).then((run) =>
    api.waitForRunStatus(run.id, FINISHED, 240_000),
  );
  return reuseRun;
}

test.describe("Warm agent pods", () => {
  test("second node reuses the first node's pod", async ({ api, cloneableProject }) => {
    test.setTimeout(300_000);
    const run = await finishedReuseRun(api, cloneableProject);
    expect(run.status).toBe("completed");

    const [first, second] = await Promise.all([probeOf(api, run, "first"), probeOf(api, run, "second")]);
    expect(first.hostname).not.toBe("");
    expect(second.hostname).toBe(first.hostname);
  });

  test("a node runs as the agent user and cannot read the session loop's environ", async ({
    api,
    cloneableProject,
  }) => {
    test.setTimeout(300_000);
    const run = await finishedReuseRun(api, cloneableProject);
    expect(run.status).toBe("completed");

    for (const label of ["first", "second"]) {
      const probe = await probeOf(api, run, label);
      expect(probe.uid, `${label} node's uid`).toBe("1000");
      expect(probe.pid1Environ, `${label} node reading PID 1's environ`).toBe("unreadable");
    }
  });

  test("no leftovers", async ({ api, cloneableProject }) => {
    test.setTimeout(300_000);
    const run = await finishedReuseRun(api, cloneableProject);
    expect(run.status).toBe("completed");

    const [first, second] = await Promise.all([probeOf(api, run, "first"), probeOf(api, run, "second")]);
    expect(second.hostname, "the second node ran where the first left its traces").toBe(first.hostname);
    expect(first.seen, "a new pod holds no earlier node's traces").toEqual(NO_TRACES);
    // Only the caches outlive a node: git-ignored files in a clone, and ~/.cache.
    expect(second.seen).toEqual({ ...NO_TRACES, ignored: ["first"], cache: ["first"] });
    // The process row finds nothing only because no sleep is left: each probe's lookup saw its own.
    expect(first.processAfter, "first's lookup sees its own sleep").toEqual(["first"]);
    expect(second.processAfter, "second's lookup sees its own sleep, and not first's").toEqual(["second"]);
  });

  test("parallel branches get two pods", async ({ api, cloneableProject }) => {
    test.setTimeout(360_000);
    const started = await startSessionRun(api, "e2e-session-parallel", cloneableProject, { hold: "0" });
    const run = await api.waitForRunStatus(started.id, FINISHED, 300_000);
    expect(run.status).toBe("completed");

    const [start, left, right, join] = await Promise.all(
      ["start", "left", "right", "join"].map((label) => probeOf(api, run, label)),
    );
    const branchPods = [left.hostname, right.hostname];
    expect(left.hostname, "branches running at once never share a pod").not.toBe(right.hostname);
    expect(branchPods, "one branch took the pod start left, so the other launched one").toContain(start.hostname);
    for (const label of ["start", "left", "right", "join"]) {
      expect(
        run.nodeExecutions.filter((ne) => ne.label === label).map((ne) => ne.status),
        `${label} runs exactly once`,
      ).toEqual(["completed"]);
    }
    expect(branchPods, "the join took a pod one of the branches left").toContain(join.hostname);
    expect((await agentContainersForRun(run.id)).map((c) => c.hostname).sort()).toEqual([...branchPods].sort());
  });

  test("an uneven join runs each node once", async ({ api, cloneableProject }) => {
    test.setTimeout(360_000);
    const started = await startSessionRun(api, "e2e-session-uneven", cloneableProject);
    const run = await api.waitForRunStatus(started.id, FINISHED, 300_000);
    expect(run.status).toBe("completed");
    for (const label of ["start", "short", "long_head", "long_tail", "join"]) {
      expect(
        run.nodeExecutions.filter((ne) => ne.label === label).map((ne) => ne.status),
        `${label} runs exactly once`,
      ).toEqual(["completed"]);
    }
  });

  test("idle pod ends", async ({ api, cloneableProject }) => {
    test.setTimeout(240_000);
    const started = await startSessionRun(api, "e2e-session-idle", cloneableProject);
    try {
      await api.waitForNodeStatus(started.id, "hold", ["awaiting_human"], 180_000);
      const probe = await probeOf(api, await api.getRun(started.id), "probe");
      const pod = (await agentContainersForRun(started.id)).find((c) => c.hostname === probe.hostname);
      if (!pod) {
        throw new Error(`no container of run ${started.id} has the probe's hostname ${probe.hostname}`);
      }

      // Waits on the pod's own state. The budget only bounds a pod that never ends: its idle limit, the
      // poll for work it checks the limit after (up to 30 s), and its clean-up and exit on a loaded runner.
      const idleSeconds = (await sessionIdleSeconds(pod.name)) ?? 300;
      const budgetMs = (idleSeconds + 180) * 1000;
      test.setTimeout(test.info().timeout + budgetMs);
      await expect
        .poll(
          async () =>
            (await agentContainersForRun(started.id)).find((c) => c.name === pod.name)?.state ?? "removed",
          { timeout: budgetMs, intervals: [2_000] },
        )
        .not.toBe("running");

      const lines = await sessionLoopLines(pod.name);
      expect(lines).toContain(`session-loop: idle for ${idleSeconds}s; ending the session`);
      // Printed only once the registry moved the session to ended.
      expect(lines).toContain("session-loop: session ended");
      const hold = (await api.getRun(started.id)).nodeExecutions.find((ne) => ne.label === "hold");
      expect(hold?.status, "the pod ended for idling, not because its run finished").toBe("awaiting_human");
    } finally {
      await api.cancelRun(started.id).catch(() => undefined);
    }
  });

  test("the e2e helpers reach a later node on a warm pod, as they reach a first one", async ({
    api,
    cloneableProject,
  }) => {
    test.setTimeout(300_000);
    // One branch runs on the pod start left, the other on a pod launched for it. Neither is released:
    // each stays busy until the cancel, however long the other takes to start.
    const started = await startSessionRun(api, "e2e-session-parallel", cloneableProject, { hold: "release" });
    try {
      const branches = async () =>
        (await api.getRun(started.id)).nodeExecutions.filter((ne) => ne.label === "left" || ne.label === "right");
      await expect
        .poll(async () => (await branches()).filter((ne) => ne.status === "running").length, {
          timeout: 180_000,
          intervals: [2_000],
        })
        .toBe(2);
      const running = await branches();
      const workloads = await Promise.all(running.map((ne) => agentWorkload(started.id, ne.id)));
      expect(new Set(workloads.map((w) => w.jobSecret)).size, "each branch has its own secret").toBe(2);
      expect(new Set(workloads.map((w) => w.container)).size, "each branch has its own pod").toBe(2);
      // The loop logs this only for a node it pulled, so exactly one branch is a later node on start's pod.
      const pulled = await Promise.all(
        running.map(async (ne, i) =>
          (await sessionLoopLines(workloads[i].container)).includes(`session-loop: running node ${ne.id}`),
        ),
      );
      expect(pulled.filter(Boolean), "one branch ran on the pod start left").toHaveLength(1);
    } finally {
      await api.cancelRun(started.id).catch(() => undefined);
    }
  });

  test("a pod's loop acknowledges its first node's secret", async ({ api, cloneableProject }) => {
    test.setTimeout(300_000);
    // first holds its pod until the cancel, so the pod is still there to read.
    const started = await startSessionRun(api, "e2e-session-hold", cloneableProject, {
      first_hold: "release",
      second_hold: "0",
    });
    try {
      const first = await api.waitForNodeStatus(started.id, "first", ["running"], 180_000);
      // Found only once first's own processes run, which the loop starts after the ack.
      const pod = await agentWorkload(started.id, first.id);
      expect(await sessionLoopLines(pod.container)).toContain(`session-loop: acknowledged node ${first.id}`);
    } finally {
      await api.cancelRun(started.id).catch(() => undefined);
    }
  });

  test("cancel ends every session pod", async ({ api, cloneableProject }) => {
    test.setTimeout(300_000);
    // Neither branch is released: both hold their pods until the cancel ends them.
    const started = await startSessionRun(api, "e2e-session-parallel", cloneableProject, { hold: "release" });
    try {
      await expect
        .poll(
          async () => {
            const branches = (await api.getRun(started.id)).nodeExecutions.filter(
              (ne) => (ne.label === "left" || ne.label === "right") && ne.status === "running",
            );
            return branches.length === 2 && running(await agentContainersForRun(started.id)).length === 2;
          },
          { timeout: 180_000, intervals: [2_000] },
        )
        .toBe(true);

      await api.cancelRun(started.id);

      await expect
        .poll(async () => running(await agentContainersForRun(started.id)).map((c) => c.name), {
          timeout: 90_000,
          intervals: [2_000],
        })
        .toEqual([]);
      expect((await api.getRun(started.id)).status).toBe("cancelled");
    } finally {
      await api.cancelRun(started.id).catch(() => undefined);
    }
  });

  test(
    "a run whose warm pod is busy across a Worker restart completes, each node once, on that pod",
    { tag: WORKER_RESTART_TAG },
    async ({ api, cloneableProject }) => {
      test.skip(
        test.info().project.name !== WORKER_RESTART_PROJECT,
        "restarts the Worker every concurrent spec's runs depend on; playwright.config.ts runs it after them",
      );
      // Every wait below gives up with its own error well before the test times out, so the finally
      // still cancels a run whose first node would otherwise hold its pod to the node timeout.
      const firstRunningMs = 180_000;
      const workloadMs = 60_000; // agentWorkload's own deadline
      const finishMs = 240_000;
      test.setTimeout(firstRunningMs + workloadMs + RESTART_WORKER_MAX_MS + finishMs + 120_000);
      const started = await startSessionRun(api, "e2e-session-hold", cloneableProject, {
        first_hold: "release",
        second_hold: "0",
      });
      try {
        const first = await api.waitForNodeStatus(started.id, "first", ["running"], firstRunningMs);
        // Found only once first's own processes run, so the restart lands while the pod is busy with it.
        const pod = await agentWorkload(started.id, first.id);
        await restartWorker(started.id);
        await releaseHeldProbe(pod.container);

        const run = await api.waitForRunStatus(started.id, FINISHED, finishMs);
        expect(run.status).toBe("completed");
        for (const label of ["first", "second"]) {
          expect(
            run.nodeExecutions.filter((ne) => ne.label === label).map((ne) => ne.status),
            `${label} runs exactly once`,
          ).toEqual(["completed"]);
        }
        // The restarted Worker recorded first's finish and handed second to the same pod.
        const [firstProbe, secondProbe] = await Promise.all([probeOf(api, run, "first"), probeOf(api, run, "second")]);
        expect(secondProbe.hostname, "second ran on the pod first held across the restart").toBe(firstProbe.hostname);
      } finally {
        await api.cancelRun(started.id).catch(() => undefined);
      }
    },
  );
});
