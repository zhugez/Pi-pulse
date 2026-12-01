// Pure parts of /btw: build the side request from the main session's last request.
// The approach (fork the observed request, run tools through a hidden bridge) follows
// purboo/pi-aside (MIT), reduced to what this extension uses.
import type { AgentMessage, AgentTool, AgentToolResult, AgentToolUpdateCallback } from '@earendil-works/pi-agent-core';
import { getCurrentTools, type ToolResultMessage } from '@earendil-works/pi-ai';

export const BRIDGE = 'btw_bridge';
export const SCOPE = 'btw:side';

export const NOTICE = [
  '[/btw side question] Everything above is the main session, shown as context only. Another agent is handling that work.',
  'Answer the side question below. Do not continue the main task.',
  'Change files or run commands with side effects only when this side conversation asks for it.',
].join(' ');
export const READONLY_TAG = '[read-only: tools that write are blocked] ';

/**
 * Pi drops hidden declarations (the bridge, codemode's "only" mode) after `context_with_system`,
 * so the observed transcript still declares them. The side must drop them too to keep the main prefix.
 */
export function stripTools(messages: readonly AgentMessage[], hidden: ReadonlySet<string>): AgentMessage[] {
  const keep = <T extends { name: string }>(tools: T[] = []) =>
    tools.filter((tool) => tool.name !== BRIDGE && !hidden.has(tool.name));
  return messages.map((message) => {
    if (message.role !== 'system' || (!message.toolsAdded && !message.toolsRemoved)) return message;
    const { toolsAdded, toolsRemoved, ...rest } = message;
    const added = keep(toolsAdded);
    const removed = keep(toolsRemoved);
    return Object.assign(rest, added.length && { toolsAdded: added }, removed.length && { toolsRemoved: removed });
  });
}

/** Providers reject tool calls without results; a call the main agent is still running gets a placeholder. */
export function closeToolCalls(messages: readonly AgentMessage[]): AgentMessage[] {
  const open = new Map<string, string>();
  for (const message of messages) {
    if (message.role === 'assistant')
      for (const part of message.content) if (part.type === 'toolCall') open.set(part.id, part.name);
    if (message.role === 'toolResult') open.delete(message.toolCallId);
  }
  const placeholders = [...open].map(([toolCallId, toolName]): ToolResultMessage => ({
    role: 'toolResult',
    toolCallId,
    toolName,
    content: [{ type: 'text', text: 'Still running in the main session.' }],
    isError: false,
    timestamp: Date.now(),
  }));
  return [...messages, ...placeholders];
}

/** Tool names a provider verification test vector declares: objects with a name and a schema (Responses, Completions, Anthropic). */
export function declaredNames(payload: unknown): Set<string> | undefined {
  const names = new Set<string>();
  let recognized = false;
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    const value = node as Record<string, unknown>;
    if (Array.isArray(value.tools)) recognized = true;
    if (typeof value.name === 'string' && (value.parameters || value.input_schema)) {
      recognized = true;
      names.add(value.name);
    }
    for (const child of Object.values(value)) visit(child);
  };
  visit(payload);
  return recognized ? names : undefined;
}

export type ToolRunner = (
  name: string,
  args: unknown,
  signal?: AbortSignal,
  onUpdate?: AgentToolUpdateCallback,
) => Promise<AgentToolResult<unknown>>;

/**
 * The side declares exactly the tools of the main request, so the agent loop adds no system
 * message and the request keeps the main prefix. Calls go to the main session's tools.
 */
export function sideTools(messages: readonly AgentMessage[], run: ToolRunner): AgentTool[] {
  return getCurrentTools([...messages]).map((tool) => ({
    ...tool,
    label: tool.name,
    execute: (_id, args, signal, onUpdate) => run(tool.name, args, signal, onUpdate),
  }));
}

const READS = new Set(['read', 'grep', 'find', 'ls']);

export function isReadOnly(name: string, hint?: boolean): boolean {
  return name !== 'codemode' && name !== 'code_exec' && (READS.has(name) || hint === true);
}

export function refusal(name: string, readonly: boolean, readOnlyHint?: boolean): string | undefined {
  // tool_search loads tools into the main session's next request.
  if (name === 'tool_search') return 'tool_search changes the main session. Use codemode searchTools() instead.';
  if (readonly && !isReadOnly(name, readOnlyHint))
    return `${name} is blocked: this /btw question is read-only.`;
  return undefined;
}

function text(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (part?.type === 'text' ? part.text : '')).join('');
}

export function questionText(message: AgentMessage): string {
  let value = message.role === 'user' ? text(message.content) : '';
  if (value.startsWith(NOTICE)) value = value.slice(NOTICE.length).trimStart();
  if (value.startsWith(READONLY_TAG)) value = value.slice(READONLY_TAG.length);
  return value;
}

export function threadNotes(thread: readonly AgentMessage[]): string {
  const lines: string[] = [];
  for (const message of thread) {
    if (message.role === 'user') lines.push(`Q: ${questionText(message)}`);
    if (message.role === 'assistant') {
      const answer = text(message.content).trim();
      if (answer) lines.push(`A: ${answer}`);
    }
  }
  return lines.join('\n\n');
}
