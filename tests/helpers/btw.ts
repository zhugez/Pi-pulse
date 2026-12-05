import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import {
	BRIDGE,
	SCOPE,
} from '../../extensions/btw/fork.ts';
import registerBtw from '../../extensions/btw/index.ts';

export type Any = any;

export const schema = { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] };

export const usage = {
  input: 10,
  output: 5,
  cacheRead: 90,
  cacheWrite: 0,
  totalTokens: 105,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
};

export function assistant(content: Any[], stopReason = 'stop'): Any {
  return { role: 'assistant', content, api: 'faux', provider: 'faux', model: 'm', usage, stopReason, timestamp: 3 };
}

export function reply(message: Any) {
  const stream = createAssistantMessageEventStream();
  stream.push({ type: 'start', partial: message } as Any);
  stream.push({ type: 'done', reason: message.stopReason, message } as Any);
  return stream;
}

export const observed: Any[] = [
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

export function harness(replies: Any[], extraTools: Any[] = []) {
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
