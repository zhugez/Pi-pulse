import assert from 'node:assert/strict';
import test from 'node:test';

import registerClefStuck from '../extensions/clef-stuck/index.ts';

type Handler = (event: unknown, ctx: unknown) => Promise<{ content: { text: string }[] } | undefined>;

function setup(probability: number) {
  let handler: Handler | undefined;
  const calls: string[] = [];
  registerClefStuck({ on: (_name: string, h: Handler) => (handler = h) } as never);
  const ctx = {
    ui: { notify: (message: string) => calls.push(`notify:${message}`) },
    modelRegistry: {
      findOfType: () => ({ provider: 'p', id: 'm' }),
      classify: async () => {
        calls.push('classify');
        return { stopReason: 'stop', answers: { stuck: { type: 'bool', probability } } };
      },
    },
  };
  const fail = {
    toolName: 'bash',
    input: { command: 'npm test' },
    isError: true,
    content: [{ type: 'text', text: 'FAIL' }],
  };
  return { run: (event: object) => handler!(event, ctx), fail, calls };
}

test('clef-stuck: asks on the third consecutive failure and adds a banner', async () => {
  const { run, fail, calls } = setup(0.93);
  assert.equal(await run(fail), undefined);
  assert.equal(await run(fail), undefined);
  const result = await run(fail);
  assert.match(result!.content[0]!.text, /\[clef-stuck\] 3 consecutive tool failures, P\(stuck\) = 0.93/);
  assert.equal(result!.content[1]!.text, 'FAIL');
  assert.deepEqual(
    calls.filter((c) => c === 'classify'),
    ['classify'],
  );
});

test('clef-stuck: a success resets the counter', async () => {
  const { run, fail, calls } = setup(0.93);
  await run(fail);
  await run(fail);
  await run({ ...fail, isError: false });
  assert.equal(await run(fail), undefined);
  assert.equal(calls.length, 0);
});

test('clef-stuck: low probability leaves the result unchanged', async () => {
  const { run, fail } = setup(0.2);
  await run(fail);
  await run(fail);
  assert.equal(await run(fail), undefined);
});
