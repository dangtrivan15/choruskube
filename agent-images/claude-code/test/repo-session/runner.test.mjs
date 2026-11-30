import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, existsSync, realpathSync } from 'node:fs';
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
  const text = 'a "b" $(c) `d`\nline2';
  await mk().ask([{ repo: 'alpha', instruction: text }]);
  assert.equal(arg(calls()[0].argv, '-p'), text);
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

test('abort kills the child group', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  const ac = new AbortController();
  const p = mk().ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  await new Promise((r) => setTimeout(r, 500));
  const pid = state().active.alpha;
  assert.ok(pid);
  ac.abort();
  const [res] = await p;
  assert.equal(res.status, 'error');
  assert.throws(() => process.kill(pid, 0));
  assert.deepEqual(state().active, {});
});

test('stopAll kills active children', async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  const r = mk();
  const p = r.ask([{ repo: 'alpha', instruction: 'x' }]);
  await new Promise((res) => setTimeout(res, 500));
  const pid = state().active.alpha;
  await r.stopAll();
  await p;
  assert.throws(() => process.kill(pid, 0));
  assert.deepEqual(state().active, {});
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
