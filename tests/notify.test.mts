import assert from 'node:assert/strict';
import test from 'node:test';

import registerNotify, { notification } from '../extensions/notify/index.ts';

test('notify: picks the terminal protocol and strips field terminators', () => {
  assert.deepEqual(notification('Pi', "it's;done\x07", {}, 'linux'), { sequence: '\x1b]777;notify;Pi;itsdone\x07' });
  const kitty = notification('Pi', 'ready', { KITTY_WINDOW_ID: '1' }, 'linux');
  assert.ok('sequence' in kitty && kitty.sequence.startsWith('\x1b]99;'));
  const toast = notification('Pi', "o'brien: ready", { WT_SESSION: 'x' }, 'linux');
  assert.ok('command' in toast);
  assert.equal(toast.command, 'powershell.exe');
  const script = toast.args.at(-1)!;
  assert.match(script, /CreateTextNode\('obrien: ready'\)/);
  assert.equal((script.match(/'/g) ?? []).length % 2, 0, 'quotes stay balanced');
  assert.ok('command' in notification('Pi', 'x', {}, 'win32'));
});

test('notify: writes only for a settled, non-aborted TUI run', async t => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  registerNotify({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => handlers.set(name, fn) } as never);
  const settled = handlers.get('agent_settled')!;
  const saved = { WT_SESSION: process.env.WT_SESSION, KITTY_WINDOW_ID: process.env.KITTY_WINDOW_ID, PI_NOTIFY: process.env.PI_NOTIFY };
  delete process.env.WT_SESSION;
  delete process.env.KITTY_WINDOW_ID;
  delete process.env.PI_NOTIFY;
  const writes: string[] = [];
  t.mock.method(process.stdout, 'write', (chunk: string) => { writes.push(chunk); return true; });
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  if (process.platform === 'win32') return;
  await settled({ aborted: true }, { mode: 'tui', cwd: '/w/app' });
  await settled({ aborted: false }, { mode: 'rpc', cwd: '/w/app' });
  process.env.PI_NOTIFY = '0';
  await settled({ aborted: false }, { mode: 'tui', cwd: '/w/app' });
  delete process.env.PI_NOTIFY;
  assert.deepEqual(writes, []);
  await settled({ aborted: false }, { mode: 'tui', cwd: '/w/app' });
  assert.deepEqual(writes, ['\x1b]777;notify;Pi;app: ready for input\x07']);
});
