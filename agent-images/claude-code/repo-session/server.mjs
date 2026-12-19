#!/usr/bin/env node
// MCP stdio server exposing `ask_repos`: newline-delimited JSON-RPC 2.0, no SDK.
// stdout carries only JSON-RPC; anything else written there breaks the client.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createRunner, formatResults, bashQuotaResetAt } from './runner.mjs';

// Absolute paths in permission rules are written `//abs/path`; keep the form in this one place.
export function settingsFor(repo, repos) {
  const deny = [];
  for (const other of repos) {
    if (other.name === repo.name) continue;
    const rule = `//${other.local_path.replace(/^\/+/, '')}/**`;
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) deny.push(`${tool}(${rule})`);
    // A Task worktree of another clone lives at /workspace/worktrees/<clone dir>/<taskId>.
    const worktrees = `//workspace/worktrees/${basename(other.local_path.replace(/\/+$/, ''))}/**`;
    for (const tool of ['Edit', 'Write', 'NotebookEdit']) deny.push(`${tool}(${worktrees})`);
  }
  // A nested claude escapes the heartbeat, stop and cost tracking this server gives each session.
  deny.push('Bash(claude:*)');
  return { permissions: { deny } };
}

const DESCRIPTION = [
  "Hand work on a repository to that repo's own Claude Code session. The session's working folder is the repo root, so the repo's own settings, hooks and rules apply.",
  'A repo\'s session persists across calls: later calls to the same repo continue the same conversation.',
  'Requests in one call run in parallel, so send independent repos together in a single call.',
  "A session cannot see your conversation: make each instruction self-contained. It can read files under /workspace/in/... by path.",
  'A session that needs input ends its answer with a question; answer it with another call to that repo.',
  "`model` is optional: fast for quick lookups and mechanical work, deep for harder questions and work needing judgment. The default is this node's model.",
].join('\n');

const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const TIERS = ['deep', 'fast'];
// Runs on older seeded template versions have prompts naming these; dropping them breaks their ask_repos.
const MODEL_ALIASES = ['sonnet', 'opus'];
const REQUEST_FIELDS = ['repo', 'instruction', 'model'];

// Enforces the input schema by hand, additionalProperties included: a client may not check it.
function validate(args, names) {
  if (!isObject(args)) return 'arguments must be an object';
  const extra = Object.keys(args).find((k) => k !== 'requests');
  if (extra !== undefined) return `unknown argument: ${extra}`;
  const reqs = args.requests;
  if (!Array.isArray(reqs) || reqs.length === 0) return 'requests must be a non-empty list';
  const seen = new Set();
  for (const q of reqs) {
    if (!isObject(q)) return 'each request must be an object';
    if (!names.includes(q.repo)) return `unknown repo: ${q.repo}`;
    const field = Object.keys(q).find((k) => !REQUEST_FIELDS.includes(k));
    if (field !== undefined) return `unknown field in the request for ${q.repo}: ${field}`;
    if (seen.has(q.repo)) return `duplicate repo: ${q.repo}`;
    seen.add(q.repo);
    if (typeof q.instruction !== 'string' || q.instruction === '') return `instruction for ${q.repo} must be a non-empty string`;
    if (q.model !== undefined && ![...TIERS, ...MODEL_ALIASES].includes(q.model)) return `model for ${q.repo} must be deep or fast`;
  }
  return null;
}

function main() {
  const { values: a } = parseArgs({
    options: {
      config: { type: 'string' },
      'state-dir': { type: 'string' },
      'max-turns': { type: 'string' },
      model: { type: 'string' },
      'deep-model': { type: 'string' },
      'fast-model': { type: 'string' },
      effort: { type: 'string' },
      'system-prompt-file': { type: 'string' },
      'anthropic-base-url': { type: 'string' },
      'claude-bin': { type: 'string', default: 'claude' },
      'quota-lib': { type: 'string', default: '/usr/local/bin/quota-lib.sh' },
    },
  });
  for (const flag of ['deep-model', 'fast-model', 'anthropic-base-url']) {
    if (!a[flag]) {
      process.stderr.write(`repo-session: --${flag} is required\n`);
      process.exit(2);
    }
  }
  const tierModels = { deep: a['deep-model'], fast: a['fast-model'] };
  const repos = JSON.parse(readFileSync(a.config, 'utf8')).repos;
  const names = repos.map((r) => r.name);
  const promptTemplate = readFileSync(a['system-prompt-file'], 'utf8');
  // The root raises its MCP output limit for ask_repos's own result; a repo session's MCP
  // tools keep Claude Code's default.
  const env = { ...process.env };
  delete env.MAX_MCP_OUTPUT_TOKENS;
  // Claude Code strips CLAUDE_CODE_OAUTH_TOKEN from this server's env, so the stand-in (the
  // Worker swaps in the real token) is set here from JOB_SECRET.
  if (!process.env.JOB_SECRET) {
    process.stderr.write('repo-session: --anthropic-base-url needs JOB_SECRET\n');
    process.exit(2);
  }
  env.ANTHROPIC_BASE_URL = a['anthropic-base-url'];
  env.CLAUDE_CODE_OAUTH_TOKEN = process.env.JOB_SECRET;
  const runner = createRunner({
    env,
    repos,
    stateDir: a['state-dir'],
    claudeBin: a['claude-bin'],
    maxTurns: Number(a['max-turns']),
    model: a.model,
    effort: a.effort,
    systemPromptFor: (r) => promptTemplate.replaceAll('{{REPO}}', r.name),
    settingsFor: (r) => settingsFor(r, repos),
    quotaResetAt: bashQuotaResetAt(a['quota-lib']),
  });

  const tool = {
    name: 'ask_repos',
    description: DESCRIPTION,
    inputSchema: {
      type: 'object',
      properties: {
        requests: {
          type: 'array',
          minItems: 1,
          items: {
            type: 'object',
            properties: {
              repo: { type: 'string', enum: names },
              instruction: { type: 'string', minLength: 1 },
              model: { type: 'string', enum: TIERS },
            },
            required: ['repo', 'instruction'],
            additionalProperties: false,
          },
        },
      },
      required: ['requests'],
      additionalProperties: false,
    },
  };

  // Single synchronous write per message keeps lines from interleaving.
  // After shutdown starts nothing may write: a dead parent's EPIPE would crash us before stopAll ends the children.
  let stopping = null;
  const write = (o) => !stopping && process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  const inflight = new Map(); // request id -> AbortController

  async function callTool(id, params) {
    if (params?.name !== 'ask_repos') return write({ id, result: fail(`unknown tool: ${params?.name}`) });
    const err = validate(params.arguments, names);
    if (err) return write({ id, result: fail(err) });
    const ctl = new AbortController();
    inflight.set(id, ctl);
    try {
      const requests = params.arguments.requests.map((q) => (q.model in tierModels ? { ...q, model: tierModels[q.model] } : q));
      const results = await runner.ask(requests, ctl.signal);
      if (ctl.signal.aborted) return; // cancelled requests get no response
      write({ id, result: { content: [{ type: 'text', text: formatResults(results) }] } });
    } catch (e) {
      if (!ctl.signal.aborted) write({ id, result: fail(`ask_repos failed: ${String(e?.message ?? e).split('\n')[0]}`) });
    } finally {
      // A client may reuse an id; only the call that set the entry may clear it.
      if (inflight.get(id) === ctl) inflight.delete(id);
    }
  }

  function handle(msg) {
    if (!isObject(msg)) return write({ id: null, error: { code: -32600, message: 'Invalid Request' } });
    const { id, method, params } = msg;
    // A notification gets no reply, whatever method it names, and only a cancel acts on one.
    if (id === undefined || id === null) {
      if (method === 'notifications/cancelled') inflight.get(params?.requestId)?.abort();
      return;
    }
    // A message with an id and no method is a response, which JSON-RPC never answers.
    if (method === undefined) return;
    switch (method) {
      case 'initialize':
        return write({
          id,
          result: {
            protocolVersion: params?.protocolVersion ?? '2025-06-18',
            capabilities: { tools: {} },
            serverInfo: { name: 'repo-session', version: '1' },
          },
        });
      case 'ping':
        return write({ id, result: {} });
      case 'tools/list':
        return write({ id, result: { tools: [tool] } });
      case 'tools/call':
        return void callTool(id, params);
      default:
        return write({ id, error: { code: -32601, message: 'Method not found' } });
    }
  }

  const shutdown = () => {
    for (const ctl of inflight.values()) ctl.abort();
    stopping ??= runner
      .stopAll()
      .catch((e) => process.stderr.write(`stopAll failed: ${e?.message ?? e}\n`))
      .then(() => process.exit(0));
    return stopping;
  };

  // A broken stdout means the client is gone, so no reply can reach it: stop as on a closed stdin.
  process.stdout.on('error', (e) => {
    process.stderr.write(`stdout: ${e?.message ?? e}\n`);
    shutdown();
  });

  const onLine = (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write({ id: null, error: { code: -32700, message: 'Parse error' } });
    }
    try {
      handle(msg);
    } catch (e) {
      process.stderr.write(`bad message: ${e?.message ?? e}\n`);
    }
  };
  // Split on \n alone: readline also splits on U+2028/U+2029, which JSON leaves unescaped in strings.
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      onLine(line);
    }
  });
  process.stdin.on('end', () => {
    onLine(buf);
    shutdown();
  });
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
