// Runs one resumable `claude -p` per repository. state.json, stream-<repo>.jsonl and
// progress.log are read from bash (jq, wc, tail) by the entrypoint: keep their shapes.
import { spawn, execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const KILL_GRACE_MS = 5000;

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

export function createRunner({
  repos, stateDir, claudeBin, maxTurns, model, effort, systemPromptFor, settingsFor, quotaResetAt,
}) {
  mkdirSync(stateDir, { recursive: true });
  const byName = new Map(repos.map((r) => [r.name, r]));
  const state = { repos: {}, active: {} };
  for (const r of repos) state.repos[r.name] = { sessionId: null, calls: [] };
  const chains = new Map();
  const children = new Map(); // repo -> child

  // Atomic: readers (jq) must never see a half-written file.
  const persist = () => {
    const tmp = join(stateDir, `state.json.${process.pid}.tmp`);
    writeFileSync(tmp, JSON.stringify(state, null, 2));
    renameSync(tmp, join(stateDir, 'state.json'));
  };
  const progress = (repo, line) => appendFileSync(join(stateDir, 'progress.log'), `[${repo}] ${line}\n`);
  persist();

  const killGroup = (child, sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      /* already gone */
    }
  };

  async function attempt(repo, instruction, mdl, sessionArgs, signal) {
    const argv = [
      '-p', instruction, '--output-format', 'stream-json', '--verbose',
      '--dangerously-skip-permissions', '--disallowed-tools', 'AskUserQuestion',
      '--max-turns', String(maxTurns),
    ];
    if (mdl) argv.push('--model', mdl);
    if (effort) argv.push('--effort', effort);
    argv.push('--system-prompt', systemPromptFor(repo), '--settings', JSON.stringify(settingsFor(repo)), ...sessionArgs);

    const startedAt = new Date().toISOString();
    const out = { sawInit: false, sessionId: null, result: null, lastText: '', stderr: '' };
    const streamFile = join(stateDir, `stream-${repo.name}.jsonl`);

    const onLine = (line) => {
      if (!line.trim()) return;
      appendFileSync(streamFile, line + '\n');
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
        progress(repo.name, `  ✓ Done: turns=${ev.num_turns ?? '?'} cost=$${ev.total_cost_usd ?? 0}`);
      }
    };

    const exitCode = await new Promise((resolve) => {
      const child = spawn(claudeBin, argv, { cwd: repo.local_path, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let buf = '';
      child.stdout.on('data', (d) => {
        buf += d;
        const parts = buf.split('\n');
        buf = parts.pop();
        parts.forEach(onLine);
      });
      child.stderr.on('data', (d) => {
        out.stderr = (out.stderr + d).slice(-2000);
      });
      const onAbort = () => killGroup(child, 'SIGTERM');
      const done = (code) => {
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
    if (signal?.aborted) {
      isError = true;
      text = `cancelled\n${text}`.trim();
    }
    const call = {
      startedAt, endedAt: new Date().toISOString(), turns: r?.num_turns ?? 0,
      costUsd: r?.total_cost_usd ?? 0, isError, quotaResetAt: null,
    };
    if (isError && r) {
      const reset = await quotaResetAt(text);
      if (typeof reset === 'number') call.quotaResetAt = reset;
    }
    state.repos[repo.name].calls.push(call);
    persist();
    return { out, call, text, isError };
  }

  async function runOne({ repo: name, instruction, model: reqModel }, signal) {
    const repo = byName.get(name);
    if (!repo) {
      return { repo: name, status: 'error', text: `unknown repo: ${name}`, turns: 0, costUsd: 0, sessionId: null };
    }
    const mdl = reqModel ?? model;
    const existing = state.repos[name].sessionId;
    let note;
    let a = await attempt(repo, instruction, mdl, existing ? ['--resume', existing] : ['--session-id', randomUUID()], signal);
    if (existing && !a.out.sawInit && !signal?.aborted) {
      note = `The earlier session could not be resumed; started a fresh one for ${name}.`;
      a = await attempt(repo, instruction, mdl, ['--session-id', randomUUID()], signal);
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

  return {
    ask: (requests, signal) => Promise.all(requests.map((q) => enqueue(q, signal))),
    async stopAll() {
      const live = [...children.values()];
      live.forEach((c) => killGroup(c, 'SIGTERM'));
      const deadline = Date.now() + KILL_GRACE_MS;
      while (children.size && Date.now() < deadline) await sleep(50);
      [...children.values()].forEach((c) => killGroup(c, 'SIGKILL'));
      while (children.size) await sleep(20);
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
