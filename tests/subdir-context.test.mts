import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { ExtensionRunner } from '@earendil-works/pi-coding-agent';

import registerSubdirContext, { contextFilesFor } from '../extensions/subdir-context/index.ts';

function tree(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pulse-subdir-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (path: string, body: string) => {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), body);
  };
  put('AGENTS.md', 'root rules');
  put('a/AGENTS.md', 'a rules');
  put('a/b/CLAUDE.md', 'b rules');
  put('a/b/AGENTS.override.md', 'b override');
  put('a/b/c.txt', 'data');
  put('a/node_modules/dep/AGENTS.md', 'dependency rules');
  put('a/node_modules/dep/index.js', 'code');
  return root;
}

function harness(cwd: string) {
  const handlers = new Map<string, ((event: unknown, ctx: unknown) => unknown)[]>();
  registerSubdirContext({ on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => {
    handlers.set(name, [...(handlers.get(name) ?? []), fn]);
  } } as never);
  const runner = new ExtensionRunner([{ path: 'subdir-context', handlers }] as never, {} as never, cwd, {} as never, {} as never);
  const entries: unknown[] = [];
  runner.createContext = () => ({ cwd, sessionManager: { buildContextEntries: () => entries } }) as never;
  let id = 0;
  const result = async (toolName: string, input: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
    const event = { type: 'tool_result', toolName, toolCallId: 'call-' + ++id, input, content: [{ type: 'text', text: 'body' }], isError: false, details: undefined, ...extra };
    const patch = await runner.emitToolResult(event as never);
    const content = (patch?.content ?? event.content) as { type: string; text: string }[];
    entries.push({ type: 'message', message: { role: 'toolResult', content } });
    return { patch, text: content.map(part => part.text).join('\n') };
  };
  const turn = () => runner.emit({ type: 'turn_start' } as never);
  return { result, turn, entries };
}

test('subdir-context: finds context files below the cwd, outermost first, skipping dependencies', t => {
  const root = tree(t);
  assert.deepEqual(contextFilesFor(join(root, 'a/b/c.txt'), root, join(root, 'agent')), [join(root, 'a/AGENTS.md'), join(root, 'a/b/AGENTS.override.md')]);
  assert.deepEqual(contextFilesFor(join(root, 'a/node_modules/dep/index.js'), root, join(root, 'agent')), [join(root, 'a/AGENTS.md')]);
  assert.deepEqual(contextFilesFor(join(root, 'c.txt'), root), [], 'missing files add nothing');
  assert.deepEqual(contextFilesFor(join(root, 'a/b/c.txt'), join(root, 'a/b')), [], 'the cwd and its ancestors are already loaded by Pi');
  assert.deepEqual(contextFilesFor(join(root, 'a/AGENTS.md'), join(root, 'a'), join(root, 'a')), []);
});

test('subdir-context: a read adds each context file once while it stays in context', async t => {
  const root = tree(t);
  const h = harness(root);
  const first = await h.result('read', { path: 'a/b/c.txt' });
  assert.match(first.text, /^body\n/);
  assert.match(first.text, /a rules[\s\S]*b override/);
  assert.doesNotMatch(first.text, /root rules|b rules|dependency rules/);
  await h.turn();
  assert.equal((await h.result('read', { path: '@a/b/c.txt' })).patch, undefined, 'already in context');
  h.entries.length = 0;
  await h.turn();
  assert.match((await h.result('read', { path: join(root, 'a/b/c.txt') })).text, /b override/, 'compaction or a branch switch dropped it');
});

test('subdir-context: parallel reads in one turn add a file once', async t => {
  const root = tree(t);
  const h = harness(root);
  const [one, two] = await Promise.all([h.result('read', { path: 'a/b/c.txt' }), h.result('read', { path: 'a/b/c.txt' })]);
  assert.equal([one.patch, two.patch].filter(Boolean).length, 1);
});

test('subdir-context: nested reads stay unchanged and attach to the calling tool result', async t => {
  const root = tree(t);
  const h = harness(root);
  const nested = await h.result('read', { path: 'a/b/c.txt' }, { toolCallId: 'script/1', parentToolCallId: 'script' });
  assert.equal(nested.patch, undefined);
  const deeper = await h.result('read', { path: 'a/node_modules/dep/index.js' }, { toolCallId: 'script/2/1', parentToolCallId: 'script/2' });
  assert.equal(deeper.patch, undefined);
  const parent = await h.result('codemode', { code: '...' }, { toolCallId: 'script', structuredContent: { ok: true } });
  assert.match(parent.text, /a rules[\s\S]*b override/);
  assert.equal((parent.text.match(/a rules/g) ?? []).length, 1);
  assert.deepEqual(parent.patch?.structuredContent, { ok: true });
});

test('subdir-context: failed reads, other tools and PI_SUBDIR_CONTEXT=0 add nothing', async t => {
  const root = tree(t);
  const h = harness(root);
  assert.equal((await h.result('read', { path: 'a/b/c.txt' }, { isError: true })).patch, undefined);
  assert.equal((await h.result('bash', { path: 'a/b/c.txt' })).patch, undefined);
  assert.equal((await h.result('read', { path: '../outside.txt' })).patch, undefined);
  process.env.PI_SUBDIR_CONTEXT = '0';
  t.after(() => { delete process.env.PI_SUBDIR_CONTEXT; });
  assert.equal((await h.result('read', { path: 'a/b/c.txt' })).patch, undefined);
});
