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

if (process.env.FAKE_CLAUDE_LOG) {
  appendFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid, t: Date.now() }) + '\n');
}

let mode = process.env.FAKE_CLAUDE_MODE ?? 'ok';
if (mode.includes('=')) {
  const map = Object.fromEntries(mode.split(',').map((p) => p.split('=')));
  mode = map[basename(process.cwd())] ?? 'ok';
}
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n');

if (mode === 'no-session' && resume) process.exit(1);

// A same-group grandchild: a leader-only kill leaves it alive. Its pid goes to <log>.gc.
if (process.env.FAKE_CLAUDE_GRANDCHILD && process.env.FAKE_CLAUDE_LOG) {
  const gc = spawn('sleep', ['60'], { stdio: 'ignore' });
  appendFileSync(process.env.FAKE_CLAUDE_LOG + '.gc', gc.pid + '\n');
}
// stubborn:<s> ignores SIGTERM, so only SIGKILL stops it.
if (mode.startsWith('stubborn:')) process.on('SIGTERM', () => {});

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
  emit({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls -la' } }, { type: 'text', text: 'partial work' }] },
  });

  const finish = () => {
    const base = { type: 'result', num_turns: 3, total_cost_usd: 0.37 };
    if (mode === 'error') emit({ ...base, subtype: 'error_max_turns', is_error: true, errors: ['boom', 'bang'] });
    else if (mode === 'quota') emit({ ...base, subtype: 'success', is_error: true, result: "You've hit your limit · resets 3pm" });
    else emit({ ...base, subtype: 'success', is_error: false, result: 'all done' });
    process.exit(0);
  };

  if (mode.startsWith('sleep:') || mode.startsWith('stubborn:')) setTimeout(finish, Number(mode.split(':')[1]) * 1000);
  else finish();
}
