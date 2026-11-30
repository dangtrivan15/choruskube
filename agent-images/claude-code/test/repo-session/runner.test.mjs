import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner, formatResults, bashQuotaResetAt } from '../../repo-session/runner.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fake-claude.mjs');
let root, stateDir, repos, logFile;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repo-session-'));
  stateDir = join(root, 'state');
  logFile = join(root, 'calls.jsonl');
  repos = ['alpha', 'beta'].map((name) => {
    const local_path = join(root, name);
    mkdirSync(local_path);
    return { name, local_path };
  });
  process.env.FAKE_CLAUDE_LOG = logFile;
  process.env.FAKE_CLAUDE_MODE = 'ok';
  delete process.env.FAKE_CLAUDE_GRANDCHILD;
});

const mk = (extra = {}) =>
  createRunner({
    repos,
    stateDir,
    claudeBin: FAKE,
    maxTurns: 7,
    model: 'sonnet',
    effort: 'high',
    systemPromptFor: (r) => `sys for ${r.name}`,
    settingsFor: () => ({ env: { X: '1' } }),
    quotaResetAt: async () => null,
    ...extra,
  });
const calls = () =>
  existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const state = () => JSON.parse(readFileSync(join(stateDir, 'state.json'), 'utf8'));
const arg = (argv, n) => argv[argv.indexOf(n) + 1];

test('first call creates a session and a later call resumes it', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'one' }]);
  await r.ask([{ repo: 'alpha', instruction: 'two' }]);
  const [a, b] = calls();
  const id = arg(a.argv, '--session-id');
  assert.ok(id);
  assert.equal(arg(b.argv, '--resume'), id);
  assert.equal(b.argv.includes('--session-id'), false);
  assert.equal(state().repos.alpha.sessionId, id);
  assert.equal(state().repos.alpha.calls.length, 2);
  assert.deepEqual(state().active, {});
});

test('child runs in the repo root with the given system prompt and settings', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'go' }]);
  const { argv, cwd } = calls()[0];
  assert.equal(realpathSync(cwd), realpathSync(repos[0].local_path));
  assert.equal(arg(argv, '--system-prompt'), 'sys for alpha');
  assert.deepEqual(JSON.parse(arg(argv, '--settings')), { env: { X: '1' } });
  assert.equal(arg(argv, '--max-turns'), '7');
  assert.equal(arg(argv, '--model'), 'sonnet');
  assert.equal(arg(argv, '--effort'), 'high');
  assert.equal(arg(argv, '--disallowed-tools'), 'AskUserQuestion');
  assert.ok(argv.includes('--dangerously-skip-permissions'));
});

test('per-request model overrides the default', async () => {
  await mk().ask([{ repo: 'alpha', instruction: 'go', model: 'opus' }]);
  assert.equal(arg(calls()[0].argv, '--model'), 'opus');
});

test('instruction reaches claude verbatim', async () => {
  const text = '- a "b" $(c) `d`\nline2';
  await mk().ask([{ repo: 'alpha', instruction: text }]);
  const { argv } = calls()[0];
  assert.equal(argv[argv.indexOf('--') + 1], text);
  assert.equal(argv.at(-1), text);
  assert.equal(argv[argv.indexOf('-p') + 1], '--output-format');
});

test('result carries text, turns, cost and writes stream + progress files', async () => {
  const [res] = await mk().ask([{ repo: 'alpha', instruction: 'go' }]);
  assert.equal(res.status, 'ok');
  assert.equal(res.text, 'all done');
  assert.equal(res.turns, 3);
  assert.equal(res.costUsd, 0.37);
  const stream = readFileSync(join(stateDir, 'stream-alpha.jsonl'), 'utf8').trim().split('\n');
  assert.equal(stream.length, 3);
  const progress = readFileSync(join(stateDir, 'progress.log'), 'utf8');
  assert.match(progress, /\[alpha\]   → Bash ls -la/);
  assert.match(progress, /\[alpha\]   ✓ Done: turns=3 cost=\$0.37/);
});

test('two repos run in parallel', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:2';
  const t = Date.now();
  await mk().ask([
    { repo: 'alpha', instruction: 'x' },
    { repo: 'beta', instruction: 'y' },
  ]);
  assert.ok(Date.now() - t < 3500, `took ${Date.now() - t}ms`);
});

test('two calls to the same repo serialize', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:1';
  const r = mk();
  const t = Date.now();
  await Promise.all([r.ask([{ repo: 'alpha', instruction: 'x' }]), r.ask([{ repo: 'alpha', instruction: 'y' }])]);
  const [a, b] = calls();
  assert.ok(b.t - a.t >= 1000, `gap ${b.t - a.t}ms`);
  assert.ok(Date.now() - t >= 2000);
});

test('resume of a missing session falls back to one fresh session', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'one' }]);
  const old = state().repos.alpha.sessionId;
  process.env.FAKE_CLAUDE_MODE = 'no-session';
  const [res] = await r.ask([{ repo: 'alpha', instruction: 'two' }]);
  assert.equal(res.status, 'ok');
  assert.match(res.note, /could not be resumed/);
  assert.equal(calls().length, 3);
  const last = calls()[2];
  assert.ok(arg(last.argv, '--session-id'));
  assert.notEqual(res.sessionId, old);
  assert.equal(state().repos.alpha.sessionId, res.sessionId);
});

test('error result keeps errors and last assistant text', async () => {
  process.env.FAKE_CLAUDE_MODE = 'error';
  const [res] = await mk().ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(res.status, 'error');
  assert.match(res.text, /boom; bang/);
  assert.match(res.text, /partial work/);
  assert.equal(state().repos.alpha.calls[0].isError, true);
});

test('quota hit records the reset time', async () => {
  process.env.FAKE_CLAUDE_MODE = 'quota';
  const [res] = await mk({ quotaResetAt: async () => 1800000000 }).ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(res.status, 'error');
  assert.equal(res.quotaResetAt, 1800000000);
  assert.equal(state().repos.alpha.calls[0].quotaResetAt, 1800000000);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const grandchildren = () =>
  existsSync(logFile + '.gc') ? readFileSync(logFile + '.gc', 'utf8').trim().split('\n').map(Number) : [];
const waitFor = async (cond, ms = 3000) => {
  const t = Date.now();
  while (!cond() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 25));
  assert.ok(cond(), 'condition not met in time');
};

test('abort kills the child group, grandchild included', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  process.env.FAKE_CLAUDE_GRANDCHILD = '1';
  const ac = new AbortController();
  const t = Date.now();
  const p = mk().ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  await waitFor(() => grandchildren().length === 1 && state().active.alpha);
  const pid = state().active.alpha;
  const [gc] = grandchildren();
  assert.ok(alive(gc));
  ac.abort();
  const [res] = await p;
  assert.equal(res.status, 'error');
  assert.ok(Date.now() - t < 6000, `took ${Date.now() - t}ms`);
  await waitFor(() => !alive(gc));
  assert.equal(alive(pid), false);
  assert.deepEqual(state().active, {});
});

test('abort escalates to SIGKILL on a child that ignores SIGTERM', async () => {
  process.env.FAKE_CLAUDE_MODE = 'stubborn:30';
  process.env.FAKE_CLAUDE_GRANDCHILD = '1';
  const ac = new AbortController();
  const p = mk().ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  await waitFor(() => grandchildren().length === 1 && state().active.alpha);
  const [gc] = grandchildren();
  const t = Date.now();
  ac.abort();
  await p;
  const took = Date.now() - t;
  assert.ok(took >= 4500 && took < 7000, `took ${took}ms`);
  await waitFor(() => !alive(gc));
});

test('stopAll kills active children and the runner stops spawning', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  process.env.FAKE_CLAUDE_GRANDCHILD = '1';
  const r = mk();
  const t = Date.now();
  const p1 = r.ask([{ repo: 'alpha', instruction: 'x' }]);
  const p2 = r.ask([{ repo: 'alpha', instruction: 'queued' }]);
  await waitFor(() => grandchildren().length === 1 && state().active.alpha);
  const pid = state().active.alpha;
  const [gc] = grandchildren();
  await r.stopAll();
  const [a] = await p1;
  const [b] = await p2;
  assert.ok(Date.now() - t < 3000, `took ${Date.now() - t}ms`);
  assert.equal(alive(pid), false);
  assert.equal(alive(gc), false);
  assert.equal(calls().length, 1);
  assert.equal(b.text, 'cancelled');
  assert.equal(a.status, 'error');
  assert.deepEqual(state().active, {});
});

test('stopAll during a resume does not replace the session with a fallback one', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'one' }]);
  const id = state().repos.alpha.sessionId;
  process.env.FAKE_CLAUDE_MODE = 'hang-noinit';
  const p = r.ask([{ repo: 'alpha', instruction: 'two' }]);
  await waitFor(() => calls().length === 2);
  await r.stopAll();
  await p;
  assert.equal(calls().length, 2);
  assert.equal(state().repos.alpha.sessionId, id);
});

test('a request aborted while queued never spawns', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:1';
  const r = mk();
  const ac = new AbortController();
  const p1 = r.ask([{ repo: 'alpha', instruction: 'x' }]);
  const p2 = r.ask([{ repo: 'alpha', instruction: 'y' }], ac.signal);
  ac.abort();
  const [b] = await p2;
  await p1;
  assert.equal(b.text, 'cancelled');
  assert.equal(calls().length, 1);
});

test('a second runner on the same stateDir resumes the session the first one established', async () => {
  await mk().ask([{ repo: 'alpha', instruction: 'one' }]);
  const id = arg(calls()[0].argv, '--session-id');
  const [res] = await mk().ask([{ repo: 'alpha', instruction: 'two' }]);
  assert.equal(arg(calls()[1].argv, '--resume'), id);
  assert.equal(res.note, undefined);
  assert.equal(state().repos.alpha.calls.length, 2);
});

test('a corrupt state.json starts empty without throwing', async () => {
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'state.json'), '{not json');
  const [res] = await mk().ask([{ repo: 'alpha', instruction: 'one' }]);
  assert.equal(res.status, 'ok');
  assert.equal(state().repos.alpha.calls.length, 1);
});

test('a leftover active group from a dead runner is killed at start', async () => {
  const orphan = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    join(stateDir, 'state.json'),
    JSON.stringify({ repos: { alpha: { sessionId: 'old', calls: [] } }, active: { alpha: orphan.pid } }),
  );
  const r = mk();
  await r.ask([{ repo: 'beta', instruction: 'x' }]);
  await waitFor(() => !alive(orphan.pid));
  assert.deepEqual(state().active, {});
  assert.equal(state().repos.alpha.sessionId, 'old');
});

test('multibyte characters split across pipe reads survive', async () => {
  process.env.FAKE_CLAUDE_MODE = 'utf8-split';
  await mk().ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.match(readFileSync(join(stateDir, 'progress.log'), 'utf8'), /\[alpha\]   → Bash echo → é/);
  assert.match(readFileSync(join(stateDir, 'stream-alpha.jsonl'), 'utf8'), /echo → é/);
});

test('unknown repo yields an error result', async () => {
  const [res] = await mk().ask([{ repo: 'nope', instruction: 'x' }]);
  assert.equal(res.status, 'error');
  assert.match(res.text, /unknown repo/);
});

test('formatResults renders one block per repo', () => {
  const out = formatResults([
    { repo: 'alpha', status: 'ok', text: 'fine', turns: 3, costUsd: 0.5, sessionId: 's' },
    { repo: 'beta', status: 'error', text: 'bad', turns: 1, costUsd: 0.1, sessionId: 't', note: 'fresh session' },
  ]);
  assert.match(out, /## alpha — ok \(turns 3, \$0\.50\)\nfine/);
  assert.match(out, /## beta — error \(turns 1, \$0\.10\)\nbad\nfresh session/);
});

test('bashQuotaResetAt runs quota_reset_at from the lib', async () => {
  const lib = join(root, 'lib.sh');
  const { writeFileSync } = await import('node:fs');
  writeFileSync(lib, 'quota_reset_at() { case "$1" in *limit*) echo 1800000000; return 0;; *) return 1;; esac; }\n');
  const f = bashQuotaResetAt(lib);
  assert.equal(await f('hit your limit $(touch /tmp/never)'), 1800000000);
  assert.equal(await f('fine'), null);
});
