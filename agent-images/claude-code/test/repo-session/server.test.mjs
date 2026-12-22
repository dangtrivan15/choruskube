import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const FAKE = join(here, 'fake-claude.mjs');
const SERVER = join(here, '..', '..', 'repo-session', 'server.mjs');
let root, stateDir, logFile, procs;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'repo-server-'));
  stateDir = join(root, 'state');
  logFile = join(root, 'calls.jsonl');
  procs = [];
  const repos = ['alpha', 'beta'].map((name) => {
    const local_path = join(root, name);
    mkdirSync(local_path);
    return { name, local_path };
  });
  writeFileSync(join(root, 'config.json'), JSON.stringify({ repos }));
  writeFileSync(join(root, 'sys.md'), 'You work in {{REPO}} only.');
});
afterEach(() => {
  for (const p of procs) p.kill('SIGKILL');
  for (const pid of calls().map((l) => l.pid)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
  rmSync(root, { recursive: true, force: true });
});

// The pod's token never reaches an MCP server, so the tests' own copy is dropped too. JOB_SECRET
// is the server's own stand-in unless a test sets it, or drops it with null.
function childEnv(mode, extraEnv) {
  const env = { ...process.env, FAKE_CLAUDE_LOG: logFile, FAKE_CLAUDE_MODE: mode, JOB_SECRET: 'js-default', ...extraEnv };
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.ANTHROPIC_BASE_URL;
  if (env.JOB_SECRET === null) delete env.JOB_SECRET;
  return env;
}

// A later --anthropic-base-url in extraArgs replaces this one.
const BASE_ARGS = () => [SERVER, '--config', join(root, 'config.json'), '--state-dir', stateDir, '--max-turns', '5',
  '--system-prompt-file', join(root, 'sys.md'), '--claude-bin', FAKE, '--anthropic-base-url', 'http://w/default'];

// Minimal newline-delimited JSON-RPC client over the server's stdio.
function start(mode = 'ok', extraEnv = {}, extraArgs = []) {
  const child = spawn(
    process.execPath,
    [...BASE_ARGS(), '--deep-model', 'opus', '--fast-model', 'sonnet', ...extraArgs],
    { env: childEnv(mode, extraEnv), stdio: ['pipe', 'pipe', 'pipe'] },
  );
  procs.push(child);
  const waiters = new Map();
  const seen = new Map();
  const extra = [];
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const l of lines) {
      const m = JSON.parse(l);
      if (m.id !== undefined && waiters.has(m.id)) waiters.get(m.id)(m);
      else if (m.id !== undefined) seen.set(m.id, m);
      else extra.push(m);
    }
  });
  const exited = new Promise((r) => child.on('exit', (code) => r(code)));
  let nextId = 1;
  const send = (o) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  const reply = (id) => (seen.has(id) ? Promise.resolve(seen.get(id)) : new Promise((r) => waiters.set(id, r)));
  const call = (method, params) => {
    const id = nextId++;
    send({ id, method, params });
    return { id, reply: reply(id) };
  };
  const ask = (requests) => call('tools/call', { name: 'ask_repos', arguments: { requests } });
  return { child, send, call, ask, reply, exited, extra };
}
const nothingWithin = (p, ms = 300) => Promise.race([p, new Promise((r) => setTimeout(() => r('none'), ms))]);
const calls = () =>
  existsSync(logFile) ? readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (fn, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
};
const init = async (c) => {
  const r = await c.call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }).reply;
  c.send({ method: 'notifications/initialized' });
  return r;
};

test('initialize and tools/list expose ask_repos with the repo enum', async () => {
  const c = start();
  const i = await init(c);
  assert.equal(i.result.protocolVersion, '2025-06-18');
  assert.deepEqual(i.result.capabilities, { tools: {} });
  assert.deepEqual(i.result.serverInfo, { name: 'repo-session', version: '1' });
  const t = (await c.call('tools/list').reply).result.tools;
  assert.equal(t.length, 1);
  assert.equal(t[0].name, 'ask_repos');
  const item = t[0].inputSchema.properties.requests.items;
  assert.deepEqual(item.properties.repo.enum, ['alpha', 'beta']);
  assert.deepEqual(item.properties.model.enum, ['deep', 'fast']);
  assert.equal(item.additionalProperties, false);
  assert.equal(t[0].inputSchema.properties.requests.minItems, 1);
  assert.deepEqual((await c.call('ping').reply).result, {});
  const bad = (await c.call('resources/list').reply).error;
  assert.equal(bad.code, -32601);
  assert.deepEqual(c.extra, []);
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('tools/call runs both repos and returns one block each', async () => {
  const c = start();
  await init(c);
  const r = (await c.ask([{ repo: 'alpha', instruction: 'a' }, { repo: 'beta', instruction: 'b', model: 'opus' }]).reply).result;
  assert.equal(r.isError, undefined);
  assert.match(r.content[0].text, /## alpha — ok/);
  assert.match(r.content[0].text, /## beta — ok/);
  const log = calls();
  assert.equal(log.length, 2);
  const beta = log.find((l) => l.cwd.endsWith('/beta'));
  assert.equal(beta.argv[beta.argv.indexOf('--model') + 1], 'opus');
  const sys = beta.argv[beta.argv.indexOf('--system-prompt') + 1];
  assert.equal(sys, 'You work in beta only.');
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('unknown repo is rejected with isError and spawns nothing', async () => {
  const c = start();
  await init(c);
  const r = (await c.ask([{ repo: 'gamma', instruction: 'x' }]).reply).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /gamma/);
  assert.equal(r.content[0].text.includes('\n'), false);
  assert.equal(calls().length, 0);
  c.child.stdin.end();
  await c.exited;
});

test('duplicate repo, empty list and empty instruction are rejected with isError', async () => {
  const c = start();
  await init(c);
  const dup = (await c.ask([{ repo: 'alpha', instruction: 'x' }, { repo: 'alpha', instruction: 'y' }]).reply).result;
  assert.equal(dup.isError, true);
  assert.match(dup.content[0].text, /duplicate/);
  assert.equal((await c.ask([]).reply).result.isError, true);
  assert.equal((await c.ask([{ repo: 'alpha', instruction: '' }]).reply).result.isError, true);
  assert.equal((await c.ask([{ repo: 'alpha' }]).reply).result.isError, true);
  const other = (await c.call('tools/call', { name: 'nope', arguments: {} }).reply).result;
  assert.equal(other.isError, true);
  assert.equal(calls().length, 0);
  c.child.stdin.end();
  await c.exited;
});

test("notifications/cancelled kills that call's children and sends no reply", async () => {
  const c = start('sleep:30');
  await init(c);
  const q = c.ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.ok(await until(() => calls().length === 1));
  const pid = calls()[0].pid;
  c.send({ method: 'notifications/cancelled', params: { requestId: q.id } });
  assert.ok(await until(() => !alive(pid)), 'child gone');
  // The server still answers later requests; the cancelled one stays unanswered.
  assert.deepEqual((await c.call('ping').reply).result, {});
  const got = await Promise.race([q.reply, new Promise((r) => setTimeout(() => r('none'), 300))]);
  assert.equal(got, 'none');
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('closing stdin kills running children and exits 0', async () => {
  const c = start('sleep:30');
  await init(c);
  c.ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.ok(await until(() => calls().length === 1));
  const pid = calls()[0].pid;
  c.child.stdin.end();
  assert.ok(await until(() => !alive(pid)), 'child gone');
  assert.equal(await c.exited, 0);
});

test('SIGTERM kills running children and exits 0', async () => {
  const c = start('sleep:30');
  await init(c);
  c.ask([{ repo: 'beta', instruction: 'x' }]);
  assert.ok(await until(() => calls().length === 1));
  const pid = calls()[0].pid;
  c.child.kill('SIGTERM');
  assert.ok(await until(() => !alive(pid)), 'child gone');
  assert.equal(await c.exited, 0);
});

test('settings deny edits to the other repos and running claude', async () => {
  const c = start();
  await init(c);
  await c.ask([{ repo: 'alpha', instruction: 'x' }]).reply;
  const { argv } = calls()[0];
  const s = JSON.parse(argv[argv.indexOf('--settings') + 1]);
  const deny = s.permissions.deny;
  const betaPath = join(root, 'beta').slice(1);
  const alphaPath = join(root, 'alpha').slice(1);
  assert.deepEqual(deny, [
    ...['Edit', 'Write', 'NotebookEdit'].map((t) => `${t}(//${betaPath}/**)`),
    ...['Edit', 'Write', 'NotebookEdit'].map((t) => `${t}(//workspace/worktrees/beta/**)`),
    'Bash(claude:*)',
  ]);
  assert.equal(JSON.stringify(deny).includes(alphaPath), false);
  c.child.stdin.end();
  await c.exited;
});

test('a closed stdout does not stop shutdown from killing every child', async () => {
  const c = start('alpha=sleep:30,beta=stubborn:30');
  await init(c);
  c.ask([{ repo: 'alpha', instruction: 'x' }]);
  c.ask([{ repo: 'beta', instruction: 'y' }]);
  assert.ok(await until(() => calls().length === 2));
  const pids = calls().map((l) => l.pid);
  c.child.stdout.destroy();
  c.child.stdin.end();
  assert.ok(await until(() => pids.every((p) => !alive(p)), 10000), 'children gone');
  assert.equal(await c.exited, 0);
});

test('the tool description carries every point the root needs', async () => {
  const c = start();
  await init(c);
  const { description } = (await c.call('tools/list').reply).result.tools[0];
  for (const point of ["repo's own settings, hooks and rules apply", 'later calls to the same repo continue',
    'run in parallel', 'self-contained', '/workspace/in', 'ends its answer with a question', 'deep', 'fast']) {
    assert.ok(description.includes(point), `description lacks: ${point}`);
  }
  assert.ok(!/sonnet|opus/.test(description), 'description names a Claude model');
  c.child.stdin.end();
  await c.exited;
});

test('a model other than deep, fast or the sonnet/opus aliases is rejected and spawns nothing', async () => {
  const c = start();
  await init(c);
  const r = (await c.ask([{ repo: 'alpha', instruction: 'x', model: 'haiku' }]).reply).result;
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /model for alpha must be deep or fast/);
  assert.equal(calls().length, 0);
  c.child.stdin.end();
  await c.exited;
});

test('fields and arguments outside the schema are rejected and spawn nothing', async () => {
  const c = start();
  await init(c);
  const field = (await c.ask([{ repo: 'alpha', instruction: 'x', cwd: '/' }]).reply).result;
  assert.equal(field.isError, true);
  assert.match(field.content[0].text, /unknown field in the request for alpha: cwd/);
  const arg = (await c.call('tools/call', { name: 'ask_repos', arguments: { requests: [{ repo: 'alpha', instruction: 'x' }], wait: true } }).reply).result;
  assert.equal(arg.isError, true);
  assert.match(arg.content[0].text, /unknown argument: wait/);
  assert.equal((await c.call('tools/call', { name: 'ask_repos', arguments: [] }).reply).result.isError, true);
  assert.equal((await c.ask([['alpha', 'x']]).reply).result.isError, true);
  assert.equal(calls().length, 0);
  c.child.stdin.end();
  await c.exited;
});

test('a line that is not JSON gets a parse error, and the server keeps serving', async () => {
  const c = start();
  await init(c);
  const parseError = c.reply(null);
  c.child.stdin.write('{"jsonrpc":"2.0","id":9,\n');
  assert.deepEqual((await parseError).error, { code: -32700, message: 'Parse error' });
  assert.deepEqual((await c.call('ping').reply).result, {});
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('a notification never runs a request method or gets a reply', async () => {
  const c = start();
  await init(c);
  c.send({ method: 'ping' });
  c.send({ method: 'tools/list' });
  c.send({ method: 'tools/call', params: { name: 'ask_repos', arguments: { requests: [{ repo: 'alpha', instruction: 'x' }] } } });
  // The ping below is answered only after every line above was handled.
  assert.deepEqual((await c.call('ping').reply).result, {});
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(c.extra, []);
  assert.equal(calls().length, 0);
  c.child.stdin.end();
  await c.exited;
});

test('a response from the client gets no reply', async () => {
  const c = start();
  await init(c);
  const answer = c.reply(41);
  c.send({ id: 41, result: {} });
  assert.deepEqual((await c.call('ping').reply).result, {});
  assert.equal(await nothingWithin(answer), 'none');
  c.child.stdin.end();
  await c.exited;
});

test('an instruction holding U+2028 and U+2029 reaches claude whole', async () => {
  const c = start();
  await init(c);
  const text = 'line one\u2028line two\u2029end';
  const r = (await c.ask([{ repo: 'alpha', instruction: text }]).reply).result;
  assert.equal(r.isError, undefined);
  assert.equal(calls()[0].argv.at(-1), text);
  c.child.stdin.end();
  await c.exited;
});

test('a cancel for a call that already finished changes nothing', async () => {
  const c = start();
  await init(c);
  const q = c.ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.match((await q.reply).result.content[0].text, /## alpha — ok/);
  c.send({ method: 'notifications/cancelled', params: { requestId: q.id } });
  assert.deepEqual((await c.call('ping').reply).result, {});
  assert.match((await c.ask([{ repo: 'alpha', instruction: 'y' }]).reply).result.content[0].text, /## alpha — ok/);
  assert.deepEqual(c.extra, []);
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('a reused id cancels the call that holds it now', async () => {
  const c = start('alpha=sleep:1,beta=sleep:30');
  await init(c);
  const askOn7 = (repo) =>
    c.send({ id: 7, method: 'tools/call', params: { name: 'ask_repos', arguments: { requests: [{ repo, instruction: 'x' }] } } });
  // The second call takes over id 7; the first ends sooner, and its cleanup must leave the
  // second cancellable.
  askOn7('alpha');
  askOn7('beta');
  assert.ok(await until(() => calls().length === 2));
  const slow = calls().find((l) => l.cwd.endsWith('/beta')).pid;
  assert.match((await c.reply(7)).result.content[0].text, /## alpha — ok/);
  c.send({ method: 'notifications/cancelled', params: { requestId: 7 } });
  assert.ok(await until(() => !alive(slow)), 'the call that holds the id was not cancelled');
  c.child.stdin.end();
  assert.equal(await c.exited, 0);
});

test('SIGINT kills running children and exits 0', async () => {
  const c = start('sleep:30');
  await init(c);
  c.ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.ok(await until(() => calls().length === 1));
  const pid = calls()[0].pid;
  c.child.kill('SIGINT');
  assert.ok(await until(() => !alive(pid)), 'child gone');
  assert.equal(await c.exited, 0);
});

test('a stdout the client stopped reading shuts the server down', async () => {
  const c = start('sleep:1');
  await init(c);
  c.ask([{ repo: 'alpha', instruction: 'x' }]);
  assert.ok(await until(() => calls().length === 1));
  c.child.stdout.destroy();
  // The reply hits the closed pipe once the call ends; stdin stays open throughout.
  assert.equal(await nothingWithin(c.exited, 8000), 0);
});

test("repo sessions do not inherit the root's raised MCP output limit", async () => {
  const c = start('ok', { MAX_MCP_OUTPUT_TOKENS: '100000' });
  await init(c);
  await c.ask([{ repo: 'alpha', instruction: 'x' }]).reply;
  assert.equal(calls()[0].env.MAX_MCP_OUTPUT_TOKENS, null);
  c.child.stdin.end();
  await c.exited;
});

test("repo sessions get the stand-in and the Worker's address", async () => {
  const c = start('ok', { JOB_SECRET: 's1' }, ['--anthropic-base-url', 'http://w/x']);
  await init(c);
  await c.ask([{ repo: 'alpha', instruction: 'x' }]).reply;
  assert.equal(calls()[0].env.ANTHROPIC_BASE_URL, 'http://w/x');
  assert.equal(calls()[0].env.tokenIsJobSecret, true);
  c.child.stdin.end();
  await c.exited;
});

test('without a base URL the server refuses to start', () => {
  const r = spawnSync(process.execPath, [SERVER, '--config', join(root, 'config.json'), '--state-dir', stateDir, '--max-turns', '5',
    '--system-prompt-file', join(root, 'sys.md'), '--claude-bin', FAKE, '--deep-model', 'opus', '--fast-model', 'sonnet'],
  { env: childEnv('ok', { JOB_SECRET: 's1' }), encoding: 'utf8', input: '' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /repo-session: --anthropic-base-url is required/);
  assert.equal(calls().length, 0);
});

test('an empty base URL is refused like a missing one', () => {
  const r = spawnSync(process.execPath, [...BASE_ARGS(), '--deep-model', 'opus', '--fast-model', 'sonnet', '--anthropic-base-url', ''],
    { env: childEnv('ok', { JOB_SECRET: 's1' }), encoding: 'utf8', input: '' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /repo-session: --anthropic-base-url is required/);
});

test('a base URL without JOB_SECRET fails at startup', async () => {
  const c = start('ok', { JOB_SECRET: null }, ['--anthropic-base-url', 'http://w/x']);
  let err = '';
  c.child.stderr.on('data', (d) => (err += d));
  assert.equal(await c.exited, 2);
  assert.match(err, /repo-session: --anthropic-base-url needs JOB_SECRET/);
});

const modelOf = (log, repo) => {
  const l = log.find((x) => x.cwd.endsWith(`/${repo}`));
  return l.argv[l.argv.indexOf('--model') + 1];
};

test('a tier maps through the models the adapter supplied', async () => {
  const c = start('ok', {}, ['--deep-model', 'm-deep', '--fast-model', 'm-fast']);
  await init(c);
  const r = (await c.ask([{ repo: 'alpha', instruction: 'a', model: 'deep' }, { repo: 'beta', instruction: 'b', model: 'fast' }]).reply).result;
  assert.equal(r.isError, undefined);
  assert.equal(modelOf(calls(), 'alpha'), 'm-deep');
  assert.equal(modelOf(calls(), 'beta'), 'm-fast');
  c.child.stdin.end();
  await c.exited;
});

test('ask_repos accepts the sonnet and opus aliases and passes them verbatim', async () => {
  const c = start('ok', {}, ['--deep-model', 'm-deep', '--fast-model', 'm-fast']);
  await init(c);
  const r = (await c.ask([{ repo: 'alpha', instruction: 'a', model: 'opus' }, { repo: 'beta', instruction: 'b', model: 'sonnet' }]).reply).result;
  assert.equal(r.isError, undefined);
  assert.equal(modelOf(calls(), 'alpha'), 'opus');
  assert.equal(modelOf(calls(), 'beta'), 'sonnet');
  c.child.stdin.end();
  await c.exited;
});

for (const missing of ['--deep-model', '--fast-model']) {
  test(`the server exits non-zero at start without ${missing}`, () => {
    const keep = ['--deep-model', 'opus', '--fast-model', 'sonnet'];
    const i = keep.indexOf(missing);
    keep.splice(i, 2);
    const r = spawnSync(process.execPath, [...BASE_ARGS(), ...keep], { env: childEnv('ok', {}), encoding: 'utf8', input: '' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, new RegExp(`${missing}`));
  });
}
