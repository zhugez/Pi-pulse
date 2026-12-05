// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import type { Tool, ToolCall } from '@earendil-works/pi-ai';
import { validateToolCall } from '@earendil-works/pi-ai';

import { type DecodedReply, GeminiWebError } from './types.js';

export function decodeReply(text: string, tools: readonly Tool[], idPrefix: string): DecodedReply {
  if (tools.length === 0) {
    return { text, toolCalls: [] };
  }

  let trimmed = text.trim();

  // Strip code fence if the entire string is wrapped in one
  const codeFenceMatch = /^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```$/.exec(trimmed);
  if (codeFenceMatch) {
    trimmed = codeFenceMatch[1].trim();
  }

  // If it doesn't start with { and end with }, it is not an exact envelope
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
    // Check for recognizable malformed/partial bridge output that attempted tool calling
    if (
      trimmed.startsWith('{') &&
      (trimmed.includes('"tool_calls"') || trimmed.includes('"tool_call"') || trimmed.includes('"content"'))
    ) {
      throw new GeminiWebError('tools');
    }
    // Ordinary non-envelope prose stays text
    return { text, toolCalls: [] };
  }

  let obj: unknown;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    // Malformed JSON that starts with { and contains bridge keywords is recognizable malformed bridge output
    if (trimmed.includes('"tool_calls"') || trimmed.includes('"tool_call"') || trimmed.includes('"content"')) {
      throw new GeminiWebError('tools');
    }
    return { text, toolCalls: [] };
  }

  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) {
    return { text, toolCalls: [] };
  }

  const envelope = obj as Record<string, unknown>;
  const keys = Object.keys(envelope);

  // Mixed content and tool_calls
  if (keys.includes('content') && keys.includes('tool_calls')) {
    throw new GeminiWebError('tools');
  }

  // Exact content envelope
  if (keys.includes('content')) {
    if (keys.length > 1) {
      throw new GeminiWebError('tools');
    }
    if (typeof envelope.content !== 'string') {
      throw new GeminiWebError('tools');
    }
    return { text: envelope.content, toolCalls: [] };
  }

  // Exact tool_calls envelope
  if (keys.includes('tool_calls')) {
    if (keys.length > 1) {
      throw new GeminiWebError('tools');
    }
    const rawCalls = envelope.tool_calls;
    if (!Array.isArray(rawCalls) || rawCalls.length === 0 || rawCalls.length > 16) {
      throw new GeminiWebError('tools');
    }

    const toolCalls: ToolCall[] = [];
    for (let i = 0; i < rawCalls.length; i++) {
      const item = rawCalls[i];
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new GeminiWebError('tools');
      }

      // Reject model-supplied IDs
      if (item.id !== undefined) {
        throw new GeminiWebError('tools');
      }

      if (typeof item.name !== 'string' || !item.name) {
        throw new GeminiWebError('tools');
      }

      // Must be an advertised tool
      const toolDef = tools.find((t) => t.name === item.name);
      if (!toolDef) {
        throw new GeminiWebError('tools');
      }

      // Arguments must be an object (not null, not array, not string)
      if (typeof item.arguments !== 'object' || item.arguments === null || Array.isArray(item.arguments)) {
        throw new GeminiWebError('tools');
      }

      const assignedId = `${idPrefix}_${i}`;
      const unvalidated: ToolCall = {
        type: 'toolCall',
        id: assignedId,
        name: item.name,
        arguments: item.arguments as Record<string, any>,
      };

      let validatedArgs: any;
      try {
        validatedArgs = validateToolCall([...tools], unvalidated);
      } catch {
        // Exception includes arguments: never display verbatim or rethrow raw
        throw new GeminiWebError('tools');
      }

      toolCalls.push({
        type: 'toolCall',
        id: assignedId,
        name: item.name,
        arguments: validatedArgs,
      });
    }

    return { text: '', toolCalls };
  }

  // Recognizable bridge attempts with wrong envelope keys
  if (
    keys.includes('tool_call') ||
    keys.includes('tools') ||
    keys.includes('function_call') ||
    (keys.includes('name') && keys.includes('arguments'))
  ) {
    throw new GeminiWebError('tools');
  }

  // Non-envelope JSON object stays text
  return { text, toolCalls: [] };
}
