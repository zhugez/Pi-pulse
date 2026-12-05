// Adapted from gemini-web-to-api (https://github.com/ntthanh2603/gemini-web-to-api)
// Pinned upstream commit: 1f1577dbd479d5b61a1c5f03de742ffcdeb51f6d
// Copyright (c) 2025 Nguyễn Tuấn Thành
// Licensed under the MIT License.
//
// Capacity flag precedence adapted from Gemini-API (https://github.com/HanaokaYuzu/Gemini-API)
// Copyright (c) 2024 HanaokaYuzu
// Licensed under the MIT License.

import { GeminiWebError } from './types.js';

const MAX_FRAMES = 1000;
const MAX_JSON_DEPTH = 32;

function checkDepth(value: unknown, currentDepth = 0): void {
  if (currentDepth > MAX_JSON_DEPTH) {
    throw new GeminiWebError('protocol');
  }
  if (value && typeof value === 'object') {
    if (Array.isArray(value)) {
      for (const item of value) {
        checkDepth(item, currentDepth + 1);
      }
    } else {
      for (const item of Object.values(value as Record<string, unknown>)) {
        checkDepth(item, currentDepth + 1);
      }
    }
  }
}

function findBalancedJsonRoot(text: string, startPos: number): number {
  const openChar = text[startPos];
  const closeChar = openChar === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startPos; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === '\\') {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }

    if (char === '"') {
      inString = true;
      continue;
    }

    if (char === openChar) {
      depth++;
      if (depth > MAX_JSON_DEPTH) {
        throw new GeminiWebError('protocol');
      }
    } else if (char === closeChar) {
      depth--;
      if (depth === 0) {
        return i + 1;
      }
      if (depth < 0) {
        throw new GeminiWebError('protocol');
      }
    }
  }

  throw new GeminiWebError('protocol');
}

export function decodeWebFrames(body: string): unknown[] {
  let cleaned = body.trimStart();
  if (cleaned.startsWith(")]}'")) {
    cleaned = cleaned.slice(4).trimStart();
  }

  if (cleaned.length === 0) {
    return [];
  }

  const frames: unknown[] = [];
  let pos = 0;
  const utf8Buffer = Buffer.from(cleaned, 'utf8');
  let byteOffset = 0;

  while (pos < cleaned.length) {
    while (pos < cleaned.length && /\s/.test(cleaned[pos])) {
      pos++;
    }
    if (pos >= cleaned.length) break;

    const remainingStr = cleaned.slice(pos);
    const numLineMatch = /^(\d+)\r?\n/.exec(remainingStr);

    if (numLineMatch) {
      const declaredLength = Number.parseInt(numLineMatch[1], 10);
      if (Number.isNaN(declaredLength) || declaredLength < 0) {
        throw new GeminiWebError('protocol');
      }

      const numLineCharLen = numLineMatch[0].length;
      const contentCharStart = pos + numLineCharLen;
      const numLineByteLen = Buffer.byteLength(numLineMatch[0], 'utf8');
      const contentByteStart = byteOffset + numLineByteLen;

      let parsed = false;

      // Try UTF-8 byte length slice first
      if (declaredLength > 0 && contentByteStart + declaredLength <= utf8Buffer.length) {
        try {
          const chunkBuf = utf8Buffer.subarray(contentByteStart, contentByteStart + declaredLength);
          const chunkStr = chunkBuf.toString('utf8');
          const trimmedChunk = chunkStr.trim();
          if (trimmedChunk.startsWith('{') || trimmedChunk.startsWith('[')) {
            const val = JSON.parse(trimmedChunk);
            checkDepth(val);
            frames.push(val);
            if (frames.length > MAX_FRAMES) throw new GeminiWebError('protocol');
            byteOffset = contentByteStart + declaredLength;
            pos = contentCharStart + chunkStr.length;
            parsed = true;
          }
        } catch (err) {
          if (err instanceof GeminiWebError) throw err;
          parsed = false;
        }
      }

      // If byte slicing didn't yield a valid JSON frame, try character length slice
      if (!parsed && declaredLength > 0 && contentCharStart + declaredLength <= cleaned.length) {
        try {
          const chunkStr = cleaned.slice(contentCharStart, contentCharStart + declaredLength);
          const trimmedChunk = chunkStr.trim();
          if (trimmedChunk.startsWith('{') || trimmedChunk.startsWith('[')) {
            const val = JSON.parse(trimmedChunk);
            checkDepth(val);
            frames.push(val);
            if (frames.length > MAX_FRAMES) throw new GeminiWebError('protocol');
            pos = contentCharStart + declaredLength;
            byteOffset = Buffer.byteLength(cleaned.slice(0, pos), 'utf8');
            parsed = true;
          }
        } catch (err) {
          if (err instanceof GeminiWebError) throw err;
          parsed = false;
        }
      }

      // If declared length didn't match, check if number was dummy framing before a JSON root
      if (!parsed) {
        if (
          contentCharStart < cleaned.length &&
          (cleaned[contentCharStart] === '{' || cleaned[contentCharStart] === '[')
        ) {
          const endPos = findBalancedJsonRoot(cleaned, contentCharStart);
          const jsonText = cleaned.slice(contentCharStart, endPos);
          try {
            const val = JSON.parse(jsonText);
            checkDepth(val);
            frames.push(val);
            if (frames.length > MAX_FRAMES) throw new GeminiWebError('protocol');
            pos = endPos;
            byteOffset = Buffer.byteLength(cleaned.slice(0, pos), 'utf8');
            parsed = true;
          } catch {
            throw new GeminiWebError('protocol');
          }
        } else {
          throw new GeminiWebError('protocol');
        }
      }
    } else if (cleaned[pos] === '{' || cleaned[pos] === '[') {
      const endPos = findBalancedJsonRoot(cleaned, pos);
      const jsonText = cleaned.slice(pos, endPos);
      try {
        const val = JSON.parse(jsonText);
        checkDepth(val);
        frames.push(val);
        if (frames.length > MAX_FRAMES) throw new GeminiWebError('protocol');
        pos = endPos;
        byteOffset = Buffer.byteLength(cleaned.slice(0, pos), 'utf8');
      } catch {
        throw new GeminiWebError('protocol');
      }
    } else {
      throw new GeminiWebError('protocol');
    }
  }

  return frames;
}
