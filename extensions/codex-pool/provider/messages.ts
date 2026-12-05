import type { AssistantMessage, AssistantMessageEvent, Model } from '@earendil-works/pi-ai';
import { PROVIDER_ID } from './constants.ts';

export function emptyMessage(model: Model<string>): AssistantMessage {
  return {
    role: 'assistant',
    provider: PROVIDER_ID,
    api: model.api,
    model: model.id,
    timestamp: Date.now(),
    content: [],
    stopReason: 'pending',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

export function meaningful(event: AssistantMessageEvent): boolean {
  if (event.type.startsWith('toolcall_')) return true;
  if ((event.type === 'text_delta' || event.type === 'thinking_delta') && event.delta.length > 0) return true;
  if ((event.type === 'text_end' || event.type === 'thinking_end') && event.content.length > 0) return true;
  const message = 'partial' in event ? event.partial : event.type === 'error' ? event.error : undefined;
  return !!message?.content.some(
    (block) =>
      block.type === 'toolCall' ||
      (block.type === 'text' ? block.text.length > 0 : block.type === 'thinking' && block.thinking.length > 0),
  );
}

export function snapshotMessage(
  message: AssistantMessage,
  previous?: AssistantMessage,
  changedIndex?: number,
): AssistantMessage {
  const { content, ...metadata } = message;
  const clone: AssistantMessage = {
    ...structuredClone(metadata),
    content: content.map((block, index) => {
      if (changedIndex !== undefined && index !== changedIndex && previous?.content[index])
        return previous.content[index];
      const {
        partialJson: _partialJson,
        customInput: _customInput,
        ...clean
      } = block as typeof block & { partialJson?: unknown; customInput?: unknown };
      return structuredClone(clean);
    }),
  };
  clone.provider = PROVIDER_ID;
  delete clone.errorMessage;
  delete clone.diagnostics;
  return clone;
}

export function snapshotEvent(event: AssistantMessageEvent, previous?: AssistantMessage): AssistantMessageEvent {
  if ('partial' in event) {
    const snap: AssistantMessageEvent = {
      ...event,
      partial: snapshotMessage(event.partial, previous, 'contentIndex' in event ? event.contentIndex : undefined),
    };
    if (event.type === 'toolcall_end') {
      (snap as { toolCall: unknown }).toolCall = snap.partial.content[event.contentIndex];
    }
    return snap;
  }
  if (event.type === 'done') {
    const message = snapshotMessage(event.message);
    message.stopReason = event.message.stopReason;
    return { ...event, message };
  }
  return event;
}
