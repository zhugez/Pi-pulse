import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';

import type { AgentMessage, AgentToolResult, AgentToolUpdateCallback } from '@earendil-works/pi-agent-core';
import type { AssistantMessage, UserMessage } from '@earendil-works/pi-ai';

import { NOTICE, questionText, READONLY_TAG, SCOPE } from './fork.ts';

export const MAX_ROUNDS = 24;
export const WRITERS = new Set(['write', 'edit']);
export const NO_MAIN_REPLY = 'No assistant message issued this call';

export type Run = {
  controller: AbortController;
  readonly: boolean;
  messages: AgentMessage[];
  partial?: AssistantMessage;
  tool?: string;
};
export type Request = { name: string; args: unknown; onUpdate?: AgentToolUpdateCallback };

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

export function shown(message: AgentMessage): string[] {
  if (message.role === 'user') return [`**› ${questionText(message)}**`];
  if (message.role === 'toolResult') return message.isError ? [`\`✗ ${message.toolName}\``] : [];
  if (message.role !== 'assistant') return [];
  return message.content.flatMap((part) => {
    if (part.type === 'toolCall') return [`\`⚙ ${part.name}\``];
    return part.type === 'text' && part.text.trim() ? [part.text] : [];
  });
}

export function promptFor(question: string, readonly: boolean, first: boolean): UserMessage {
  const text = `${first ? `${NOTICE}\n\n` : ''}${readonly ? READONLY_TAG : ''}${question}`;
  return { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() };
}

export const transcript = (messages: readonly AgentMessage[]) => messages.flatMap(shown).join('\n\n');
export const settled = (message: AgentMessage) =>
  message.role !== 'assistant' || (message.stopReason !== 'error' && message.stopReason !== 'aborted');
export const filePath = (cwd: string, value: unknown) => {
  if (typeof value !== 'string' || !value) return undefined;
  const path = resolve(cwd, value);
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
export const isSide = (event: { parentToolCallId?: string }) => event.parentToolCallId?.startsWith(SCOPE) === true;
export const failure = (text: string): AgentToolResult<unknown> => ({
  content: [{ type: 'text', text }],
  details: undefined,
  isError: true,
});
