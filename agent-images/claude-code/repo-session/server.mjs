#!/usr/bin/env node
// MCP stdio server exposing `ask_repos`: newline-delimited JSON-RPC 2.0, no SDK.
// stdout carries only JSON-RPC; anything else written there breaks the client.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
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
  "`model` is optional: sonnet for mechanical work, opus for work needing judgment. The default is this node's model.",
].join('\n');

const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });

function validate(args, names) {
  const reqs = args?.requests;
  if (!Array.isArray(reqs) || reqs.length === 0) return 'requests must be a non-empty list';
  const seen = new Set();
  for (const q of reqs) {
    if (!q || typeof q !== 'object') return 'each request must be an object';
    if (!names.includes(q.repo)) return `unknown repo: ${q.repo}`;
    if (seen.has(q.repo)) return `duplicate repo: ${q.repo}`;
    seen.add(q.repo);
    if (typeof q.instruction !== 'string' || q.instruction === '') return `instruction for ${q.repo} must be a non-empty string`;
    if (q.model !== undefined && !['sonnet', 'opus'].includes(q.model)) return `model for ${q.repo} must be sonnet or opus`;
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
      effort: { type: 'string' },
      'system-prompt-file': { type: 'string' },
      'claude-bin': { type: 'string', default: 'claude' },
      'quota-lib': { type: 'string', default: '/usr/local/bin/quota-lib.sh' },
    },
  });
  const repos = JSON.parse(readFileSync(a.config, 'utf8')).repos;
  const names = repos.map((r) => r.name);
  const promptTemplate = readFileSync(a['system-prompt-file'], 'utf8');
  const runner = createRunner({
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
              model: { type: 'string', enum: ['sonnet', 'opus'] },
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
  process.stdout.on('error', () => {});
  const write = (o) => !stopping && process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n');
  const inflight = new Map(); // request id -> AbortController

  async function callTool(id, params) {
    if (params?.name !== 'ask_repos') return write({ id, result: fail(`unknown tool: ${params?.name}`) });
    const err = validate(params.arguments, names);
    if (err) return write({ id, result: fail(err) });
    const ctl = new AbortController();
    inflight.set(id, ctl);
    try {
      const results = await runner.ask(params.arguments.requests, ctl.signal);
      if (ctl.signal.aborted) return; // cancelled requests get no response
      write({ id, result: { content: [{ type: 'text', text: formatResults(results) }] } });
    } catch (e) {
      if (!ctl.signal.aborted) write({ id, result: fail(`ask_repos failed: ${String(e?.message ?? e).split('\n')[0]}`) });
    } finally {
      inflight.delete(id);
    }
  }

  function handle(msg) {
    const { id, method, params } = msg;
    const isRequest = id !== undefined && id !== null && method;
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
      case 'notifications/cancelled':
        return void inflight.get(params?.requestId)?.abort();
      default:
        if (isRequest) write({ id, error: { code: -32601, message: 'Method not found' } });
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

  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    try {
      handle(JSON.parse(line));
    } catch (e) {
      process.stderr.write(`bad message: ${e?.message ?? e}\n`);
    }
  });
  process.stdin.on('end', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
