#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`; mode comes from FAKE_CLAUDE_MODE,
// either one value or a per-repo map like "alpha=sleep:2,beta=ok" matched on cwd basename.
import { appendFileSync } from 'node:fs';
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

emit({ type: 'system', subtype: 'init', session_id: sessionId });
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

if (mode.startsWith('sleep:')) setTimeout(finish, Number(mode.slice(6)) * 1000);
else finish();
