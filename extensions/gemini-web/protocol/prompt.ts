// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import type { Context, Message, Tool } from '@earendil-works/pi-ai';

import { GeminiWebError, type PreparedPrompt } from './types.js';

function replayTranscript(messages: readonly Message[]): {
  hasSystem: boolean;
  systemPrompt: string;
  tools: Tool[];
} {
  const contentParts: string[] = [];
  const sections = new Map<string, string>();
  const tools = new Map<string, Tool>();
  let hasSystem = false;

  for (const msg of messages) {
    if (msg.role !== 'system') continue;
    hasSystem = true;
    const sys = msg as any;
    if (typeof sys.content === 'string' && sys.content.length > 0) {
      contentParts.push(sys.content);
    } else if (Array.isArray(sys.content)) {
      for (const part of sys.content) {
        if (typeof part === 'string' && part.length > 0) {
          contentParts.push(part);
        } else if (part && typeof part.text === 'string' && part.text.length > 0) {
          contentParts.push(part.text);
        }
      }
    }

    if (sys.sections && typeof sys.sections === 'object') {
      for (const [name, val] of Object.entries(sys.sections)) {
        if (val === null) {
          sections.delete(name);
        } else if (typeof val === 'string') {
          sections.set(name, val);
        }
      }
    }

    if (Array.isArray(sys.toolsRemoved)) {
      for (const rem of sys.toolsRemoved) {
        if (rem && typeof rem.name === 'string') {
          tools.delete(rem.name);
        }
      }
    }

    if (Array.isArray(sys.toolsAdded)) {
      for (const add of sys.toolsAdded) {
        if (add && typeof add.name === 'string') {
          tools.set(add.name, add);
        }
      }
    }
  }

  let prompt = contentParts.join('\n\n');
  if (sections.size > 0) {
    const rendered = [...sections.entries()].map(([name, body]) => `## ${name}\n\n${body}`).join('\n\n');
    prompt = prompt ? `${prompt}\n\n${rendered}` : rendered;
  }

  return {
    hasSystem,
    systemPrompt: prompt,
    tools: [...tools.values()],
  };
}

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    for (const part of content) {
      if (typeof part === 'string') {
        texts.push(part);
      } else if (part && typeof part === 'object') {
        const item = part as Record<string, unknown>;
        if (item.type === 'image' || item.type === 'image_url') {
          throw new GeminiWebError('unsupported');
        }
        if (typeof item.text === 'string') {
          texts.push(item.text);
        }
      }
    }
    return texts.join('\n');
  }
  if (content && typeof content === 'object') {
    const item = content as Record<string, unknown>;
    if (item.type === 'image' || item.type === 'image_url') {
      throw new GeminiWebError('unsupported');
    }
    if (typeof item.text === 'string') {
      return item.text;
    }
  }
  return '';
}

export function preparePrompt(context: Context, toolChoice?: 'auto' | 'none'): PreparedPrompt {
  const replayed = replayTranscript(context.messages);

  let systemPrompt: string;
  let availableTools: Tool[];

  if (replayed.hasSystem) {
    systemPrompt = replayed.systemPrompt;
    availableTools = replayed.tools;
  } else {
    systemPrompt = context.systemPrompt ?? '';
    availableTools = context.tools ? [...context.tools] : [];
  }

  const activeTools = toolChoice === 'none' ? [] : availableTools;

  // Identify failed/aborted assistant turns to skip them and their results consistently
  const skippedCallIds = new Set<string>();
  for (const msg of context.messages) {
    if (msg.role === 'assistant') {
      const asst = msg as any;
      if (
        asst.stopReason === 'error' ||
        asst.stopReason === 'aborted' ||
        asst.stopReason === 'abort' ||
        asst.errorMessage
      ) {
        if (Array.isArray(asst.content)) {
          for (const part of asst.content) {
            if (part && typeof part === 'object' && part.type === 'toolCall' && part.id) {
              skippedCallIds.add(part.id);
            }
          }
        }
        if (Array.isArray(asst.toolCalls)) {
          for (const tc of asst.toolCalls) {
            if (tc?.id) skippedCallIds.add(tc.id);
          }
        }
      }
    }
  }

  const records: unknown[] = [];

  for (const msg of context.messages) {
    if (msg.role === 'system') {
      continue;
    }

    if (msg.role === 'assistant') {
      const asst = msg as any;
      if (
        asst.stopReason === 'error' ||
        asst.stopReason === 'aborted' ||
        asst.stopReason === 'abort' ||
        asst.errorMessage
      ) {
        continue;
      }
      const text = extractTextContent(asst.content);
      const calls: unknown[] = [];
      if (Array.isArray(asst.content)) {
        for (const part of asst.content) {
          if (part && typeof part === 'object' && part.type === 'toolCall') {
            calls.push({
              id: part.id,
              name: part.name,
              arguments: part.arguments,
            });
          }
        }
      }
      if (Array.isArray(asst.toolCalls)) {
        for (const tc of asst.toolCalls) {
          if (tc && typeof tc === 'object' && !calls.some((c: any) => c.id === tc.id)) {
            calls.push({
              id: tc.id,
              name: tc.name,
              arguments: tc.arguments,
            });
          }
        }
      }
      if (text || calls.length > 0) {
        records.push({
          role: 'assistant',
          ...(text ? { content: text } : {}),
          ...(calls.length > 0 ? { tool_calls: calls } : {}),
        });
      }
      continue;
    }

    if (msg.role === 'toolResult' || (msg.role as string) === 'tool_result' || (msg as any).role === 'tool') {
      const tr = msg as any;
      const callId = tr.toolCallId || tr.tool_call_id;
      if (callId && skippedCallIds.has(callId)) {
        continue;
      }
      const text = extractTextContent(tr.content);
      records.push({
        role: 'tool_result',
        ...(callId ? { tool_call_id: callId } : {}),
        ...(tr.toolName ? { tool_name: tr.toolName } : {}),
        content: text,
        is_error: Boolean(tr.isError),
      });
      continue;
    }

    if (msg.role === 'user') {
      const text = extractTextContent(msg.content);
      records.push({
        role: 'user',
        content: text,
      });
    }
  }

  const promptSections: string[] = [];

  if (systemPrompt.length > 0) {
    promptSections.push(systemPrompt);
  }

  if (activeTools.length > 0) {
    const toolDeclarations = activeTools.map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    }));

    const instructions = [
      'You are equipped with the following external tools:',
      JSON.stringify(toolDeclarations, null, 2),
      '',
      'RESPONSE FORMAT INSTRUCTIONS:',
      'When replying, you MUST choose exactly ONE of these two response shapes, with no other text:',
      '1. To reply to the user with plain text:',
      '{"content": "your response message here"}',
      '',
      '2. To invoke one or more tools (up to 16):',
      '{"tool_calls": [{"name": "tool_name", "arguments": { ... }}]}',
      '',
      'CRITICAL RULES:',
      '- Output ONLY the single exact JSON object. Do not include markdown commentary before or after.',
      '- Never mix "content" and "tool_calls" in the same response.',
      '- Provide valid JSON arguments matching the tool parameters schema.',
    ].join('\n');

    promptSections.push(instructions);
  }

  promptSections.push(`CONVERSATION TRANSCRIPT (chronological JSON records):\n${JSON.stringify(records, null, 2)}`);

  return {
    payload: {
      prompt: promptSections.join('\n\n'),
    },
    tools: activeTools,
  };
}
