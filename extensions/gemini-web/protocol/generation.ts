// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import { GeminiWebError, type WebGeneration } from './types.js';

function containsBardErrorTag(v: unknown, depth = 0): boolean {
  if (depth > 10 || v === null || v === undefined) return false;
  if (typeof v === 'string') {
    return v.includes('type.googleapis.com/assistant.boq.bard.application.BardErrorInfo') || v === 'BardErrorInfo';
  }
  if (Array.isArray(v)) {
    for (const child of v) {
      if (containsBardErrorTag(child, depth + 1)) return true;
    }
  } else if (typeof v === 'object') {
    for (const val of Object.values(v as Record<string, unknown>)) {
      if (containsBardErrorTag(val, depth + 1)) return true;
    }
  }
  return false;
}

function extractStructuredBardError(item: unknown[]): boolean {
  if (item.length > 5 && item[5] !== null && item[5] !== undefined) {
    if (containsBardErrorTag(item[5])) return true;
  }
  for (let i = 0; i < item.length; i++) {
    if (i === 2) continue; // Skip item[2] which carries the response payload
    if (containsBardErrorTag(item[i])) return true;
  }
  return false;
}

export function extractThinkingAndText(raw: string): { text: string; thinking?: string } {
  let remaining = raw;
  const thinkingParts: string[] = [];
  let sawThoughtBlock = false;

  while (true) {
    const match = remaining.match(/^(\s*)<ctrl94>(thought)?/);
    if (!match) {
      break;
    }
    sawThoughtBlock = true;

    const startPos = match[0].length;
    const endIdx = remaining.indexOf('<ctrl95>', startPos);
    if (endIdx === -1) {
      // Malformed / unclosed leading thought marker -> fail safely with protocol error
      throw new GeminiWebError('protocol');
    }

    const thoughtContent = remaining.slice(startPos, endIdx).trim();
    if (thoughtContent.length > 0) {
      thinkingParts.push(thoughtContent);
    }

    remaining = remaining.slice(endIdx + '<ctrl95>'.length);
  }

  const text = sawThoughtBlock ? remaining.replace(/^[\r\n]+/, '') : raw;
  const thinking = thinkingParts.length > 0 ? thinkingParts.join('\n\n') : undefined;

  return {
    text,
    ...(thinking ? { thinking } : {}),
  };
}

export function parseGeneration(frames: readonly unknown[]): WebGeneration {
  let latestText: string | undefined;
  let found = false;

  for (const frame of frames) {
    const items: unknown[] = Array.isArray(frame) ? frame : [frame];

    for (const item of items) {
      if (!Array.isArray(item)) {
        if (containsBardErrorTag(item)) {
          throw new GeminiWebError('protocol');
        }
        continue;
      }

      if (extractStructuredBardError(item)) {
        throw new GeminiWebError('protocol');
      }

      if (item.length < 3) continue;

      const rawPayload = item[2];
      let payload: unknown;
      if (typeof rawPayload === 'string') {
        try {
          payload = JSON.parse(rawPayload);
        } catch {
          continue;
        }
      } else {
        payload = rawPayload;
      }

      if (!Array.isArray(payload)) continue;

      // 1. Classic candidates snapshot at payload[4]
      if (payload.length > 4 && Array.isArray(payload[4]) && payload[4].length > 0) {
        const firstCandidate = payload[4][0];
        if (Array.isArray(firstCandidate) && firstCandidate.length >= 2 && Array.isArray(firstCandidate[1])) {
          const parts = firstCandidate[1];
          if (parts.length > 0 && typeof parts[0] === 'string') {
            latestText = parts[0];
            found = true;
          }
        }
      }

      // 2. Numbered payload update at payload[2]["7"]
      if (payload.length >= 3 && payload[2] && typeof payload[2] === 'object' && !Array.isArray(payload[2])) {
        const fields = payload[2] as Record<string, unknown>;
        const parts = fields['7'];
        if (Array.isArray(parts) && parts.length > 0 && typeof parts[0] === 'string') {
          latestText = parts[0];
          found = true;
        }
      }
    }
  }

  if (!found || latestText === undefined) {
    throw new GeminiWebError('protocol');
  }

  const extracted = extractThinkingAndText(latestText);
  return {
    text: extracted.text,
    ...(extracted.thinking ? { thinking: extracted.thinking } : {}),
  };
}
