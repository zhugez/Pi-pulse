import {
  runAgentLoop,
  type AgentEvent,
  type AgentMessage,
  type AgentToolCallOutcome,
  type AgentToolResult,
} from '@earendil-works/pi-agent-core';
import { getCurrentTools } from '@earendil-works/pi-ai';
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
import { Markdown, type Component, type TUI } from '@earendil-works/pi-tui';

import { BOX_PADDING, boxHints, boxTitle, CHARM, renderBox, type PanelTheme } from '../shared/ui/index.ts';
import { BRIDGE, closeToolCalls, refusal, SCOPE, sideTools, stripTools, type ToolRunner } from './fork.ts';
import {
  failure,
  filePath,
  isSide,
  MAX_ROUNDS,
  NO_MAIN_REPLY,
  promptFor,
  settled,
  transcript,
  usageLine,
  WRITERS,
  type Request,
  type Run,
} from './helpers.ts';

export class SideChat {
  observed: AgentMessage[] | undefined;
  declared: Set<string> | undefined;
  awaitingPayload = false;
  gained: AgentMessage[] = [];
  thread: AgentMessage[] = [];
  run: Run | undefined;
  status = '';
  modelId = '';
  visible = false;
  tui: TUI | undefined;
  loadout: ToolLoadout | undefined;
  calls = 0;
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
    const info = this.pi.getAllTools().find((candidate) => candidate.name === name);
    const reason = refusal(name, this.run?.readonly ?? true, info?.annotations?.readOnlyHint);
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

  header(theme: PanelTheme): string {
    const run = this.run;
    const sep = theme.fg('dim', ' · ');
    const state = run ? (run.tool ? `running ${run.tool}` : 'working') : this.status.replace(/\s+/g, ' ');
    // An active run speaks up in the accent color; an idle status stays quiet.
    const stateText = state ? sep + theme.fg(run ? 'accent' : 'dim', state) : '';
    const readonly = run?.readonly ? sep + theme.fg('muted', 'read-only') : '';
    return boxTitle(run ? CHARM.flower : CHARM.heart, 'btw', theme) + readonly + stateText;
  }

  panel(theme: Theme): Component {
    return {
      render: (width: number) => {
        const run = this.run;
        const messages = [...this.thread, ...(run?.messages ?? []), ...(run?.partial ? [run.partial] : [])];
        const markdown = new Markdown(transcript(messages), 0, 0, getMarkdownTheme());
        const body = markdown.render(Math.max(1, width - BOX_PADDING));
        const limit = Math.max(6, Math.floor((process.stdout.rows || 30) * 0.4));
        // The panel follows the end of the thread; the first row says how much is above it.
        const hidden = body.length > limit ? body.length - limit + 1 : 0;
        const rows = hidden ? [theme.fg('dim', `↑ ${hidden} earlier lines`), ...body.slice(hidden)] : body;
        const hints = ['/btw:stop', '/btw:clear', '/btw:inject', '/btw hides'];
        return renderBox(
          [{ label: this.header(theme), rows, badge: this.modelId && theme.fg('muted', this.modelId) }],
          theme.fg('dim', boxHints(hints, width)),
          width,
          theme,
          'borderAccent',
        );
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
    const model = ctx.model;
    if (!model) return ctx.ui.notify('/btw needs a selected model.', 'error');
    const source = this.observed ? 'observed' : 'rebuilt';
    this.modelId = model.id;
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
    const info = this.pi.getAllTools().find((tool) => tool.name === event.toolName);
    const reason = refusal(event.toolName, this.run?.readonly ?? true, info?.annotations?.readOnlyHint);
    if (reason) return { block: true, reason };
    if (!WRITERS.has(event.toolName)) return undefined;
    return this.checkOverlap(filePath(ctx.cwd, (event.input as Record<string, unknown>).path), ctx);
  }

  async checkOverlap(path: string | undefined, ctx: ExtensionContext): Promise<ToolCallEventResult | undefined> {
    if (!path || !this.touched.has(path)) return undefined;
    const allowed =
      ctx.hasUI && (await ctx.ui.confirm('/btw', `The main agent changed ${path}. Let /btw write it too?`));
    return allowed
      ? undefined
      : { block: true, reason: `The main agent changed ${path} and the user did not allow /btw to write it.` };
  }

  noteResult(event: ToolResultEvent, ctx: ExtensionContext) {
    if (isSide(event) || event.isError || !WRITERS.has(event.toolName)) return;
    const path = filePath(ctx.cwd, event.input.path);
    if (path) this.touched.add(path);
  }
}
