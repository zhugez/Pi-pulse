import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { createAssistantMessageEventStream, getCurrentTools, normalizeContext } from '@earendil-works/pi-ai';
import { convertToLlm } from '@earendil-works/pi-coding-agent';

import {
  BRIDGE,
  closeToolCalls,
  declaredNames,
  NOTICE,
  refusal,
  SCOPE,
  stripTools,
  threadNotes,
} from '../extensions/btw/fork.ts';
import registerBtw, { parseArgs, usageLine } from '../extensions/btw/index.ts';

type Any = any;
const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] };
const usage = {
  input: 10,
  output: 5,
  cacheRead: 90,
  cacheWrite: 0,
  totalTokens: 105,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
};

function assistant(content: Any[], stopReason = 'stop'): Any {
  return { role: 'assistant', content, api: 'faux', provider: 'faux', model: 'm', usage, stopReason, timestamp: 3 };
}

function reply(message: Any) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message } as Any);
  stream.push({ type: 'done', reason: message.stopReason, message } as Any);
  return stream;
}

const observed: Any[] = [
  {
    role: 'system',
    content: 'SYS',
    toolsAdded: [
      { name: 'read', description: 'Read a file', parameters: schema },
      { name: 'write', description: 'Write a file', parameters: schema },
      { name: BRIDGE, description: 'internal', parameters: { type: 'object', properties: {} } },
    ],
    timestamp: 1,
  },
  { role: 'user', content: [{ type: 'text', text: 'build it' }], timestamp: 2 },
];
const mainReply = assistant([{ type: 'text', text: 'working on it' }]);

function harness(replies: Any[], extraTools: Any[] = []) {
  const handlers = new Map<string, Any[]>();
  const commands = new Map<string, Any>();
  const tools = new Map<string, Any>();
  const sent: Any[] = [];
  const notes: string[] = [];
  const requests: Any[] = [];
  const executed: Any[] = [];
  const emit = async (name: string, event: Any, ctx: Any) => {
    let result: Any;
    for (const handler of handlers.get(name) ?? []) result = (await handler(event, ctx)) ?? result;
    return result;
  };
  const pi: Any = {
    on: (name: string, handler: Any) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    registerTool: (tool: Any) => tools.set(tool.name, tool),
    registerCommand: (name: string, options: Any) => commands.set(name, options),
    getThinkingLevel: () => 'off',
    getAllTools: () => extraTools,
    sendUserMessage: (...args: Any[]) => sent.push(args),
  };
  const ctx: Any = {
    hasUI: false,
    mode: 'print',
    cwd: '/w',
    model: { provider: 'faux', id: 'm', api: 'faux' },
    isIdle: () => true,
    getSystemPrompt: () => 'SYS',
    sessionManager: { getSessionId: () => 'S1', getEntries: () => [], getLeafId: () => null },
    ui: { notify: (text: string) => notes.push(text), setWidget() {}, confirm: async () => false },
    modelRegistry: {
      streamSimple: (_model: Any, context: Any, options: Any) => {
        requests.push({ context: structuredClone(context), options });
        return reply(replies.shift());
      },
    },
  };
  const toolCtx: Any = {
    executeTool: async (name: string, args: Any) => {
      executed.push(name);
      const blocked = await emit(
        'tool_call',
        { toolName: name, input: args, toolCallId: `${SCOPE}/1`, parentToolCallId: SCOPE },
        ctx,
      );
      const text = blocked?.block ? blocked.reason : 'file body';
      return {
        toolCall: { type: 'toolCall', id: 'x', name, arguments: args },
        result: { content: [{ type: 'text', text }], details: undefined },
        isError: !!blocked?.block,
      };
    },
  };
  const codemodeIds: string[] = [];
  const codemode = {
    name: 'codemode',
    execute: async (id: string) => {
      codemodeIds.push(id);
      const event = { toolName: 'bash', input: { command: 'touch x' }, toolCallId: `${id}/1`, parentToolCallId: id };
      const blocked = await emit('tool_call', event, ctx);
      const text = blocked?.block ? `nested blocked: ${blocked.reason}` : 'nested ran';
      return { content: [{ type: 'text', text }], details: undefined };
    },
  };
  registerBtw(pi);
  const bridge = tools.get(BRIDGE);
  bridge.prepareLoadout({
    registered: [
      {
        name: BRIDGE,
        execute: (id: string, params: Any, signal: Any) => bridge.execute(id, params, signal, undefined, toolCtx),
      },
      codemode,
      ...extraTools,
    ],
    getExposure: (name: string) =>
      name === BRIDGE || name === 'codemode' || extraTools.some((tool) => tool.name === name) ? 'model-only' : 'direct',
  });
  const ask = async (args: string) => {
    const before = notes.length;
    await commands.get('btw').handler(args, ctx);
    for (let i = 0; notes.length === before && i < 1000; i++) await new Promise((resolve) => setImmediate(resolve));
    return notes.at(-1)!;
  };
  return { emit, commands, sent, notes, requests, executed, codemodeIds, ctx, ask };
}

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

test('btw: helpers parse flags, strip the bridge, close open calls and refuse side effects', () => {
  assert.deepEqual(parseArgs('  -r  why? '), { question: 'why?', readonly: true });
  assert.deepEqual(parseArgs('-rf is a flag'), { question: '-rf is a flag', readonly: false });
  assert.deepEqual(
    getCurrentTools(stripTools(observed, new Set()) as Any).map((tool) => tool.name),
    ['read', 'write'],
  );
  const open = closeToolCalls([assistant([{ type: 'toolCall', id: 'a', name: 'bash', arguments: {} }], 'toolUse')]);
  assert.equal(open.length, 2);
  assert.deepEqual([(open[1] as Any).role, (open[1] as Any).toolCallId], ['toolResult', 'a']);
  assert.match(refusal('tool_search', false)!, /main session/);
  assert.match(refusal('bash', true)!, /read-only/);
  assert.equal(refusal('codemode', true), undefined);
  assert.match(refusal('code_exec', true)!, /read-only/);
  assert.match(refusal('code_exec', true, true)!, /read-only/);
  assert.equal(refusal('mcp__docs__search', true, true), undefined);
  assert.equal(refusal('bash', false), undefined);
  assert.equal(usageLine([assistant([], 'aborted')], 'observed'), 'stopped');
});

test('btw: a side question extends the observed main request and runs tools through the main session', async () => {
  const h = harness([
    assistant([{ type: 'toolCall', id: 'c1', name: 'read', arguments: { path: 'a.ts' } }], 'toolUse'),
    assistant([{ type: 'text', text: 'It is a.ts.' }]),
    assistant([{ type: 'text', text: 'Yes.' }]),
  ]);
  await h.emit('context_with_system', { messages: observed }, h.ctx);
  await h.emit('message_end', { message: mainReply }, h.ctx);

  const note = await h.ask('which file?');
  assert.match(note, /It is a\.ts\./);
  assert.match(note, /observed · cache 90\/100/);
  assert.deepEqual(h.executed, ['read']);

  const mainPrefix = normalizeContext({
    messages: convertToLlm(stripTools([...observed, mainReply], new Set()) as Any),
  }).messages;
  const first = h.requests[0];
  assert.equal(first.options.sessionId, 'S1');
  assert.deepEqual(first.context.messages.slice(0, mainPrefix.length), structuredClone(mainPrefix));
  const question = first.context.messages[mainPrefix.length];
  assert.equal(question.role, 'user', 'no tool declaration is inserted after the main prefix');
  assert.ok(question.content[0].text.startsWith(NOTICE));
  assert.deepEqual(
    getCurrentTools(first.context.messages).map((tool: Any) => tool.name),
    ['read', 'write'],
  );

  await h.ask('sure?');
  const [, second, third] = h.requests;
  assert.deepEqual(
    third.context.messages.slice(0, second.context.messages.length),
    second.context.messages,
    'a follow-up replays the thread as a prefix',
  );
  assert.ok(!third.context.messages.at(-1).content[0].text.startsWith(NOTICE));

  assert.deepEqual(h.sent, [], 'asking never writes to the main thread');
  await h.commands.get('btw:inject').handler('', h.ctx);
  assert.equal(h.sent.length, 1);
  assert.match(h.sent[0][0], /Q: which file\?\n\nA: It is a\.ts\.\n\nQ: sure\?\n\nA: Yes\./);
});

test('btw: read-only questions, files the main agent changed and main tool calls', async () => {
  const h = harness([
    assistant([{ type: 'toolCall', id: 'w1', name: 'write', arguments: { path: 'x.ts' } }], 'toolUse'),
    assistant([{ type: 'text', text: 'blocked' }]),
    assistant([{ type: 'toolCall', id: 'w2', name: 'write', arguments: { path: 'x.ts' } }], 'toolUse'),
    assistant([{ type: 'text', text: 'blocked again' }]),
  ]);
  await h.emit('context_with_system', { messages: observed }, h.ctx);
  assert.equal(
    await h.emit('tool_call', { toolName: 'write', input: { path: 'x.ts' }, toolCallId: 't1' }, h.ctx),
    undefined,
  );
  await h.emit('tool_result', { toolName: 'write', input: { path: 'x.ts' }, toolCallId: 't1', isError: false }, h.ctx);

  await h.ask('-r change x.ts');
  const readonlyResult = h.requests[1].context.messages.at(-1);
  assert.equal(readonlyResult.role, 'toolResult');
  assert.match(readonlyResult.content[0].text, /read-only/);

  await h.ask('change x.ts');
  assert.match(h.requests[3].context.messages.at(-1).content[0].text, /main agent changed \/w\/x\.ts/);
  assert.match(threadNotes([h.requests[3].context.messages.at(-3)]), /Q: change x\.ts/);
});

test('btw: payload declarations decide hidden tools, and codemode runs directly as a side call', async () => {
  const responses = {
    tools: [],
    input: [
      { type: 'additional_tools', tools: [{ type: 'function', name: 'codemode', parameters: {} }] },
      { type: 'function_call', name: 'bash', arguments: '{}' },
    ],
  };
  assert.deepEqual([...declaredNames(responses)!], ['codemode']);
  assert.deepEqual([...declaredNames({ tools: [{ name: 'read', input_schema: {} }] })!], ['read']);
  assert.deepEqual(
    [...declaredNames({ tools: [{ type: 'function', function: { name: 'ls', parameters: {} } }] })!],
    ['ls'],
  );

  const h = harness([
    assistant([{ type: 'toolCall', id: 'k1', name: 'codemode', arguments: { code: 'x' } }], 'toolUse'),
    assistant([{ type: 'text', text: 'done' }]),
  ]);
  const withCodemode = structuredClone(observed);
  withCodemode[0].toolsAdded.push({
    name: 'codemode',
    description: 'Run JS',
    parameters: { type: 'object', properties: { code: { type: 'string' } } },
  });
  await h.emit('context_with_system', { messages: withCodemode }, h.ctx);
  await h.emit('before_provider_request', { payload: responses }, h.ctx);
  await h.emit('before_provider_request', { payload: { tools: [] } }, h.ctx);

  await h.ask('-r touch x through codemode');
  assert.deepEqual(
    getCurrentTools(h.requests[0].context.messages).map((tool: Any) => tool.name),
    ['codemode'],
  );
  assert.equal(h.codemodeIds.length, 1);
  assert.ok(h.codemodeIds[0].startsWith(`${SCOPE}/`));
  assert.match(h.requests[1].context.messages.at(-1).content[0].text, /nested blocked: bash is blocked/);
  assert.deepEqual(h.executed, [], 'codemode does not go through the nested-call API');
});
