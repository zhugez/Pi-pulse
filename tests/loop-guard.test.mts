import assert from 'node:assert/strict';
import test from 'node:test';

import { ExtensionRunner } from '@earendil-works/pi-coding-agent';

import registerLoopGuard, {
  ESCALATED_RUN_THRESHOLD,
  IDENTICAL_RUN_THRESHOLD,
  LoopGuard,
  canonicalSignature,
} from '../extensions/loop-guard/index.ts';

test('loop-guard: identical arguments are hashed independent of key order', () => {
  assert.equal(
    canonicalSignature('bash', { command: 'ls', timeout: 5 }),
    canonicalSignature('bash', { timeout: 5, command: 'ls' }),
  );
  assert.notEqual(canonicalSignature('bash', { command: 'ls' }), canonicalSignature('read', { command: 'ls' }));
  assert.notEqual(canonicalSignature('bash', { command: 'ls' }), canonicalSignature('bash', { command: 'ls -la' }));
});

test('loop-guard: blocks on the fourth identical call, not before', () => {
  const guard = new LoopGuard();
  const input = { command: 'npm test' };

  for (let attempt = 1; attempt < IDENTICAL_RUN_THRESHOLD; attempt += 1) {
    assert.equal(guard.check('bash', input), undefined, `attempt ${attempt} must run`);
  }

  const verdict = guard.check('bash', input);
  assert.equal(verdict?.block, true);
  assert.match(verdict!.reason, /identical arguments/);
});

test('loop-guard: a changed argument resets the run', () => {
  const guard = new LoopGuard();
  for (let attempt = 0; attempt < IDENTICAL_RUN_THRESHOLD - 1; attempt += 1) {
    assert.equal(guard.check('bash', { command: 'npm test' }), undefined);
  }
  assert.equal(guard.check('bash', { command: 'npm test -- --run' }), undefined);
  assert.equal(guard.check('bash', { command: 'npm test' }), undefined);
});

test('loop-guard: lets one call through after a block, then escalates faster', () => {
  const guard = new LoopGuard();
  const input = { command: 'npm test' };
  for (let attempt = 0; attempt < IDENTICAL_RUN_THRESHOLD - 1; attempt += 1) guard.check('bash', input);
  assert.equal(guard.check('bash', input)?.block, true);

  // A blocked call must not deadlock the run.
  assert.equal(guard.check('bash', input), undefined);
  assert.equal(ESCALATED_RUN_THRESHOLD, 2);
  const second = guard.check('bash', input);
  assert.equal(second?.block, true);
  assert.match(second!.reason, /blocked before/);
});

test('loop-guard: nested calls are never blocked', () => {
  const guard = new LoopGuard();
  const input = { command: 'npm test' };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(guard.check('bash', input, { nested: true }), undefined);
  }
});

test('loop-guard: nested repeats do not count toward the next model-issued call', () => {
  const guard = new LoopGuard();
  const input = { path: 'README.md' };
  assert.equal(guard.check('codemode', { code: 'poll' }), undefined);
  for (let attempt = 0; attempt < IDENTICAL_RUN_THRESHOLD + 1; attempt += 1) {
    assert.equal(guard.check('read', input, { nested: true }), undefined);
  }
  assert.equal(guard.check('read', input), undefined, 'first direct read must run');
});

function dispatcher() {
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  registerLoopGuard({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => {
    handlers.set(name, [...(handlers.get(name) ?? []), fn]);
  } } as never);
  const runner = new ExtensionRunner([{ path: 'loop-guard', handlers }] as never, {} as never, process.cwd(), {} as never, {} as never);
  runner.createContext = () => ({}) as never;
  const call = (id: number) => runner.emitToolCall({ type: 'tool_call', toolName: 'bash', toolCallId: 'call-' + id, input: { command: 'npm test' } } as never);
  const consume = () => runner.emit({ type: 'message_start', message: { role: 'user', content: 'synthetic', timestamp: 0 } } as never);
  return { runner, call, consume };
}

test('loop-guard: a new user prompt starts a new run in the SDK dispatcher', async () => {
  const { runner, call, consume } = dispatcher();
  for (let prompt = 1; prompt <= IDENTICAL_RUN_THRESHOLD + 1; prompt += 1) {
    await runner.emitInput('run the tests again', undefined, 'interactive');
    await consume();
    assert.equal(await call(prompt), undefined, 'prompt ' + prompt + ' must run its single test command');
  }
});

test('loop-guard: extension-sourced input does not reset a run in the SDK dispatcher', async () => {
  const { runner, call, consume } = dispatcher();
  for (let attempt = 1; attempt < IDENTICAL_RUN_THRESHOLD; attempt += 1) {
    await runner.emitInput('synthetic continuation', undefined, 'extension');
    await consume();
    assert.equal(await call(attempt), undefined);
  }
  await runner.emitInput('synthetic continuation', undefined, 'extension');
  await consume();
  assert.equal((await call(IDENTICAL_RUN_THRESHOLD))?.block, true);
});

test('loop-guard: a queued prompt resets only once it is consumed', async () => {
  const { runner, call, consume } = dispatcher();
  for (let attempt = 1; attempt < IDENTICAL_RUN_THRESHOLD; attempt += 1) assert.equal(await call(attempt), undefined);
  await runner.emitInput('queued follow-up', undefined, 'interactive', 'followUp');
  assert.equal((await call(IDENTICAL_RUN_THRESHOLD))?.block, true, 'queued prompt must not reset the running loop');
  await consume();
  assert.equal(await call(IDENTICAL_RUN_THRESHOLD + 1), undefined, 'first call after the prompt starts must run');
});

test('loop-guard: reset clears the run (new session, new branch)', () => {
  const guard = new LoopGuard();
  const input = { command: 'npm test' };
  for (let attempt = 0; attempt < IDENTICAL_RUN_THRESHOLD - 1; attempt += 1) guard.check('bash', input);
  guard.reset();
  assert.equal(guard.check('bash', input), undefined);
});

test('loop-guard: PI_LOOP_GUARD=0 disables the guard', () => {
  const guard = new LoopGuard();
  const input = { command: 'npm test' };
  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal(guard.check('bash', input, { enabled: false }), undefined);
  }
});
