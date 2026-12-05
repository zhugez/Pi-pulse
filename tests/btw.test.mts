import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { getCurrentTools } from '@earendil-works/pi-ai';
import {
	declaredNames,
} from '../extensions/btw/fork.ts';
import { type Any, schema, assistant, observed, harness } from './helpers/btw.ts';

test('btw: direct tools honor read-only annotations', async () => {
  for (const hint of [true, false, undefined]) {
    let calls = 0;
    const tool = {
      name: 'inspect',
      annotations: { readOnlyHint: hint },
      execute: async () => {
        calls++;
        return { content: [{ type: 'text', text: 'inspected' }], details: undefined };
      },
    };
    const h = harness(
      [
        assistant([{ type: 'toolCall', id: 'i1', name: 'inspect', arguments: {} }], 'toolUse'),
        assistant([{ type: 'text', text: 'done' }]),
      ],
      [tool],
    );
    const messages = structuredClone(observed);
    messages[0].toolsAdded.push({
      name: 'inspect',
      description: 'Inspect',
      parameters: { type: 'object', properties: {} },
    });
    await h.emit('context_with_system', { messages }, h.ctx);
    await h.ask('-r inspect');
    assert.equal(calls, hint === true ? 1 : 0);
    const result = h.requests[1].context.messages.at(-1);
    if (hint === true) assert.equal(result.content[0].text, 'inspected');
    else assert.match(result.content[0].text, /read-only/);
  }
});

test('btw: symlink aliases share overlap confirmation in both directions', async () => {
  const dir = mkdtempSync(join(process.cwd(), '.btw-test-'));
  try {
    const target = join(dir, 'target.ts');
    const alias = join(dir, 'alias.ts');
    writeFileSync(target, 'original');
    symlinkSync(target, alias);
    for (const [main, side] of [
      [target, alias],
      [alias, target],
    ]) {
      for (const name of ['write', 'edit']) {
        const h = harness([
          assistant([{ type: 'toolCall', id: 'w1', name, arguments: { path: side } }], 'toolUse'),
          assistant([{ type: 'text', text: 'done' }]),
        ]);
        const messages = structuredClone(observed);
        messages[0].toolsAdded.push({ name: 'edit', description: 'Edit', parameters: schema });
        await h.emit('context_with_system', { messages }, h.ctx);
        await h.emit('tool_result', { toolName: name, input: { path: main }, isError: false }, h.ctx);
        let confirmations = 0;
        h.ctx.hasUI = true;
        h.ctx.ui.confirm = async () => {
          confirmations++;
          return false;
        };
        await h.ask('change file');
        assert.equal(confirmations, 1);
        assert.equal(h.requests[1].context.messages.at(-1).isError, true);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('btw: codemode runs with nested read-only checks and no opaque overlap tracking', async () => {
  for (const readonly of [true, false]) {
    const h = harness([
      assistant([{ type: 'toolCall', id: 'k1', name: 'codemode', arguments: {} }], 'toolUse'),
      assistant([{ type: 'text', text: 'blocked' }]),
    ]);
    const messages = structuredClone(observed);
    messages[0].toolsAdded.push({
      name: 'codemode',
      description: 'JS',
      parameters: { type: 'object', properties: {} },
    });
    await h.emit('context_with_system', { messages }, h.ctx);
    await h.emit('tool_result', { toolName: 'codemode', input: {}, isError: false }, h.ctx);
    await h.emit('tool_result', { toolName: 'write', input: { path: 'x' }, isError: false }, h.ctx);
    await h.ask(readonly ? '-r write directly' : 'write directly');
    assert.equal(h.codemodeIds.length, 1);
    assert.match(
      h.requests[1].context.messages.at(-1).content[0].text,
      readonly ? /nested blocked: bash is blocked/ : /nested ran/,
    );
  }
});

test('btw: explicit writers ask before overlapping main edits', async () => {
  for (const allowed of [false, true]) {
    const h = harness([
      assistant([{ type: 'toolCall', id: 'b1', name: 'write', arguments: { path: 'x.ts' } }], 'toolUse'),
      assistant([{ type: 'text', text: 'done' }]),
    ]);
    const messages = structuredClone(observed);
    await h.emit('context_with_system', { messages }, h.ctx);
    await h.emit(
      'tool_result',
      { toolName: 'edit', input: { path: 'x.ts' }, parentToolCallId: 'main-codemode/1', isError: false },
      h.ctx,
    );
    let confirmations = 0;
    h.ctx.hasUI = true;
    h.ctx.ui.confirm = async () => {
      confirmations++;
      return allowed;
    };
    await h.ask('overwrite x.ts');
    assert.equal(confirmations, 1);
    const result = h.requests[1].context.messages.at(-1);
    assert.equal(result.isError, !allowed);
  }
});

test('btw: read-only blocks code_exec at call time without hiding its declaration', async () => {
  const h = harness([
    assistant([{ type: 'toolCall', id: 'e1', name: 'code_exec', arguments: { code: 'write directly' } }], 'toolUse'),
    assistant([{ type: 'text', text: 'blocked' }]),
  ]);
  const messages = structuredClone(observed);
  messages[0].toolsAdded.push({
    name: 'code_exec',
    description: 'Host script',
    parameters: { type: 'object', properties: { code: { type: 'string' } } },
  });
  await h.emit('context_with_system', { messages }, h.ctx);
  await h.ask('-r write directly');
  assert.ok(getCurrentTools(h.requests[0].context.messages).some((tool: Any) => tool.name === 'code_exec'));
  const result = h.requests[1].context.messages.at(-1);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /code_exec is blocked/);
});

test('btw: unknown nonempty declarations preserve observed tools', async () => {
  const h = harness([assistant([{ type: 'text', text: 'ok' }])]);
  await h.emit('context_with_system', { messages: observed }, h.ctx);
  await h.emit('before_provider_request', { payload: { tools: [{ unknown: 'shape' }] } }, h.ctx);
  await h.ask('why?');
  assert.deepEqual(
    getCurrentTools(h.requests[0].context.messages).map((tool: Any) => tool.name),
    ['read', 'write'],
  );
});

test('btw: empty declarations hide every tool', async () => {
  const h = harness([assistant([{ type: 'text', text: 'ok' }])]);
  await h.emit('context_with_system', { messages: observed }, h.ctx);
  await h.emit('before_provider_request', { payload: { tools: [] } }, h.ctx);
  await h.ask('why?');
  assert.deepEqual(getCurrentTools(h.requests[0].context.messages), []);
  assert.equal(declaredNames({ unknown: [] }), undefined);
  assert.deepEqual(declaredNames({ tools: [] }), new Set());
  assert.equal(declaredNames({ tools: [{ unknown: 'shape' }] }), undefined);
});
