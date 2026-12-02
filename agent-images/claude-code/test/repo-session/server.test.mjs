import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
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
});

// Minimal newline-delimited JSON-RPC client over the server's stdio.
function start(mode = 'ok') {
  const child = spawn(
    process.execPath,
    [SERVER, '--config', join(root, 'config.json'), '--state-dir', stateDir, '--max-turns', '5',
      '--system-prompt-file', join(root, 'sys.md'), '--claude-bin', FAKE],
    { env: { ...process.env, FAKE_CLAUDE_LOG: logFile, FAKE_CLAUDE_MODE: mode }, stdio: ['pipe', 'pipe', 'pipe'] },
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
  return { child, send, call, ask, exited, extra };
}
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
  assert.deepEqual(item.properties.model.enum, ['sonnet', 'opus']);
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
  assert.deepEqual(deny, [...['Edit', 'Write', 'NotebookEdit'].map((t) => `${t}(//${betaPath}/**)`), 'Bash(claude:*)']);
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
