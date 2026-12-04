import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRunner, formatResults, bashQuotaResetAt } from '../../repo-session/runner.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fake-claude.mjs');
const QUOTA_LIB = join(here, '..', '..', 'quota-lib.sh');
let root, stateDir, repos, logFile, leftovers;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repo-session-'));
  stateDir = join(root, 'state');
  logFile = join(root, 'calls.jsonl');
  leftovers = [];
  repos = ['alpha', 'beta'].map((name) => {
    const local_path = join(root, name);
    mkdirSync(local_path);
    return { name, local_path };
  });
  process.env.FAKE_CLAUDE_LOG = logFile;
  process.env.FAKE_CLAUDE_MODE = 'ok';
  for (const k of ['FAKE_CLAUDE_GRANDCHILD', 'FAKE_CLAUDE_OWN_GROUP_CHILD', 'FAKE_CLAUDE_TEXT', 'FAKE_CLAUDE_QUOTA_TEXT', 'FAKE_CLAUDE_PIPE_HOLDER']) {
    delete process.env[k];
  }
});
afterEach(() => {
  for (const pid of leftovers) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  rmSync(root, { recursive: true, force: true });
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

// The limit message as Claude Code prints it, for a reset `ahead` seconds from now: the inverse
// of quota_reset_at's own arithmetic, which reads a wall-clock time against the real clock.
const quotaMessage = (ahead = 3600) => {
  const target = Math.floor(Date.now() / 1000 / 60) * 60 + ahead;
  const hh = Math.floor((target % 86400) / 3600);
  const mm = Math.floor((target % 3600) / 60);
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  const text = `You've hit your session limit · resets ${h12}:${String(mm).padStart(2, '0')}${hh >= 12 ? 'pm' : 'am'} (UTC)`;
  return { text, target };
};

test('quota hit records the reset time the real quota-lib reads from the result', async () => {
  const { text, target } = quotaMessage();
  process.env.FAKE_CLAUDE_MODE = 'quota';
  process.env.FAKE_CLAUDE_QUOTA_TEXT = text;
  const [res] = await mk({ quotaResetAt: bashQuotaResetAt(QUOTA_LIB) }).ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(res.status, 'error');
  assert.equal(res.quotaResetAt, target);
  assert.equal(state().repos.alpha.calls[0].quotaResetAt, target);
});

test("a limit message in the session's own words does not count as a quota hit", async () => {
  process.env.FAKE_CLAUDE_MODE = 'error';
  process.env.FAKE_CLAUDE_TEXT = `The log said: ${quotaMessage().text}`;
  const [res] = await mk({ quotaResetAt: bashQuotaResetAt(QUOTA_LIB) }).ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(res.status, 'error');
  assert.match(res.text, /hit your session limit/);
  assert.equal(res.quotaResetAt, undefined);
  assert.equal(state().repos.alpha.calls[0].quotaResetAt, null);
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
  assert.match(a.text, /^cancelled/);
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
  const orphan = spawn(FAKE, [], { detached: true, stdio: 'ignore', env: { ...process.env, FAKE_CLAUDE_MODE: 'sleep:60' } });
  leftovers.push(orphan.pid);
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

test('a saved pid of a live non-claude leader is never signalled', async () => {
  const other = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
  leftovers.push(other.pid);
  // Stands in for /proc: the leader is alive and its command line names no claude.
  const proc = join(root, 'proc');
  mkdirSync(join(proc, String(other.pid)), { recursive: true });
  writeFileSync(join(proc, String(other.pid), 'cmdline'), 'sleep\u000060\u0000');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(join(stateDir, 'state.json'), JSON.stringify({ repos: {}, active: { beta: other.pid } }));
  const [res] = await mk({ procRoot: proc }).ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(res.status, 'ok');
  assert.ok(alive(other.pid), 'the non-claude group was signalled');
  assert.deepEqual(state().active, {});
});

test("a runner that leads its own group never signals it, though state.json names it", async () => {
  // A test worker leads no group, so the runner runs in a child that does.
  const RUNNER = join(here, '..', '..', 'repo-session', 'runner.mjs');
  const script = `
    import { writeFileSync, mkdirSync } from 'node:fs';
    import { createRunner } from ${JSON.stringify(RUNNER)};
    const [stateDir, repoDir, claudeBin] = process.argv.slice(1);
    mkdirSync(stateDir, { recursive: true });
    writeFileSync(stateDir + '/state.json', JSON.stringify({ repos: {}, active: { alpha: process.pid } }));
    const r = createRunner({
      repos: [{ name: 'alpha', local_path: repoDir }], stateDir, claudeBin, maxTurns: 1,
      systemPromptFor: () => '', settingsFor: () => ({}), quotaResetAt: async () => null,
    });
    const [res] = await r.ask([{ repo: 'alpha', instruction: 'x' }]);
    console.log('survived ' + res.status);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, stateDir, repos[0].local_path, FAKE], {
    detached: true, stdio: ['ignore', 'pipe', 'ignore'],
  });
  leftovers.push(child.pid);
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  const [code, signal] = await new Promise((r) => child.on('exit', (c, s) => r([c, s])));
  assert.equal(signal, null, 'the runner signalled its own group');
  assert.equal(code, 0);
  assert.match(out, /survived ok/);
});

test('multibyte characters split across pipe reads survive', async () => {
  process.env.FAKE_CLAUDE_MODE = 'utf8-split';
  await mk().ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.match(readFileSync(join(stateDir, 'progress.log'), 'utf8'), /\[alpha\]   → Bash echo → é/);
  assert.match(readFileSync(join(stateDir, 'stream-alpha.jsonl'), 'utf8'), /echo → é/);
});

test('a forced stop also kills a job the session runs in a group of its own', async () => {
  process.env.FAKE_CLAUDE_MODE = 'stubborn:30';
  process.env.FAKE_CLAUDE_OWN_GROUP_CHILD = '1';
  const ac = new AbortController();
  const p = mk().ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  const jobs = () => (existsSync(logFile + '.own') ? readFileSync(logFile + '.own', 'utf8').trim().split('\n').map(Number) : []);
  await waitFor(() => jobs().length === 1 && state().active.alpha);
  const [job] = jobs();
  leftovers.push(job);
  ac.abort();
  await p;
  await waitFor(() => !alive(job));
});

test('stopAll waits for a kill an abort started', async () => {
  // The session exits on SIGTERM and leaves the runner's list; its group lives on in a
  // grandchild that ignores SIGTERM, so only the abort's pending escalation can end it.
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  process.env.FAKE_CLAUDE_GRANDCHILD = 'stubborn';
  const r = mk();
  const ac = new AbortController();
  const p = r.ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  await waitFor(() => existsSync(logFile + '.gc.ready') && state().active.alpha);
  const [gc] = grandchildren();
  leftovers.push(gc);
  ac.abort();
  await waitFor(() => !state().active.alpha);
  await r.stopAll();
  // A killed process lingers briefly until it is reaped; the escalation itself is 5 s away.
  await waitFor(() => !alive(gc), 1000);
  await p;
});

test("stopAll returns even when a child's pipes never close", async () => {
  process.env.FAKE_CLAUDE_MODE = 'sleep:30';
  process.env.FAKE_CLAUDE_PIPE_HOLDER = '1';
  try {
    const r = mk();
    r.ask([{ repo: 'alpha', instruction: 'x' }]);
    await waitFor(() => existsSync(logFile + '.holder') && readFileSync(logFile + '.holder', 'utf8').trim() !== '');
    leftovers.push(Number(readFileSync(logFile + '.holder', 'utf8').trim()));
    const t = Date.now();
    await r.stopAll();
    assert.ok(Date.now() - t < 8000, `took ${Date.now() - t}ms`);
  } finally {
    delete process.env.FAKE_CLAUDE_PIPE_HOLDER;
  }
});

test('a call records its cost when the result arrives, before the process exits', async () => {
  process.env.FAKE_CLAUDE_MODE = 'result-then-sleep:30';
  const ac = new AbortController();
  const p = mk().ask([{ repo: 'alpha', instruction: 'x' }], ac.signal);
  await waitFor(() => existsSync(join(stateDir, 'state.json')) && state().repos.alpha.calls[0]?.costUsd === 0.37);
  const [call] = state().repos.alpha.calls;
  assert.ok(state().active.alpha, 'the call is still running');
  assert.equal(call.turns, 3);
  assert.equal(call.endedAt, null);
  ac.abort();
  await p;
  assert.ok(state().repos.alpha.calls[0].endedAt);
});

test('a fresh session that also fails to start is not reported as started', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'one' }]);
  process.env.FAKE_CLAUDE_MODE = 'no-session-ever';
  const [res] = await r.ask([{ repo: 'alpha', instruction: 'two' }]);
  assert.equal(res.status, 'error');
  assert.match(res.note, /did not start either/);
  assert.doesNotMatch(res.note, /started a fresh one/);
});

test('a multi-line Bash command stays on one progress line under its repo', async () => {
  process.env.FAKE_CLAUDE_MODE = 'multiline';
  await mk().ask([{ repo: 'alpha', instruction: 'x' }]);
  const lines = readFileSync(join(stateDir, 'progress.log'), 'utf8').trim().split('\n');
  assert.ok(lines.every((l) => l.startsWith('[alpha] ')), lines.join('|'));
  assert.ok(lines.includes('[alpha]   → Bash cd sub && npm test'), lines.join('|'));
});

test("one repo's failure comes back as its own error, with the other repos' answers", async () => {
  const r = mk({ settingsFor: (repo) => {
    if (repo.name === 'beta') throw new Error('no settings for beta');
    return {};
  } });
  const [a, b] = await r.ask([{ repo: 'alpha', instruction: 'x' }, { repo: 'beta', instruction: 'y' }]);
  assert.equal(a.status, 'ok');
  assert.equal(a.text, 'all done');
  assert.equal(b.status, 'error');
  assert.match(b.text, /no settings for beta/);
});

test('a state dir that stops taking writes does not crash a call', async () => {
  const r = mk();
  await r.ask([{ repo: 'alpha', instruction: 'one' }]);
  // A directory where the stream file goes makes every append to it throw.
  rmSync(join(stateDir, 'stream-alpha.jsonl'));
  mkdirSync(join(stateDir, 'stream-alpha.jsonl'));
  const [res] = await r.ask([{ repo: 'alpha', instruction: 'two' }]);
  assert.equal(res.status, 'ok');
  assert.equal(res.text, 'all done');
});

test('the child gets the env the runner was given', async () => {
  await mk({ env: { ...process.env, MAX_MCP_OUTPUT_TOKENS: '123' } }).ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.equal(calls()[0].env.MAX_MCP_OUTPUT_TOKENS, '123');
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

test('bashQuotaResetAt runs quota_reset_at from the lib, never the text', async () => {
  const lib = join(root, 'lib.sh');
  const never = join(root, 'never');
  writeFileSync(lib, 'quota_reset_at() { case "$1" in *limit*) echo 1800000000; return 0;; *) return 1;; esac; }\n');
  const f = bashQuotaResetAt(lib);
  assert.equal(await f(`hit your limit $(touch ${never}) \`touch ${never}\``), 1800000000);
  assert.equal(await f('fine'), null);
  assert.equal(existsSync(never), false);
});
