// Runs one resumable `claude -p` per repository. state.json, stream-<repo>.jsonl and
// progress.log are read from bash (jq, wc, tail) by the entrypoint: keep their shapes.
import { spawn, execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const KILL_GRACE_MS = 5000;
// A descendant that outlived the kill can hold a child's pipes open, so its close may never come.
const CLOSE_WAIT_MS = 2000;

function toolLine(block) {
  const i = block.input ?? {};
  switch (block.name) {
    case 'Read':
    case 'Edit':
    case 'Write':
      return `  → ${block.name} ${i.file_path ?? ''}`;
    case 'Bash':
      return `  → Bash ${(i.command ?? i.description ?? '').slice(0, 80)}`;
    case 'Glob':
    case 'Grep':
      return `  → ${block.name} ${i.pattern ?? ''}`;
    default:
      return `  → ${block.name}`;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One { pid, ppid, pgid } per process: /proc where it exists (the image has no ps), else ps.
function processTable() {
  let pids;
  try {
    pids = readdirSync('/proc').filter((d) => /^\d+$/.test(d));
  } catch {
    try {
      return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,pgid='], { encoding: 'utf8' })
        .trim()
        .split('\n')
        .map((l) => l.trim().split(/\s+/).map(Number))
        .map(([pid, ppid, pgid]) => ({ pid, ppid, pgid }));
    } catch {
      return [];
    }
  }
  return pids.flatMap((d) => {
    try {
      // The name field may hold spaces and parens, so fields count from the last ')'.
      const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return [{ pid: Number(d), ppid: Number(f[1]), pgid: Number(f[2]) }];
    } catch {
      return []; // exited while being read
    }
  });
}

// Every member of the group and every process below one, whatever its group: Claude Code
// runs each Bash job in a group of its own, which a signal to the session's group misses.
function groupTree(pgid) {
  const table = processTable();
  const kids = new Map();
  for (const p of table) {
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  const seen = new Set();
  const stack = table.filter((p) => p.pgid === pgid).map((p) => p.pid);
  while (stack.length) {
    const pid = stack.pop();
    if (seen.has(pid)) continue;
    seen.add(pid);
    stack.push(...(kids.get(pid) ?? []));
  }
  seen.delete(process.pid);
  return [...seen];
}

export function createRunner({
  repos, stateDir, claudeBin, maxTurns, model, effort, systemPromptFor, settingsFor, quotaResetAt,
  env = process.env, procRoot = '/proc',
}) {
  mkdirSync(stateDir, { recursive: true });
  const byName = new Map(repos.map((r) => [r.name, r]));
  const state = { repos: {}, active: {} };
  let prior = {};
  try {
    prior = JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
  } catch {
    /* missing or corrupt: start empty */
  }
  for (const r of repos) {
    const p = prior?.repos?.[r.name];
    state.repos[r.name] = {
      sessionId: typeof p?.sessionId === 'string' ? p.sessionId : null,
      calls: Array.isArray(p?.calls) ? p.calls : [],
    };
  }
  let stopping = false;
  const chains = new Map();
  const children = new Map(); // repo -> child
  const kills = new Set(); // terminations still running

  // A failed write (a full disk, say) must not crash the server mid-call and orphan every
  // session: the call goes on, and the failure goes to stderr.
  const safely = (what, fn) => {
    try {
      fn();
    } catch (e) {
      process.stderr.write(`repo-session: ${what}: ${e?.message ?? e}\n`);
    }
  };
  // Atomic: readers (jq) must never see a half-written file.
  const persist = () =>
    safely('state.json', () => {
      const tmp = join(stateDir, `state.json.${process.pid}.tmp`);
      writeFileSync(tmp, JSON.stringify(state, null, 2));
      renameSync(tmp, join(stateDir, 'state.json'));
    });
  // One line per entry: a multi-line command would leave later lines without the prefix.
  const progress = (repo, line) =>
    safely('progress.log', () =>
      appendFileSync(join(stateDir, 'progress.log'), `[${repo}] ${line.replace(/\s*\n\s*/g, ' ')}\n`));
  const signalGroup = (pid, sig) => {
    try {
      process.kill(-pid, sig);
      return true;
    } catch {
      return false; // ESRCH: group already gone
    }
  };

  // Targets the group, not the leader: members can outlive the leader, so the
  // SIGKILL escalation must not depend on the child still being tracked.
  async function terminateGroup(pid) {
    if (!signalGroup(pid, 'SIGTERM')) return;
    const deadline = Date.now() + KILL_GRACE_MS;
    while (Date.now() < deadline) {
      await sleep(50);
      if (!signalGroup(pid, 0)) return;
    }
    // Listed before the kill: once the leader dies, its Bash jobs move to init, out of reach.
    const tree = groupTree(pid);
    signalGroup(pid, 'SIGKILL');
    for (const p of tree) {
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
  const terminate = (pid) => {
    const k = terminateGroup(pid).finally(() => kills.delete(k));
    kills.add(k);
    return k;
  };

  // A saved pid can be stale or wrong: never signal this process, its parent or its group, and
  // where /proc shows the group's leader alive, only a leader that is a claude.
  const ownPgid = processTable().find((p) => p.pid === process.pid)?.pgid;
  const isOrphanSession = (n) => {
    if (!Number.isInteger(n) || n <= 1 || n === process.pid || n === process.ppid || n === ownPgid) return false;
    let cmdline;
    try {
      cmdline = readFileSync(join(procRoot, String(n), 'cmdline'), 'utf8');
    } catch {
      return true; // leader gone (or no /proc): a group with that id can only be the old one
    }
    return cmdline.includes(basename(claudeBin));
  };
  // Groups left by a dead predecessor runner; ask() waits for them to go.
  const orphans = Object.values(prior?.active ?? {}).filter(isOrphanSession);
  const ready = Promise.all(orphans.map(terminate)).then(persist);

  async function attempt(repo, instruction, mdl, sessionArgs, signal) {
    const argv = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--dangerously-skip-permissions', '--disallowed-tools', 'AskUserQuestion',
      '--max-turns', String(maxTurns),
    ];
    if (mdl) argv.push('--model', mdl);
    if (effort) argv.push('--effort', effort);
    argv.push('--system-prompt', systemPromptFor(repo), '--settings', JSON.stringify(settingsFor(repo)), ...sessionArgs, '--', instruction);

    const out = { sawInit: false, sessionId: null, result: null, lastText: '', stderr: '' };
    const streamFile = join(stateDir, `stream-${repo.name}.jsonl`);
    // Recorded at the start and filled as events arrive, so a runner that dies mid-call
    // still leaves the call, and its cost once the result came, in state.json.
    const call = {
      startedAt: new Date().toISOString(), endedAt: null, turns: 0, costUsd: 0, isError: null, quotaResetAt: null,
    };
    state.repos[repo.name].calls.push(call);
    persist();

    const onLine = (line) => {
      if (!line.trim()) return;
      safely(`stream-${repo.name}.jsonl`, () => appendFileSync(streamFile, line + '\n'));
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        return;
      }
      if (ev.type === 'system' && ev.subtype === 'init') {
        out.sawInit = true;
        out.sessionId = ev.session_id ?? null;
        state.repos[repo.name].sessionId = out.sessionId;
        persist();
      } else if (ev.type === 'assistant') {
        const content = ev.message?.content ?? [];
        for (const b of content) if (b.type === 'tool_use') progress(repo.name, toolLine(b));
        const texts = content.filter((b) => b.type === 'text').map((b) => b.text);
        if (texts.length) out.lastText = texts.join('\n');
      } else if (ev.type === 'result') {
        out.result = ev;
        call.turns = ev.num_turns ?? 0;
        call.costUsd = ev.total_cost_usd ?? 0;
        persist();
        progress(repo.name, `  ✓ Done: turns=${ev.num_turns ?? '?'} cost=$${ev.total_cost_usd ?? 0}`);
      }
    };

    const exitCode = await new Promise((resolve) => {
      const child = spawn(claudeBin, argv, { cwd: repo.local_path, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
      let buf = '';
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        buf += d;
        const parts = buf.split('\n');
        buf = parts.pop();
        parts.forEach(onLine);
      });
      child.stderr.on('data', (d) => {
        out.stderr = (out.stderr + d).slice(-2000);
      });
      const onAbort = () => void terminate(child.pid);
      let finished = false;
      const done = (code) => {
        if (finished) return;
        finished = true;
        signal?.removeEventListener('abort', onAbort);
        if (buf) onLine(buf);
        children.delete(repo.name);
        delete state.active[repo.name];
        persist();
        resolve(code);
      };
      child.on('error', (e) => {
        out.stderr += String(e.message);
        done(-1);
      });
      child.on('close', (code) => done(code ?? -1));
      if (child.pid) {
        children.set(repo.name, child);
        state.active[repo.name] = child.pid;
        persist();
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
      }
    });

    const r = out.result;
    let isError = !r || r.is_error === true;
    let text;
    if (!r) text = (out.stderr || `claude exited with status ${exitCode}`).trim();
    else if (r.is_error === true) {
      const errs = (r.errors ?? []).join('; ');
      text = [r.result, errs, out.lastText].filter(Boolean).join('\n').trim();
    } else text = r.result ?? '';
    if (signal?.aborted || stopping) {
      isError = true;
      text = `cancelled\n${text}`.trim();
    }
    call.endedAt = new Date().toISOString();
    call.isError = isError;
    // The entrypoint reads the root's quota from its result alone; the same text here keeps a
    // session's own words, such as a quoted limit message, from parking the node.
    if (isError && r) {
      const reset = await quotaResetAt(typeof r.result === 'string' ? r.result : '');
      if (typeof reset === 'number') call.quotaResetAt = reset;
    }
    persist();
    return { out, call, text, isError };
  }

  async function runOne({ repo: name, instruction, model: reqModel }, signal) {
    const repo = byName.get(name);
    if (!repo) {
      return { repo: name, status: 'error', text: `unknown repo: ${name}`, turns: 0, costUsd: 0, sessionId: null };
    }
    const cancelled = () => stopping || signal?.aborted;
    const cancelResult = () => ({
      repo: name, status: 'error', text: 'cancelled', turns: 0, costUsd: 0, sessionId: state.repos[name].sessionId,
    });
    await ready;
    if (cancelled()) return cancelResult();
    const mdl = reqModel ?? model;
    const existing = state.repos[name].sessionId;
    let note;
    let a = await attempt(repo, instruction, mdl, existing ? ['--resume', existing] : ['--session-id', randomUUID()], signal);
    if (existing && !a.out.sawInit && !cancelled()) {
      a = await attempt(repo, instruction, mdl, ['--session-id', randomUUID()], signal);
      note = a.out.sawInit
        ? `The earlier session could not be resumed; started a fresh one for ${name}.`
        : `The earlier session could not be resumed, and a fresh one for ${name} did not start either.`;
    }
    const res = {
      repo: name, status: a.isError ? 'error' : 'ok', text: a.text, turns: a.call.turns,
      costUsd: a.call.costUsd, sessionId: state.repos[name].sessionId,
    };
    if (note) res.note = note;
    if (a.call.quotaResetAt != null) res.quotaResetAt = a.call.quotaResetAt;
    return res;
  }

  // A busy repo queues behind its own chain; the catch keeps one failure from poisoning it.
  const enqueue = (req, signal) => {
    const prev = chains.get(req.repo) ?? Promise.resolve();
    const next = prev.then(() => runOne(req, signal));
    chains.set(req.repo, next.catch(() => {}));
    return next;
  };
  // One repo's failure becomes that repo's error result, not the loss of every other answer.
  const failed = (name, e) => ({
    repo: name, status: 'error', text: `ask_repos failed for ${name}: ${String(e?.message ?? e).split('\n')[0]}`,
    turns: 0, costUsd: 0, sessionId: state.repos[name]?.sessionId ?? null,
  });

  return {
    ask: (requests, signal) => Promise.all(requests.map((q) => enqueue(q, signal).catch((e) => failed(q.repo, e)))),
    async stopAll() {
      stopping = true;
      await ready;
      for (const c of children.values()) terminate(c.pid);
      // Kills an abort started are awaited too: the process exits once this returns.
      while (kills.size) await Promise.all([...kills]);
      const end = Date.now() + CLOSE_WAIT_MS;
      while (children.size && Date.now() < end) await sleep(20);
      state.active = {};
      persist();
    },
  };
}

export function formatResults(results) {
  return results
    .map((r) => {
      const head = `## ${r.repo} — ${r.status} (turns ${r.turns}, $${Number(r.costUsd).toFixed(2)})`;
      return [head, r.text, r.note].filter((s) => s !== undefined && s !== '').join('\n');
    })
    .join('\n\n');
}

export function bashQuotaResetAt(quotaLibPath) {
  return (text) =>
    new Promise((resolve) => {
      execFile('bash', ['-c', 'source "$1"; quota_reset_at "$2"', '_', quotaLibPath, text], (err, stdout) => {
        const n = err ? NaN : Number(String(stdout).trim());
        resolve(Number.isFinite(n) && String(stdout).trim() !== '' ? n : null);
      });
    });
}
