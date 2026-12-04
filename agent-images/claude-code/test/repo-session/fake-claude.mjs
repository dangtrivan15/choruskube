#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`; mode comes from FAKE_CLAUDE_MODE,
// either one value or a per-repo map like "alpha=sleep:2,beta=ok" matched on cwd basename.
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename } from 'node:path';

const argv = process.argv.slice(2);
const flag = (n) => {
  const i = argv.indexOf(n);
  return i >= 0 ? argv[i + 1] : undefined;
};
const resume = flag('--resume');
const sessionId = resume ?? flag('--session-id');

let mode = process.env.FAKE_CLAUDE_MODE ?? 'ok';
if (mode.includes('=')) {
  const map = Object.fromEntries(mode.split(',').map((p) => p.split('=')));
  mode = map[basename(process.cwd())] ?? 'ok';
}
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');

// stubborn:<s> ignores SIGTERM, so only SIGKILL stops it. Set before the log line below,
// which tests wait on before they signal.
if (mode.startsWith('stubborn:')) process.on('SIGTERM', () => {});

if (process.env.FAKE_CLAUDE_LOG) {
  // Booleans only: a token value never reaches the log.
  const tok = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  const env = {
    MAX_MCP_OUTPUT_TOKENS: process.env.MAX_MCP_OUTPUT_TOKENS ?? null,
    ANTHROPIC_BASE_URL: process.env.ANTHROPIC_BASE_URL ?? null,
    hasToken: Boolean(tok),
    tokenIsJobSecret: Boolean(tok) && tok === process.env.JOB_SECRET,
  };
  appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid, env, t: Date.now() }) + '\n');
}

if (mode === 'no-session' && resume) process.exit(1);
if (mode === 'no-session-ever') process.exit(1);

// A same-group grandchild: a leader-only kill leaves it alive. Its pid goes to <log>.gc.
// FAKE_CLAUDE_GRANDCHILD=stubborn makes it ignore SIGTERM, so it outlives a leader that exits;
// it writes <log>.gc.ready once the handler is set.
if (process.env.FAKE_CLAUDE_GRANDCHILD && process.env.FAKE_CLAUDE_LOG) {
  const ignoreTerm = "process.on('SIGTERM', () => {}); require('fs').writeFileSync(process.env.READY, ''); setInterval(() => {}, 1000)";
  const gc = process.env.FAKE_CLAUDE_GRANDCHILD === 'stubborn'
    ? spawn(process.execPath, ['-e', ignoreTerm], { stdio: 'ignore', env: { ...process.env, READY: process.env.FAKE_CLAUDE_LOG + '.gc.ready' } })
    : spawn('sleep', ['60'], { stdio: 'ignore' });
  appendFileSync(process.env.FAKE_CLAUDE_LOG + '.gc', gc.pid + '\n');
}
// A grandchild in a group of its own, as Claude Code runs a Bash job: a kill of this
// process's group misses it. Its pid goes to <log>.own.
if (process.env.FAKE_CLAUDE_OWN_GROUP_CHILD && process.env.FAKE_CLAUDE_LOG) {
  const job = spawn('sleep', ['60'], { stdio: 'ignore', detached: true });
  appendFileSync(process.env.FAKE_CLAUDE_LOG + '.own', job.pid + '\n');
}

// A process outside this one's group and tree that keeps its stdout open, so the runner
// never sees this process close. Its pid goes to <log>.holder.
if (process.env.FAKE_CLAUDE_PIPE_HOLDER && process.env.FAKE_CLAUDE_LOG) {
  spawn('sh', ['-c', 'sleep 60 & echo $! > "$1"', '_', process.env.FAKE_CLAUDE_LOG + '.holder'], {
    stdio: ['ignore', 'inherit', 'ignore'],
    detached: true,
  });
}

// hang-noinit: a resume that stalls before init, so a kill lands before any session event.
if (mode === 'hang-noinit' && resume) await new Promise((r) => setTimeout(r, 30000));

emit({ type: 'system', subtype: 'init', session_id: sessionId });

if (mode === 'utf8-split') {
  // One line split mid-character across two pipe writes.
  const line = Buffer.from(
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'echo → é' } }] } }) + '\n',
  );
  const cut = line.indexOf(Buffer.from('→')) + 1;
  process.stdout.write(line.subarray(0, cut));
  setTimeout(() => {
    process.stdout.write(line.subarray(cut));
    emit({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0.01 });
    process.exit(0);
  }, 150);
} else {
  const command = mode === 'multiline' ? 'cd sub &&\n  npm test' : 'ls -la';
  emit({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', name: 'Bash', input: { command } },
        { type: 'text', text: process.env.FAKE_CLAUDE_TEXT ?? 'partial work' },
      ],
    },
  });

  const base = { type: 'result', num_turns: 3, total_cost_usd: 0.37 };
  const result = () => {
    if (mode === 'error') emit({ ...base, subtype: 'error_max_turns', is_error: true, errors: ['boom', 'bang'] });
    else if (mode === 'quota') emit({ ...base, subtype: 'success', is_error: true, result: process.env.FAKE_CLAUDE_QUOTA_TEXT });
    else emit({ ...base, subtype: 'success', is_error: false, result: 'all done' });
  };

  if (mode.startsWith('result-then-sleep:')) {
    // The result arrives, then the process lingers before it exits.
    result();
    setTimeout(() => process.exit(0), Number(mode.split(':')[1]) * 1000);
  } else if (mode.startsWith('sleep:') || mode.startsWith('stubborn:')) {
    setTimeout(() => {
      result();
      process.exit(0);
    }, Number(mode.split(':')[1]) * 1000);
  } else {
    result();
    process.exit(0);
  }
}
