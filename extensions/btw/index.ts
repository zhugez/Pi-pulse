import { resolve } from 'node:path';

import {
  runAgentLoop,
  type AgentEvent,
  type AgentMessage,
  type AgentTool,
  type AgentToolCallOutcome,
  type AgentToolResult,
  type AgentToolUpdateCallback,
} from '@earendil-works/pi-agent-core';
import { getCurrentTools, type AssistantMessage, type UserMessage } from '@earendil-works/pi-ai';
import {
  buildSessionContext,
  convertToLlm,
  getMarkdownTheme,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type Theme,
  type ToolCallEvent,
  type ToolCallEventResult,
  type ToolLoadout,
  type ToolResultEvent,
} from '@earendil-works/pi-coding-agent';
import { Markdown, truncateToWidth, type Component, type TUI } from '@earendil-works/pi-tui';
import { Type } from 'typebox';

import {
  BRIDGE,
  closeToolCalls,
  declaredNames,
  NOTICE,
  isReadOnly,
  questionText,
  READONLY_TAG,
  refusal,
  SCOPE,
  sideTools,
  stripTools,
  threadNotes,
  type ToolRunner,
} from './fork.ts';

export const MAX_ROUNDS = 24;
const WRITERS = new Set(['write', 'edit']);
const NO_MAIN_REPLY = 'No assistant message issued this call';

type Run = {
  controller: AbortController;
  readonly: boolean;
  messages: AgentMessage[];
  partial?: AssistantMessage;
  tool?: string;
};
type Request = { name: string; args: unknown; onUpdate?: AgentToolUpdateCallback };

export function parseArgs(args: string): { question: string; readonly: boolean } {
  const match = /^-r(?:\s+|$)/.exec(args.trim());
  return match
    ? { question: args.trim().slice(match[0].length).trim(), readonly: true }
    : { question: args.trim(), readonly: false };
}

export function usageLine(added: readonly AgentMessage[], source: string): string {
  const replies = added.filter((message): message is AssistantMessage => message.role === 'assistant');
  const failed = replies.findLast((message) => message.stopReason === 'error' || message.stopReason === 'aborted');
  if (failed) return failed.stopReason === 'aborted' ? 'stopped' : `error: ${failed.errorMessage ?? 'request failed'}`;
  const first = replies[0]?.usage;
  if (!first) return source;
  const cost = replies.reduce((sum, message) => sum + (message.usage.cost?.total ?? 0), 0);
  return `${source} · cache ${first.cacheRead}/${first.input + first.cacheRead} · $${cost.toFixed(4)}`;
}

function shown(message: AgentMessage): string[] {
  if (message.role === 'user') return [`**› ${questionText(message)}**`];
  if (message.role === 'toolResult') return message.isError ? [`\`✗ ${message.toolName}\``] : [];
  if (message.role !== 'assistant') return [];
  return message.content.flatMap((part) => {
    if (part.type === 'toolCall') return [`\`⚙ ${part.name}\``];
    return part.type === 'text' && part.text.trim() ? [part.text] : [];
  });
}

function promptFor(question: string, readonly: boolean, first: boolean): UserMessage {
  const text = `${first ? `${NOTICE}\n\n` : ''}${readonly ? READONLY_TAG : ''}${question}`;
  return { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() };
}

const transcript = (messages: readonly AgentMessage[]) => messages.flatMap(shown).join('\n\n');
const settled = (message: AgentMessage) =>
  message.role !== 'assistant' || (message.stopReason !== 'error' && message.stopReason !== 'aborted');
const filePath = (cwd: string, value: unknown) =>
  typeof value === 'string' && value ? resolve(cwd, value) : undefined;
const isSide = (event: { parentToolCallId?: string }) => event.parentToolCallId?.startsWith(SCOPE) === true;
const failure = (text: string): AgentToolResult<unknown> => ({
  content: [{ type: 'text', text }],
  details: undefined,
  isError: true,
});

class SideChat {
  observed: AgentMessage[] | undefined;
  declared: Set<string> | undefined;
  awaitingPayload = false;
  gained: AgentMessage[] = [];
  thread: AgentMessage[] = [];
  run: Run | undefined;
  status = '';
  visible = false;
  tui: TUI | undefined;
  loadout: ToolLoadout | undefined;
  calls = 0;
  context: ExtensionContext | undefined;
  readonly touched = new Set<string>();
  readonly requests = new WeakMap<object, Request>();

  constructor(private readonly pi: ExtensionAPI) {}

  render() {
    this.tui?.requestRender();
  }

  // Only token objects made by runTool delegate; a model-issued call carries plain JSON.
  async delegate(
    token: object,
    signal: AbortSignal | undefined,
    executeTool: (name: string, args: unknown, options: object) => Promise<AgentToolCallOutcome>,
  ) {
    const request = this.requests.get(token);
    if (!request) throw new Error(`${BRIDGE} is internal to /btw.`);
    this.requests.delete(token);
    return {
      content: [],
      details: await executeTool(request.name, request.args, { signal, onUpdate: request.onUpdate }),
    };
  }

  runTool: ToolRunner = async (name, args, signal, onUpdate) => {
    this.setTool(name);
    try {
      return this.loadout?.getExposure(name) === 'model-only'
        ? await this.runDirect(name, args, signal, onUpdate)
        : await this.runNested(name, args, signal, onUpdate);
    } finally {
      this.setTool(undefined);
    }
  };

  // Pi's nested-call API refuses model-only tools such as codemode. They run as a model call would,
  // with an id under SCOPE, so every call they make reaches the tool_call hook as a side call.
  async runDirect(...[name, args, signal, onUpdate]: Parameters<ToolRunner>) {
    const tool = this.loadout?.registered.find((candidate) => candidate.name === name);
    const blocked = await this.checkOperation(name, args, this.context!);
    const reason = blocked?.reason;
    if (!tool || reason) return failure(reason ?? `${name} is not available to /btw.`);
    return tool.execute(`${SCOPE}/${++this.calls}`, args as never, signal, onUpdate) as Promise<
      AgentToolResult<unknown>
    >;
  }

  async runNested(...[name, args, signal, onUpdate]: Parameters<ToolRunner>) {
    const bridge = this.loadout?.registered.find((tool) => tool.name === BRIDGE);
    if (!bridge) return failure(`/btw tools need the ${BRIDGE} tool to be active.`);
    const token = {};
    this.requests.set(token, { name, args, onUpdate });
    try {
      const outcome = (await bridge.execute(SCOPE, token as never, signal)).details as AgentToolCallOutcome;
      if (!outcome.isError) return outcome.result;
      const text = outcome.result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
      const hint = 'Tools work in /btw after the main agent has replied once. Tell the user; do not retry.';
      const content = text === NO_MAIN_REPLY ? [{ type: 'text' as const, text: hint }] : outcome.result.content;
      return { ...outcome.result, content, isError: true } as AgentToolResult<unknown>;
    } finally {
      this.requests.delete(token);
    }
  }

  setTool(name: string | undefined) {
    if (this.run) this.run.tool = name;
    this.render();
  }

  header(): string {
    const run = this.run;
    const state = run ? (run.tool ? `running ${run.tool}` : 'working') : this.status;
    const keys = '/btw:stop · /btw:clear · /btw:inject · /btw hides';
    return ['btw', run?.readonly && 'read-only', state, keys].filter(Boolean).join(' · ');
  }

  panel(theme: Theme): Component {
    return {
      render: (width: number) => {
        const run = this.run;
        const messages = [...this.thread, ...(run?.messages ?? []), ...(run?.partial ? [run.partial] : [])];
        const body = new Markdown(transcript(messages), 1, 0, getMarkdownTheme()).render(width);
        const rows = Math.max(6, Math.floor((process.stdout.rows || 30) * 0.4));
        return [truncateToWidth(theme.fg('accent', this.header()), width), ...body.slice(-rows)];
      },
      invalidate() {},
    };
  }

  show(ctx: ExtensionContext, on: boolean) {
    this.visible = on;
    if (ctx.mode !== 'tui') return;
    ctx.ui.setWidget('btw', on ? (tui: TUI, theme: Theme) => ((this.tui = tui), this.panel(theme)) : undefined);
  }

  mainTranscript(ctx: ExtensionContext): AgentMessage[] {
    if (this.observed) return stripTools([...this.observed, ...this.gained], this.hiddenTools());
    const messages = buildSessionContext(ctx.sessionManager.getEntries(), ctx.sessionManager.getLeafId())
      .messages as AgentMessage[];
    if (messages.some((message) => message.role === 'system')) return stripTools(messages, new Set());
    return [{ role: 'system', content: ctx.getSystemPrompt(), timestamp: Date.now() }, ...messages];
  }

  /** Declarations the observed transcript has but the main request left out; unknown payload shapes hide nothing. */
  hiddenTools(): Set<string> {
    const declared = this.declared;
    if (!this.observed || declared === undefined) return new Set();
    return new Set(
      getCurrentTools(this.observed)
        .map((tool) => tool.name)
        .filter((name) => !declared.has(name)),
    );
  }

  async ask(question: string, readonly: boolean, ctx: ExtensionCommandContext) {
    this.context = ctx;
    const model = ctx.model;
    if (!model) return ctx.ui.notify('/btw needs a selected model.', 'error');
    const source = this.observed ? 'observed' : 'rebuilt';
    const main = closeToolCalls(this.mainTranscript(ctx));
    const prompt = promptFor(question, readonly, this.thread.length === 0);
    const run: Run = { controller: new AbortController(), readonly, messages: [] };
    const level = this.pi.getThinkingLevel();
    this.run = run;
    this.show(ctx, true);
    try {
      await runAgentLoop(
        [prompt],
        { messages: [...main, ...closeToolCalls(this.thread)], tools: sideTools(main, this.runTool) },
        {
          model,
          convertToLlm,
          reasoning: level === 'off' ? undefined : level,
          sessionId: ctx.sessionManager.getSessionId(),
        },
        this.recorder(run),
        run.controller.signal,
        (requestModel, context, options) => ctx.modelRegistry.streamSimple(requestModel, context, options),
      );
      this.status = usageLine(run.messages, source);
    } catch (error) {
      this.status = `error: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (this.run === run) this.finish(run, ctx);
  }

  finish(run: Run, ctx: ExtensionContext) {
    this.thread = [...closeToolCalls(this.thread), ...run.messages.filter(settled)];
    this.run = undefined;
    this.render();
    if (ctx.mode === 'tui') return;
    const answer = transcript(run.messages.filter((message) => message.role === 'assistant'));
    ctx.ui.notify(`${answer}\n[${this.status}]`, 'info');
  }

  recorder(run: Run) {
    let rounds = 0;
    return (event: AgentEvent) => {
      if (event.type === 'message_update' && event.message.role === 'assistant') run.partial = event.message;
      if (event.type === 'message_end') {
        run.partial = undefined;
        run.messages.push(event.message);
      }
      if (event.type === 'turn_end' && ++rounds >= MAX_ROUNDS) run.controller.abort();
      this.render();
    };
  }

  clear(ctx: ExtensionContext) {
    this.run?.controller.abort();
    this.run = undefined;
    this.thread = [];
    this.status = '';
    this.show(ctx, false);
  }

  reset(ctx: ExtensionContext) {
    this.clear(ctx);
    this.forget();
    this.touched.clear();
  }

  forget() {
    this.observed = undefined;
    this.declared = undefined;
    this.awaitingPayload = false;
    this.gained = [];
  }

  async checkCall(event: ToolCallEvent, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    if (!isSide(event)) return undefined;
    return this.checkOperation(event.toolName, event.input, ctx);
  }

  async checkOperation(name: string, input: unknown, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    const info = this.pi.getAllTools().find((tool) => tool.name === name);
    const hint = info?.annotations?.readOnlyHint;
    const reason = refusal(name, this.run?.readonly ?? true, hint);
    if (reason) return { block: true, reason };
    if (isReadOnly(name, hint)) return undefined;
    const path = WRITERS.has(name) ? filePath(ctx.cwd, (input as Record<string, unknown>)?.path) : undefined;
    return this.checkOverlap(path, ctx);
  }

  async checkOverlap(path: string | undefined, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    if (!this.touched.size || (path && !this.touched.has('*') && !this.touched.has(path))) return undefined;
    const target = path ?? 'files (this tool does not declare its write targets)';
    const allowed =
      ctx.hasUI && (await ctx.ui.confirm('/btw', `The main agent changed ${target}. Allow this /btw operation?`));
    return allowed
      ? undefined
      : { block: true, reason: `The main agent changed ${target} and the user did not allow this /btw operation.` };
  }

  noteResult(event: ToolResultEvent, ctx: ExtensionContext) {
    if (isSide(event)) return;
    const info = this.pi.getAllTools().find((tool) => tool.name === event.toolName);
    if (isReadOnly(event.toolName, info?.annotations?.readOnlyHint)) return;
    const path = WRITERS.has(event.toolName) ? filePath(ctx.cwd, event.input.path) : undefined;
    this.touched.add(path ?? '*');
  }
}

export default function btw(pi: ExtensionAPI): void {
  const side = new SideChat(pi);

  pi.registerTool({
    name: BRIDGE,
    label: 'btw',
    description: 'Internal executor for /btw side questions.',
    exposure: 'model-only',
    parameters: Type.Object({}),
    prepareLoadout(loadout) {
      side.loadout = loadout;
      return { hiddenDeclarations: [BRIDGE] };
    },
    execute: (_id, token, signal, _onUpdate, ctx) => side.delegate(token, signal, ctx.executeTool.bind(ctx)),
  });

  pi.on('context_with_system', (event) => {
    side.observed = [...event.messages];
    side.gained = [];
    side.awaitingPayload = true;
  });
  pi.on('before_provider_request', (event) => {
    if (!side.awaitingPayload) return;
    side.declared = declaredNames(event.payload);
    side.awaitingPayload = false;
  });
  pi.on('message_end', (event) => {
    if (side.observed) side.gained.push(event.message);
  });
  pi.on('session_start', (_event, ctx) => side.reset(ctx));
  pi.on('session_tree', () => side.forget());
  pi.on('session_shutdown', () => side.run?.controller.abort());
  pi.on('tool_call', (event, ctx) => side.checkCall(event, ctx));
  pi.on('tool_result', (event, ctx) => side.noteResult(event, ctx));

  pi.registerCommand('btw', {
    description:
      'Ask a side question; the main thread never sees it. -r: read-only. No question: show or hide the panel.',
    handler: async (args, ctx) => {
      const { question, readonly } = parseArgs(args);
      if (!question) return side.show(ctx, !side.visible);
      if (side.run) return ctx.ui.notify('/btw is still answering. Use /btw:stop first.', 'warning');
      void side.ask(question, readonly, ctx);
    },
  });
  pi.registerCommand('btw:stop', {
    description: 'Stop the running /btw answer. The main agent keeps going.',
    handler: async () => side.run?.controller.abort(),
  });
  pi.registerCommand('btw:clear', {
    description: 'Forget the /btw thread and hide its panel.',
    handler: async (_args, ctx) => side.clear(ctx),
  });
  pi.registerCommand('btw:inject', {
    description: 'Send the /btw questions and answers to the main agent.',
    handler: async (_args, ctx) => {
      const notes = threadNotes(side.thread);
      if (!notes) return ctx.ui.notify('The /btw thread is empty.', 'warning');
      pi.sendUserMessage(
        `Notes from my /btw side conversation:\n\n${notes}`,
        ctx.isIdle() ? undefined : { deliverAs: 'followUp' },
      );
    },
  });
}
